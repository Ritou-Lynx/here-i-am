import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:record/record.dart';
import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/voice_call_audio_session.dart';
import 'package:memex/utils/logger.dart';

import 'gemini_live_protocol.dart';
import 'live_voice_persona.dart';
import 'live_voice_probe.dart';
import 'live_voice_provider.dart';
import 'moss_live_protocol.dart';
import 'moss_live_voice.dart';
import 'moss_tool_harness.dart';
import 'pcm_chunk_player.dart';
import 'step_audio_protocol.dart';

/// Gemini Live 4 / MOSS Live / StepAudio 的通话连接：WebSocket 传 PCM，人设按各自字段注入。
class PcmDuplexCall {
  PcmDuplexCall({
    required this.provider,
    required this.apiKey,
    required this.identity,
    required this.history,
    required this.onTranscript,
    required this.onLive,
    required this.onFailed,
    required this.onRemoteClose,
    this.voiceName,
    this.mossVoice = MossLiveVoice.serverDefault,
    this.stepConnect = StepAudioProtocol.connect,
    this.onActivity,
    this.player,
    this.recorder,
  }) {
    if (provider == LiveVoiceProvider.mossLive &&
        identity.canUsePersonalTools) {
      _mossTools = MossToolHarness(sendEvent: _sendEvent);
    }
  }

  final LiveVoiceProvider provider;
  final String apiKey;
  final LiveVoiceIdentity identity;
  final List<GptLiveHistoryMessage> history;

  /// Gemini 与阶跃各自保存的音色名，由拨号入口按模型选择。
  final String? voiceName;
  final MossLiveVoice mossVoice;
  final StepAudioConnector stepConnect;
  final void Function({
    required bool fromUser,
    required String text,
    required bool replace,
    required bool forceNew,
    int? turnOrder,
  }) onTranscript;
  final void Function() onLive;
  final void Function(String message) onFailed;
  final void Function() onRemoteClose;
  final void Function({required bool fromUser})? onActivity;
  final PcmChunkPlayer? player;
  final AudioRecorder? recorder;

  static const _audioRoute = MethodChannel('com.memexlab.memex/audio_route');
  static const _connectTimeout = Duration(seconds: 10);
  static const _readyTimeout = Duration(seconds: 15);
  static const _wsPingInterval = Duration(seconds: 20);
  final _log = getLogger('PcmDuplexCall');

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _socketSub;
  StreamSubscription<Uint8List>? _micSub;
  AudioRecorder? _recorder;
  PcmChunkPlayer? _player;
  Completer<void>? _ready;

  /// MOSS 的播放回执状态：上下文按到达顺序配对音频帧，播完一块回一块，
  /// 整轮播完且收到 `response.audio.done` 才回 `playback.completed`。
  final _audioContexts = <MossAudioContext>[];
  MossAudioContext? _turnContext;
  var _turnDoneSeen = false;
  var _turnChunksPending = 0;
  var _emptyContexts = 0;
  var _missingContexts = 0;
  var _userTurnOpen = false;
  var _modelTurnOpen = false;
  var _modelTurnTranscriptSeen = false;
  var _lastUserActivityMs = -10000;
  var _lastModelActivityMs = -10000;
  String? _lastMossAction;
  String? _lastMossError;
  String? _mossCloseReason;
  var _mossNoisyEvents = 0;
  var _muted = false;
  var _speakerOn = true;
  var _closed = false;
  var _live = false;
  var _ownsRecorder = false;

