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
import 'pcm_chunk_player.dart';

/// Gemini Live 4 / MOSS Live 的通话连接：WebSocket 传 PCM，人设按各自字段注入。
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
    this.player,
    this.recorder,
  });

  final LiveVoiceProvider provider;
  final String apiKey;
  final LiveVoiceIdentity identity;
  final List<GptLiveHistoryMessage> history;

  /// Gemini 的音色名；空表示用模型默认声音。MOSS 不接受音色参数。
  final String? voiceName;
  final void Function({
    required bool fromUser,
    required String text,
    required bool replace,
    required bool forceNew,
  }) onTranscript;
  final void Function() onLive;
  final void Function(String message) onFailed;
  final void Function() onRemoteClose;
  final PcmChunkPlayer? player;
  final AudioRecorder? recorder;

  static const _audioRoute = MethodChannel('com.memexlab.memex/audio_route');
  final _log = getLogger('PcmDuplexCall');

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _socketSub;
  StreamSubscription<Uint8List>? _micSub;
  AudioRecorder? _recorder;
  PcmChunkPlayer? _player;
  Completer<void>? _ready;
  MossAudioContext? _pendingAudio;
  MossAudioContext? _turnAudio;
  var _userTurnOpen = false;
  var _modelTurnOpen = false;
  var _muted = false;
  var _speakerOn = true;
  var _closed = false;
  var _live = false;
  var _ownsRecorder = false;

  bool get muted => _muted;

  Future<void> start() async {
    if (provider == LiveVoiceProvider.gptLive) {
      throw const GptLiveException('wrong_provider', 'GPT-Live 不走这条连接');
    }
    try {
      await _start();
    } catch (_) {
      // 接不通也要把音频会话、麦克风和连接收干净，否则下一通会卡在通话音量里。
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
    final channel = provider == LiveVoiceProvider.geminiLive
        ? IOWebSocketChannel.connect(GeminiLiveProtocol.endpoint(apiKey))
        : IOWebSocketChannel.connect(
            MossLiveProtocol.endpoint(),
            headers: MossLiveProtocol.headers(apiKey),
          );
    _channel = channel;
    _socketSub = channel.stream.listen(
      _onMessage,
      onError: (Object e) {
        _failReady(GptLiveException('socket', LiveVoiceProbe.describeError(e)));
      },
      onDone: () {
        if (!(_ready?.isCompleted ?? true)) {
          if (_closed) {
            _ready?.complete();
          } else {
            _ready?.completeError(
              const GptLiveException('socket_closed', '连接在接通前断开了'),
            );
          }
          return;
        }
        if (_live && !_closed) {
          _live = false;
          onRemoteClose();
        }
      },
    );
    if (provider == LiveVoiceProvider.geminiLive) {
      _sendText(jsonEncode(GeminiLiveProtocol.setup(
        systemInstruction: LiveVoicePersona.geminiSystemInstruction(identity),
        voiceName: voiceName,
      )));
    } else {
      _sendText(MossLiveProtocol.attachSession());
    }
    await _ready!.future.timeout(
      const Duration(seconds: 15),
      onTimeout: () {
        throw const GptLiveException('timeout', '接通超时');
      },
    );
    if (_closed) return;
    await _applySpeaker();
    await _startMic();
    if (_closed) return;
    _live = true;
    onLive();
    if (identity.callReason.trim().isNotEmpty &&
        provider == LiveVoiceProvider.geminiLive) {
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

  /// Gemini 用一条文本让她开口。MOSS 没有这种事件，多发字段会把连接断开。
  void speakCue(String text) {
    final cue = text.trim();
    if (cue.isEmpty || _closed) return;
    if (provider != LiveVoiceProvider.geminiLive) return;
    _sendText(GeminiLiveProtocol.textCue(cue));
  }

  Future<void> hangUp() async {
    if (_closed) return;
    _closed = true;
    if (_ready != null && !_ready!.isCompleted) _ready!.complete();
    if (provider == LiveVoiceProvider.mossLive) {
      _sendText(MossLiveProtocol.closeSession());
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
    final stream = await mic.startStream(const RecordConfig(
      encoder: AudioEncoder.pcm16bits,
      sampleRate: GeminiLiveProtocol.inputSampleRate,
      numChannels: 1,
      echoCancel: true,
      noiseSuppress: true,
      autoGain: true,
    ));
    _micSub = stream.listen((chunk) {
      if (_closed || chunk.isEmpty) return;
      final pcm = _muted ? Uint8List(chunk.length) : chunk;
      if (provider == LiveVoiceProvider.geminiLive) {
        _sendText(GeminiLiveProtocol.audioEvent(pcm));
      } else {
        _channel?.sink.add(MossLiveProtocol.tagAudio(pcm));
      }
    });
  }

  void _onMessage(dynamic message) {
    if (_closed) return;
    if (message is List<int>) {
      _onBinary(Uint8List.fromList(message));
      return;
    }
    if (message is! String) return;
    if (provider == LiveVoiceProvider.geminiLive) {
      _onGemini(message);
    } else {
      _onMoss(message);
    }
  }

  void _onGemini(String raw) {
    final event = GeminiLiveProtocol.parse(raw);
    if (event == null) return;
    if (event.error != null) {
      _failReady(GptLiveException('gemini', event.error));
      return;
    }
    if (event.setupComplete) {
      final prior = GeminiLiveProtocol.historyMessage(history);
      if (prior != null) _sendText(jsonEncode(prior));
      _completeReady();
    }
    if (event.inputTranscript != null) {
      _emitTranscript(fromUser: true, text: event.inputTranscript!);
    }
    if (event.outputTranscript != null) {
      _emitTranscript(fromUser: false, text: event.outputTranscript!);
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
      unawaited(_player?.enqueue(PcmPlaybackChunk(
        pcm: audio.pcm,
        sampleRate: audio.sampleRate,
      )));
    }
  }

  void _onMoss(String raw) {
    final event = MossLiveProtocol.parse(raw);
    if (event == null) return;
    if (event.error != null &&
        (event.sessionUpdated || event.action == 'error')) {
      _failReady(GptLiveException('moss', event.error));
      return;
    }
    if (event.attached) {
      final persona = LiveVoicePersona.moss(identity);
      _sendText(jsonEncode(MossLiveProtocol.sessionUpdate(persona)));
      return;
    }
    if (event.sessionUpdated) {
      _sendText(MossLiveProtocol.mediaMode());
      _sendText(MossLiveProtocol.micState(enabled: true));
      _completeReady();
      return;
    }
    if (event.inputTranscript && event.text != null) {
      _emitTranscript(fromUser: true, text: event.text!, replace: true);
    } else if (event.outputTranscript && event.text != null) {
      _emitTranscript(fromUser: false, text: event.text!, replace: true);
    } else if (event.audioContextEvent && event.audioContext != null) {
      _pendingAudio = event.audioContext;
      _turnAudio ??= event.audioContext;
    } else if (event.action == 'response.audio.started') {
      _player?.resetPlayed();
      _turnAudio = null;
    } else if (event.audioStop) {
      final context = _turnAudio ?? _pendingAudio;
      unawaited(() async {
        final played = await _player?.stop() ?? 0;
        if (context == null) return;
        _sendText(MossLiveProtocol.playbackStopped(
          runId: context.runId,
          turnId: context.turnId,
          playedAudioMs: played,
        ));
      }());
    } else if (event.action == 'response.audio.done' && _turnAudio != null) {
      final context = _turnAudio!;
      _sendText(MossLiveProtocol.playbackCompleted(context));
      _turnAudio = null;
    } else if (event.closed && _live) {
      _live = false;
      onRemoteClose();
    }
  }

  void _onBinary(Uint8List bytes) {
    if (provider != LiveVoiceProvider.mossLive || bytes.isEmpty) return;
    final context = _pendingAudio;
    _pendingAudio = null;
    final pcm = bytes.length.isOdd && bytes.first == MossLiveProtocol.audioTag
        ? Uint8List.sublistView(bytes, 1)
        : bytes;
    unawaited(_player?.enqueue(PcmPlaybackChunk(
      pcm: pcm,
      sampleRate: MossLiveProtocol.outputSampleRate,
      onPlayed: context == null
          ? null
          : () => _sendText(MossLiveProtocol.playbackChunkCompleted(context)),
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
    if (_ready != null && !_ready!.isCompleted) {
      _ready!.completeError(error);
      return;
    }
    if (_live) {
      _live = false;
      onFailed(error.detail ?? error.code);
    }
  }

  void _sendText(String payload) {
    if (_closed) return;
    try {
      _channel?.sink.add(payload);
    } catch (e) {
      _log.warning('send failed: $e');
    }
  }

  Future<void> _release() async {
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