  /// 接通阶段的现场：超时或断开时带出来，否则「接通超时」看不出卡在哪。
  final _connectSamples = <String>[];
  var _connectReceived = 0;
  var _socketConnected = false;
  MossToolHarness? _mossTools;
  late final _mossHandshake = MossLiveHandshake(
    voice: mossVoice,
    persona: LiveVoicePersona.moss(identity),
    micEnabled: true,
    tools: _mossTools?.toolDefinitions ?? const [],
    send: _sendEvent,
    onReady: _completeReady,
    onError: (message) => _failReady(GptLiveException('moss', message)),
  );
  late final _stepSession = StepAudioSession(
    provider: provider,
    instructions: LiveVoicePersona.stepInstructions(identity),
    voiceName: voiceName,
    send: _sendText,
    onReady: _completeReady,
    onError: (message) => _failReady(
      GptLiveException('step_audio', message.replaceAll(apiKey, '[已隐藏]')),
    ),
    onTranscript: onTranscript,
    onInterrupt: () {
      // 自然播完后复用 AudioTrack。只有确实有待播音频才清空队列。
      if (_stepPending == 0) return;
      _stepGeneration++;
      _stepPending = 0;
      unawaited(_player?.stop());
    },
    onAudio: (pcm) {
      final generation = _stepGeneration;
      _stepPending++;
      _liveAudioChunks++;
      _liveAudioBytes += pcm.length;
      unawaited(_player?.enqueue(PcmPlaybackChunk(
        pcm: pcm,
        sampleRate: StepAudioProtocol.sampleRate,
        onPlayed: () {
          if (generation == _stepGeneration) _stepPending--;
        },
      )));
    },
  );
  GptLiveException? _connectFailure;

  /// 通话中的现场统计，收尾时写一条汇总；明细只记前几条，免得刷屏。
  var _liveFrames = 0;
  var _liveAudioChunks = 0;
  var _liveAudioBytes = 0;
  var _unparsedFrames = 0;
  var _mossActions = 0;
  var _mossBinary = 0;

  /// 上行现场：回执有没有真的发出去、麦克风有没有一直有数据。
  /// 「第二轮没反应」先看这两样——上游没收到人声、或者没收到回执都会这样。
  var _sentEvents = 0;
  var _micChunks = 0;
  var _micBytes = 0;
  var _micSilent = 0;
  var _micGaps = 0;
  var _lastMicAt = 0;
  var _geminiNotices = 0;
  var _stepGeneration = 0;
  var _stepPending = 0;
  var _afterReplyChunks = 0;
  var _afterReplyAudible = 0;
  final _micClock = Stopwatch()..start();

  String? get stepStatus {
    if (!provider.isStepAudio || !_live || _closed || _muted) return null;
    if (_micClock.elapsedMilliseconds - _lastMicAt >= 3000) {
      return '麦克风数据中断';
    }
    return _stepSession.waitHint;
  }

  String? get stepDiagnostics {
    if (provider == LiveVoiceProvider.mossLive) {
      return 'MOSS Live 1.1 · 帧=$_liveFrames 音频块=$_liveAudioChunks '
          '收音=$_micChunks 断流=$_micGaps 最后事件=${_lastMossAction ?? '无'}'
          '${_lastMossError != null ? ' 最近报错=$_lastMossError' : ''}'
          '${_mossCloseReason != null ? ' 关闭原因=$_mossCloseReason' : ''}';
    }
    if (!provider.isStepAudio || _micSub == null) return null;
    final tail = _micClock.elapsedMilliseconds - _lastMicAt;
    final gaps = _micGaps + (tail > 500 ? 1 : 0);
    return '${provider.label} · 收音 $_micChunks 块，间隔超过 500ms 共 $gaps 次。'
        '收到首次回复音频后，未静音时收音 $_afterReplyChunks 块，其中 $_afterReplyAudible 块高于底噪参考值。'
        '\n${_stepSession.diagnostics}';
  }

  bool get muted => _muted;
  bool get hasActiveToolWork => _mossTools?.hasActiveWork ?? false;

  void _notifyActivity({required bool fromUser}) {
    final cb = onActivity;
    if (cb == null || !_live || _closed) return;
    final nowMs = _micClock.elapsedMilliseconds;
    if (fromUser) {
      if (nowMs - _lastUserActivityMs < 3000) return;
      _lastUserActivityMs = nowMs;
    } else {
      if (nowMs - _lastModelActivityMs < 3000) return;
      _lastModelActivityMs = nowMs;
    }
    cb(fromUser: fromUser);
  }

  Future<void> start() async {
    if (provider == LiveVoiceProvider.gptLive) {
      throw const GptLiveException('wrong_provider', 'GPT-Live 不走这条连接');
    }
    try {
      await _start();
    } catch (e) {
      // 接不通也要把音频会话、麦克风和连接收干净，否则下一通会卡在通话音量里。
      // 失败原因同时写进应用日志：通话页的卡片只放得下一句，排查要看全文。
      _log.warning('${provider.id} connect failed: $e');
      _closed = true;
      await _release();
      rethrow;
    }
  }

  Future<void> _start() async {
    await VoiceCallAudioSession.instance.enter();
    try {
      await _audioRoute.invokeMethod('setCallActive', {'active': true});
    } catch (e) {
      _log.warning('setCallActive failed: $e');
    }
    _player = player ?? PcmChunkPlayer();
    _ready = Completer<void>();
    final channel = switch (provider) {
      LiveVoiceProvider.stepAudio ||
      LiveVoiceProvider.stepAudio25 ||
      LiveVoiceProvider.stepAudio25Plan =>
        stepConnect(StepAudioProtocol.endpoint(provider), apiKey, _connectTimeout),
      LiveVoiceProvider.geminiLive => IOWebSocketChannel.connect(
          GeminiLiveProtocol.endpoint(apiKey),
          connectTimeout: _connectTimeout,
          pingInterval: _wsPingInterval,
        ),
      LiveVoiceProvider.mossLive => IOWebSocketChannel.connect(
          MossLiveProtocol.endpoint(),
          headers: MossLiveProtocol.headers(apiKey),
          connectTimeout: _connectTimeout,
          pingInterval: _wsPingInterval,
        ),
      _ => throw const GptLiveException('wrong_provider', '不支持此通话模型'),
    };
    _channel = channel;
    // 握手没完成时发出去的消息只会一直缓存在库里，超时也看不出所以然。
    // 这里单独盯着握手，失败就立刻报错，成功就记下来给超时文案用。
    void socketFailed(Object error) {
      final message = StepAudioProtocol.planError(provider, error) ??
          LiveVoiceProbe.describeError(error);
      _failReady(GptLiveException('socket', message));
    }

    unawaited(channel.ready.then(
      (_) => _socketConnected = true,
      onError: socketFailed,
    ));
    _socketSub = channel.stream.listen(
      _onMessage,
      onError: socketFailed,
      onDone: () {
        final ready = _ready;
        if (ready != null && !ready.isCompleted) {
          if (_closed) {
            ready.complete();
          } else {
            ready.completeError(GptLiveException(
              'socket_closed',
              '连接在接通前断开了${_connectDetail()}',
            ));
          }
          return;
        }
        if (_live && !_closed) {
          _live = false;
          _mossTools?.dispose();
          onRemoteClose();
        } else if (!_closed && provider.isStepAudio) {
          _failReady(const GptLiveException('socket_closed', '阶跃星辰在开麦前断开了连接'));
        }
      },
    );
    if (provider == LiveVoiceProvider.geminiLive) {
      _sendText(jsonEncode(GeminiLiveProtocol.setup(
        systemInstruction: LiveVoicePersona.geminiSystemInstruction(identity),
        voiceName: voiceName,
      )));
    } else if (provider == LiveVoiceProvider.mossLive) {
      _sendEvent('attach_session', MossLiveProtocol.attachSession());
    }
    await _ready!.future.timeout(
      _readyTimeout,
      onTimeout: () {
        throw GptLiveException('timeout', '接通超时${_connectDetail()}');
      },
    );
    final early = _connectFailure;
    if (early != null) throw early;
    if (_closed) return;
    await _applySpeaker();
    await _startMic();
    // 开麦时 record 会把音频模式切到 MODE_IN_COMMUNICATION，之前设的路由可能被它盖掉，
    // 所以开麦后再设一次（AudioRouteChannelHandler 的注释也是这个顺序）。
    await _applySpeaker();
    // 确认到手之后、开麦这段时间里服务端仍可能拒绝（比如 media.mode / mic_state）。
    final late = _connectFailure;
    if (late != null) throw late;
    if (_closed) return;
    _live = true;
    onLive();
    if (identity.callReason.trim().isNotEmpty) {
      speakCue(GptLiveProtocol.nudgeGreeting(identity.callReason));
    }
  }

  void setMuted(bool value) {
    _muted = value;
  }

  Future<void> setSpeaker(bool value) async {
    _speakerOn = value;
    await _applySpeaker();
  }

  /// 通话中旁路提醒：Gemini 走文本 cue，MOSS 在已接通后通过 response.create 触发自然开口。
  void speakCue(String text) {
    final cue = text.trim();
    if (cue.isEmpty || _closed) return;
    if (provider == LiveVoiceProvider.geminiLive) {
      _sendText(GeminiLiveProtocol.textCue(cue));
    } else if (provider.isStepAudio && _live) {
      _sendText(StepAudioProtocol.cue(cue));
      _sendText(StepAudioProtocol.respond());
    } else if (provider == LiveVoiceProvider.mossLive && _live) {
      _sendEvent(
        'response.create',
        MossLiveProtocol.responseCreateInstructions(
          instructions: cue,
          interrupt: false,
        ),
      );
    }
  }

  Future<void> hangUp() async {
    if (_closed) return;
    _closed = true;
    _mossTools?.dispose();
    if (_ready != null && !_ready!.isCompleted) _ready!.complete();
    if (provider == LiveVoiceProvider.mossLive) {
      _sendEvent('session.close', MossLiveProtocol.closeSession());
      await Future<void>.delayed(const Duration(milliseconds: 300));
    }
    await _release();
  }

  Future<void> _applySpeaker() async {
    try {
      await _audioRoute.invokeMethod('setSpeakerphone', {
        'enabled': _speakerOn,
      });
    } catch (e) {
      _log.warning('setSpeakerphone failed: $e');
    }
  }

  Future<void> _startMic() async {
    if (_closed) return;
    final mic = recorder ?? AudioRecorder();
    _recorder = mic;
    _ownsRecorder = recorder == null;
    if (!await mic.hasPermission()) {
      throw const GptLiveException('no_mic', '没有麦克风权限');
    }
    final stream = await mic.startStream(RecordConfig(
      encoder: AudioEncoder.pcm16bits,
      sampleRate: provider.isStepAudio
          ? StepAudioProtocol.sampleRate
          : GeminiLiveProtocol.inputSampleRate,
      numChannels: 1,
      echoCancel: true,
      noiseSuppress: true,
      autoGain: true,
      // 默认是 pause：别的音源一抢焦点录音就停。回放一开口麦克风就没了，
      // 这正是「只能聊一轮」的样子。通话中的录音不能被打断。
      audioInterruption: AudioInterruptionMode.none,
      // 采集走 VoIP 那条路：MODE_IN_COMMUNICATION + VOICE_COMMUNICATION，
      // 系统回声消除才会真的把外放的声音从麦克风里扣掉。
      androidConfig: const AndroidRecordConfig(
        audioSource: AndroidAudioSource.voiceCommunication,
        audioManagerMode: AudioManagerMode.modeInCommunication,
      ),
    ));
    void micStopped() {
      if (provider.isStepAudio && !_closed) {
        _failReady(const GptLiveException('mic_stream', '麦克风收音中断，请重新拨号。'));
      }
    }

    _micClock.reset();
    _micSub = stream.listen((chunk) {
      if (_closed || chunk.isEmpty) return;
      _noteMicChunk(chunk);
      final pcm = _muted ? Uint8List(chunk.length) : chunk;
      if (provider == LiveVoiceProvider.geminiLive) {
        _sendText(GeminiLiveProtocol.audioEvent(pcm));
      } else if (provider.isStepAudio) {
        _sendText(StepAudioProtocol.audio(pcm));
      } else {
        _channel?.sink.add(MossLiveProtocol.tagAudio(pcm));
      }
    }, onDone: micStopped, onError: (Object error) {
      if (provider.isStepAudio) {
        micStopped();
      } else {
        _log.warning('麦克风收音出错：$error');
      }
    });
  }

  /// 麦克风现场：一直在出数据吗、中间断没断、是不是只有静音。
  /// 第二轮没反应时先看这段——上游没收到人声是最常见的原因。
  void _noteMicChunk(Uint8List chunk) {
    final now = _micClock.elapsedMilliseconds;
    if (_micChunks > 0 && now - _lastMicAt > 500 && _micGaps++ < 5) {
      _log.warning('麦克风断了 ${now - _lastMicAt}ms 才来下一块'
          '（第 $_micChunks 块之后）');
    }
    _lastMicAt = now;
    _micChunks++;
    _micBytes += chunk.length;
    final peak = _pcmPeak(chunk);
    if (peak < 200) _micSilent++;
    if (!_muted && peak >= 1200) {
      _notifyActivity(fromUser: true);
    }
    if (provider.isStepAudio &&
        !_muted &&
        _liveAudioChunks > 0) {
      _afterReplyChunks++;
      if (peak >= 200) _afterReplyAudible++;
    }
    if (_micChunks <= 3 || _micChunks % 50 == 0) {
      _log.info('麦克风 第 $_micChunks 块 ${chunk.length}B 峰值=$peak'
          '，累计 $_micBytes 字节，静音块 $_micSilent'
          '${_muted ? '（已静音）' : ''}');
    }
  }

  /// 16-bit 小端单声道里的最大幅度，用来区分「有人声」和「只有底噪」。
  static int _pcmPeak(Uint8List pcm) {
    var peak = 0;
    for (var i = 0; i + 1 < pcm.length; i += 2) {
      final value = pcm[i] | (pcm[i + 1] << 8);
      final magnitude = value > 0x7fff ? 0x10000 - value : value;
      if (magnitude > peak) peak = magnitude;
    }
    return peak;
  }

  void _onMessage(dynamic message) {
    if (_closed) return;
    if (provider.isStepAudio) {
      // 不记录含人设、转写或音频的原始帧。
      if (_live) {
        _liveFrames++;
      } else {
        _connectReceived++;
      }
      _stepSession.handle(message);
      return;
    }
    if (message is List<int>) {
      final bytes = Uint8List.fromList(message);
      if (provider != LiveVoiceProvider.geminiLive) {
        _onBinary(bytes);
        return;
      }
      // Gemini 把 JSON 放在二进制帧里发；能解成文本就按消息处理，
      // 不然会静默等到超时（自检能通、拨号却超时就是这样来的）。
      final text = GeminiLiveProtocol.frameText(bytes);
      if (text == null) {
        _rememberConnect('<非文本消息 ${bytes.length} 字节>');
        _logFrame('二进制帧 ${bytes.length}B 解不出文本', bytes);
        return;
      }
      _rememberConnect(text);
      _logFrame('二进制帧 ${bytes.length}B', text);
      _onGemini(text);
      return;
    }
    if (message is! String) return;
    _rememberConnect(message);
    _logFrame('文本帧 ${message.length} 字符', message);
    if (provider == LiveVoiceProvider.geminiLive) {
      _onGemini(message);
    } else {
      _onMoss(message);
    }
  }

  void _onGemini(String raw) {
    final event = GeminiLiveProtocol.parse(raw);
    if (event == null) {
      if (_unparsedFrames++ < 5) {
        _log.warning('Gemini 帧解析不出来：${_snippet(raw)}');
      }
      return;
    }
    if (event.error != null) {
      _failReady(GptLiveException(
        'gemini',
        _live ? event.error! : 'Google 在接通阶段拒绝了 setup：${event.error}',
      ));
      return;
    }
    if (event.setupComplete) {
      final prior = GeminiLiveProtocol.historyMessage(history);
      if (prior != null) _sendText(jsonEncode(prior));
      _completeReady();
    }
    if (event.voiceActivity != null && _geminiNotices++ < 6) {
      _log.info('Gemini 人声活动 ${event.voiceActivity}');
    }
    if (event.resumptionHandle != null && _geminiNotices++ < 6) {
      _log.info('Gemini 会话续接句柄 ${event.resumptionHandle}');
    }
    if (event.inputTranscript != null) {
      _log.info('Gemini 我方转写：${_snippet(event.inputTranscript!)}');
      _emitTranscript(fromUser: true, text: event.inputTranscript!);
    }
    if (event.outputTranscript != null) {
      _log.info('Gemini 对方转写：${_snippet(event.outputTranscript!)}');
      _emitTranscript(fromUser: false, text: event.outputTranscript!);
    }
    if (event.interrupted || event.turnComplete) {
      _log.info('Gemini 轮次：${event.interrupted ? '被打断' : '结束'}');
    }
    if (event.interrupted) {
      _userTurnOpen = false;
      _modelTurnOpen = false;
      unawaited(_player?.stop());
    } else if (event.turnComplete) {
      _userTurnOpen = false;
      _modelTurnOpen = false;
    }
    for (final audio in event.audio) {
      _liveAudioChunks++;
      _liveAudioBytes += audio.pcm.length;
      _notifyActivity(fromUser: false);
      if (_liveAudioChunks <= 8) {
        _log.info('Gemini 音频 #$_liveAudioChunks ${audio.pcm.length}B '
            '@${audio.sampleRate}Hz');
      }
      unawaited(_player?.enqueue(PcmPlaybackChunk(
        pcm: audio.pcm,
        sampleRate: audio.sampleRate,
      )));
    }
  }

  void _onMoss(String raw) {
    final event = MossLiveProtocol.parse(raw);
    if (event == null) {
      if (_unparsedFrames++ < 5) {
        _log.warning('MOSS 帧解析不出来：${_snippet(raw)}');
      }
      return;
    }
    _mossActions++;
    _lastMossAction = event.action;
    final isNoisyEvent = event.audioContextEvent ||
        event.action.endsWith('.updated') ||
        event.action.endsWith('.delta');
    if (!isNoisyEvent || _mossNoisyEvents++ < 10) {
      final detail = [
        if (event.error != null) '报错=${event.error}',
        if (event.closeReason != null) '原因=${event.closeReason}',
        if (event.text != null && !isNoisyEvent) '字数=${event.text!.length}',
      ].join(' ');
      _log.info('MOSS 事件 #$_mossActions ${event.action}'
          '${detail.isEmpty ? '' : ' $detail'}');
    }
    if (_mossHandshake.handle(event)) return;
    if (event.error != null || event.action == 'error') {
      final errText = event.error ?? _snippet(raw);
      _lastMossError = errText;
      if (!_live || MossLiveServerEvent.isFatalMidCallError(errText)) {
        _failReady(GptLiveException(
          'moss',
          'MOSS 在通话时拒绝了请求：$errText',
        ));
      } else {
        _log.warning('MOSS 通话中收到非致命错误（保持连接）：$errText');
      }
      return;
    }
    if (event.paused || event.resumed) {
      _log.info('MOSS 会话状态切换：${event.action}');
      return;
    }
    if (event.isResponseDone) {
      if (!_modelTurnTranscriptSeen && event.responseFallbackText != null) {
        _userTurnOpen = false;
        _emitTranscript(
          fromUser: false,
          text: event.responseFallbackText!,
          replace: true,
        );
      }
      _modelTurnOpen = false;
      _modelTurnTranscriptSeen = false;
    }
    if (_mossTools?.handleEvent(event) ?? false) {
      _notifyActivity(fromUser: false);
      return;
    }
    if (event.action == 'input.speech.started' ||
        event.action == 'input_audio_buffer.speech_started') {
      _userTurnOpen = false;
      _modelTurnOpen = false;
      _notifyActivity(fromUser: true);
      return;
    }
    if (event.action == 'input.speech.stopped' ||
        event.action == 'input_audio_buffer.speech_stopped') {
      _userTurnOpen = false;
      return;
    }
    if (event.inputTranscript && event.text != null) {
      _modelTurnOpen = false;
      _emitTranscript(
        fromUser: true,
        text: event.text!,
        replace: !event.isTranscriptDelta,
      );
      if (event.isTranscriptFinal) {
        _userTurnOpen = false;
      }
    } else if (event.outputTranscript && event.text != null) {
      _userTurnOpen = false;
      _modelTurnTranscriptSeen = true;
      _emitTranscript(
        fromUser: false,
        text: event.text!,
        replace: !event.isTranscriptDelta,
      );
      if (event.isTranscriptFinal) {
        _modelTurnOpen = false;
      }
    } else if (event.audioContextEvent) {
      final context = event.audioContext;
      if (context == null) {
        // 缺 run/turn/chunk id 的回执会被上游判成 invalid_public_request，
        // 宁可不回；日志里留一条，看上游是不是换了字段。
        if (_emptyContexts++ < 3) {
          _log.warning('MOSS 音频上下文缺 run/turn/chunk id，这一块不回执');
        }
        return;
      }
      // 上下文先到、音频帧后到，按到达顺序配对。
      _audioContexts.add(context);
      _turnContext ??= context;
    } else if (event.action == 'response.audio.started') {
      _userTurnOpen = false;
      _modelTurnOpen = false;
      _modelTurnTranscriptSeen = false;
      _player?.resetPlayed();
      _resetMossTurn();
    } else if (event.audioStop || event.interrupted) {
      _modelTurnOpen = false;
      final context = _turnContext ??
          (_audioContexts.isEmpty ? null : _audioContexts.first);
      unawaited(() async {
        final played = await _player?.stop() ?? 0;
        _resetMossTurn();
        if (context == null) return;
        _sendEvent(
          'playback.stopped',
          MossLiveProtocol.playbackStopped(
            runId: context.runId,
            turnId: context.turnId,
            playedAudioMs: played,
          ),
        );
      }());
    } else if (event.action == 'response.audio.done') {
      _modelTurnOpen = false;
      _turnDoneSeen = true;
      _maybeSendPlaybackCompleted();
    } else if (event.closed && _live) {
      _mossCloseReason = event.closeReason;
      _live = false;
      _mossTools?.dispose();
      onRemoteClose();
    }
  }

  /// 上游要求：收到 `response.audio.done` **并且**这一轮音频真的播完，才回
  /// `playback.completed`。回早了等于告诉模型「用户已经听完了」，它会按没说完的
  /// 话接着讲，轮次就乱了；不回回执的话，上游两秒后就会停发（playback_timeout）。
  void _maybeSendPlaybackCompleted() {
    if (!_turnDoneSeen || _turnChunksPending > 0) return;
    final context = _turnContext;
    _turnContext = null;
    _turnDoneSeen = false;
    if (context == null) return;
    _sendEvent('playback.completed', MossLiveProtocol.playbackCompleted(context));
  }

  void _resetMossTurn() {
    _audioContexts.clear();
    _turnContext = null;
    _turnDoneSeen = false;
    _turnChunksPending = 0;
  }

  void _onBinary(Uint8List bytes) {
    if (provider != LiveVoiceProvider.mossLive || bytes.isEmpty) return;
    final context =
        _audioContexts.isEmpty ? null : _audioContexts.removeAt(0);
    if (context == null && _missingContexts++ < 3) {
      _log.warning('MOSS 音频帧没有配对的 response.audio.context，这块不回执');
    }
    final tagged = bytes.length.isOdd && bytes.first == MossLiveProtocol.audioTag;
    final pcm = tagged ? Uint8List.sublistView(bytes, 1) : bytes;
    if (_mossBinary++ < 8) {
      _log.info('MOSS 音频帧 ${bytes.length}B 首字节='
          '0x${bytes.first.toRadixString(16).padLeft(2, '0')} '
          '按 tagged-v1 剥标签=$tagged');
    }
    _liveAudioChunks++;
    _liveAudioBytes += pcm.length;
    _turnChunksPending++;
    _notifyActivity(fromUser: false);
    unawaited(_player?.enqueue(PcmPlaybackChunk(
      pcm: pcm,
      sampleRate: MossLiveProtocol.outputSampleRate,
      onPlayed: () {
        if (_turnChunksPending > 0) _turnChunksPending--;
        if (context != null) {
          _sendEvent(
            'playback.chunk.completed',
            MossLiveProtocol.playbackChunkCompleted(context),
          );
        }
        _maybeSendPlaybackCompleted();
      },
    )));
  }

  void _emitTranscript({
    required bool fromUser,
    required String text,
    bool replace = false,
  }) {
    final forceNew = fromUser ? !_userTurnOpen : !_modelTurnOpen;
    if (fromUser) {
      _userTurnOpen = true;
    } else {
      _modelTurnOpen = true;
    }
    onTranscript(
      fromUser: fromUser,
      text: text,
      replace: replace,
      forceNew: forceNew,
    );
  }

  void _completeReady() {
    if (_ready != null && !_ready!.isCompleted) _ready!.complete();
  }

  void _failReady(GptLiveException error) {
    if (_closed) return;
    final ready = _ready;
    if (ready != null && !ready.isCompleted) {
      ready.completeError(error);
      return;
    }
    if (_live) {
      _live = false;
      _mossTools?.dispose();
      _log.warning('${provider.id} 通话中失败：$error');
      onFailed(error.detail ?? error.code);
      return;
    }
    // 确认已经到手、但还没算接通（正在开麦克风）：先记下，_start 里抛出去。
    // 以前这段时间里的拒绝会被丢掉，连接就这么带着一条死会话继续跑。
    _connectFailure ??= error;
  }

  /// 通话中收到的帧，只记前几条，写进应用日志。
  void _logFrame(String kind, Object? payload) {
    if (!_live) return;
    _liveFrames++;
    if (_liveFrames > 12) return;
    _log.info('${provider.id} 帧 #$_liveFrames $kind：${_snippet(payload)}');
  }

  /// 帧内容压成一行：文本截断，二进制给前 16 字节。
  String _snippet(Object? payload) {
    if (payload is List<int>) {
      final head = payload
          .take(16)
          .map((b) => b.toRadixString(16).padLeft(2, '0'))
          .join(' ');
      return '前 16 字节 $head';
    }
    final text = payload.toString().replaceAll(RegExp(r'\s+'), ' ').trim();
    return text.length > 160 ? '${text.substring(0, 160)}…' : text;
  }

  /// 接通阶段收到的原始回执，只留前几条、每条截断，够定位就行。
  void _rememberConnect(String raw) {
    if (_live) return;
    _connectReceived++;
    if (_connectSamples.length >= 3) return;
    final text = raw.replaceAll(RegExp(r'\s+'), ' ').trim();
    _connectSamples.add(text.length > 160 ? '${text.substring(0, 160)}…' : text);
  }

  /// 超时和断开时把现场说清楚：卡在握手还是等确认、服务端到底回了什么。
  String _connectDetail() {
    final parts = <String>[];
    if (!_socketConnected) {
      parts.add('WebSocket 握手还没完成，发出去的 setup 可能还堵在本地');
    } else if (_connectReceived == 0) {
      parts.add('连上了，但服务端一条消息都没回');
    } else {
      parts.add('服务端回了 $_connectReceived 条消息，都不是确认');
    }
    if (provider == LiveVoiceProvider.geminiLive) {
      final voice = voiceName?.trim() ?? '';
      if (voice.isNotEmpty) parts.add('音色 $voice');
    } else if (provider.isStepAudio) {
      parts.add('等待 ${_stepSession.waitingFor}');
    } else {
      parts.add('卡在 ${_mossHandshake.step}');
    }
    if (_connectSamples.isNotEmpty) {
      parts.add('回执：${_connectSamples.join(' / ')}');
    }
    final text = '（${parts.join('；')}）';
    return text.length > 480 ? '${text.substring(0, 480)}…' : text;
  }

  void _sendText(String payload) {
    if (_closed) return;
    try {
      _channel?.sink.add(payload);
    } catch (e) {
      if (provider.isStepAudio) {
        _failReady(const GptLiveException('step_send', '阶跃连接发送失败，请重新拨号。'));
        return;
      }
      _log.warning('send failed: $e');
    }
  }

  /// 协议事件发送。回执有没有真的发出去是这类问题的第一现场：
  /// 上游收不到 `playback.completed` 就不知道这一轮听完了。
  void _sendEvent(String action, String payload) {
    if (_sentEvents++ < 40 ||
        action == 'playback.completed' ||
        action == 'conversation.item.create' ||
        action == 'response.create') {
      _log.info('${provider.id} 发出 $action');
    }
    _sendText(payload);
  }

  Future<void> _release() async {
    _mossTools?.dispose();
    _mossTools = null;
    _log.info('${provider.id} 收尾：帧=$_liveFrames 音频块=$_liveAudioChunks '
        '音频字节=$_liveAudioBytes 解析失败=$_unparsedFrames '
        '麦克风块=$_micChunks 麦克风字节=$_micBytes 静音块=$_micSilent '
        '麦克风断流=$_micGaps 发出事件=$_sentEvents');
    await _micSub?.cancel();
    _micSub = null;
    final mic = _recorder;
    _recorder = null;
    if (mic != null) {
      try {
        await mic.stop();
      } catch (_) {}
      if (_ownsRecorder) {
        try {
          await mic.dispose();
        } catch (_) {}
      }
    }
    await _player?.dispose();
    _player = null;
    await _socketSub?.cancel();
    _socketSub = null;
    try {
      await _channel?.sink.close();
    } catch (_) {}
    _channel = null;
    try {
      await _audioRoute.invokeMethod('setCallActive', {'active': false});
    } catch (_) {}
    try {
      await VoiceCallAudioSession.instance.exit();
    } catch (_) {}
  }
}
