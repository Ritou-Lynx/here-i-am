import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/voice_call_audio_session.dart';
import 'package:memex/utils/logger.dart';

import 'haru_live_protocol.dart';
import 'haru_reference_audio.dart';
import 'live_voice_persona.dart';

/// Haru-122B 的通话连接：hosted Realtime 呼叫（multipart 带参考音频）+ WebRTC 音频。
///
/// 不走 PcmDuplexCall 的裸 PCM 路：Haru 的 WebSocket 传输要 Ogg/Opus 封装，
/// 而 WebRTC 让 libwebrtc 原生编解码 Opus，项目已有的 flutter_webrtc 就够。
/// 回调面与 PcmDuplexCall 一致，GptLiveCall 用同一套转写/失败/收尾逻辑接它。
/// 挂断走 REST hangup（hosted 文档），不再发开源服务端的 session.end。
///
/// 与另两家的差别：只回模型文本（没有用户转写），也不接受文本插话；
/// 让她先开口靠角色卡【情境】里的催睡说明，不靠 cue 事件。
class HaruDuplexCall {
  HaruDuplexCall({
    required this.apiKey,
    required this.baseUrl,
    required this.identity,
    required this.referencePath,
    this.language = HaruLiveProtocol.callLanguage,
    required this.onTranscript,
    required this.onLive,
    required this.onFailed,
    required this.onRemoteClose,
  });

  final String apiKey;
  final String baseUrl;
  final LiveVoiceIdentity identity;

  /// 会话级语言（zh/en）：决定角色卡模板与 session.language，一通一种。
  final String language;

  /// 参考音频本地路径：Haru 的音色由这段音频克隆，随呼叫 multipart 上传。
  final String referencePath;
  final void Function({
    required bool fromUser,
    required String text,
    required bool replace,
    required bool forceNew,
  }) onTranscript;
  final void Function() onLive;
  final void Function(String message) onFailed;
  final void Function() onRemoteClose;

  static const _audioRoute = MethodChannel('com.memexlab.memex/audio_route');
  final _log = getLogger('HaruDuplexCall');

  RTCPeerConnection? _pc;
  RTCDataChannel? _dc;
  RTCDataChannel? _serverDc;
  Timer? _readyFallback;
  Timer? _statsTimer;
  int _lastOutPackets = 0;
  int _lastInPackets = 0;
  int _inZeroStreak = 0;
  MediaStream? _mic;
  String? _callId;
  Completer<void>? _ready;
  DateTime? _lastTextAt;
  var _modelTurnOpen = false;
  var _muted = false;
  var _speakerOn = true;
  var _closed = false;
  var _live = false;
  var _sawEvents = false;

  /// 收到过任何服务端事件。静音看门狗靠转写计活动，Haru 没事件时不能判静音。
  bool get hasEvents => _sawEvents;

  bool get muted => _muted;

  Future<void> start() async {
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
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      await Helper.setAndroidAudioConfiguration(
        AndroidAudioConfiguration.communication,
      );
    }
    _ready = Completer<void>();

    final limits = await HaruLiveProtocol.fetchReferenceLimits(
      baseUrl: baseUrl,
      apiKey: apiKey,
    );
    final reference = File(referencePath);
    if (!reference.existsSync() || reference.lengthSync() == 0) {
      throw const GptLiveException(
        'no_reference',
        '参考音频文件不在了，去 设置 → 语音播放 重新选一段',
      );
    }
    final wav = HaruReferenceAudio.normalize(
      await reference.readAsBytes(),
      sampleRate: limits.sampleRateHz,
      maxSeconds: limits.maxSeconds,
    );
    if (wav.seconds < limits.minSeconds) {
      throw GptLiveException(
        'reference_too_short',
        '参考音频只有 ${wav.seconds.toStringAsFixed(1)} 秒，'
        '至少要 ${limits.minSeconds.toStringAsFixed(0)} 秒单人说话',
      );
    }
    if (wav.bytes.length > limits.maxWavBytes) {
      throw const GptLiveException(
        'reference_too_large',
        '参考音频归一后仍超过服务端体积上限，剪短一点再试',
      );
    }
    final card = LiveVoicePersona.haruCard(
      identity,
      maxChars: limits.personaMaxChars ?? HaruLiveProtocol.systemPromptMaxChars,
      language: language,
    );
    _log.info('call language=$language, card head='
        '${card.length > 48 ? card.substring(0, 48) : card}');

    final pc = await createPeerConnection({
      'iceServers': HaruLiveProtocol.stunServers,
    });
    _pc = pc;
    _mic = await navigator.mediaDevices.getUserMedia({
      'audio': {
        'echoCancellation': true,
        'noiseSuppression': true,
        'autoGainControl': true,
      },
      'video': false,
    });
    for (final track in _mic!.getAudioTracks()) {
      await pc.addTrack(track, _mic!);
    }
    _log.info('mic tracks: ${_mic!.getAudioTracks().length}, '
        'enabled=${_mic!.getAudioTracks().map((t) => t.enabled).toList()}');
    pc.onTrack = (event) {
      _log.info('remote track: ${event.track.kind} id=${event.track.id}');
    };
    // 只开开源约定的 negotiated id=4。实测同 label 多开 0–4 会搅乱
    // flutter_webrtc 的通道路由（Dart 回调全哑、模型几分钟后停答），已回退。
    // hosted 的 events 通道实测不送消息：字幕缺失是服务端行为，客户端接受纯语音。
    final dc = await pc.createDataChannel(
      HaruLiveProtocol.eventsChannelLabel,
      RTCDataChannelInit()
        ..negotiated = true
        ..id = HaruLiveProtocol.eventsChannelId,
    );
    _dc = dc;
    _wireChannel(dc, 'negotiated');
    pc.onDataChannel = (channel) {
      _log.info('server datachannel: label=${channel.label} id=${channel.id}');
      _serverDc = channel;
      _wireChannel(channel, 'server');
    };
    pc.onConnectionState = (state) {
      _log.info('pc state: $state');
      if (state == RTCPeerConnectionState.RTCPeerConnectionStateConnected) {
        // 兜底：音频都通了却迟迟没有 ready 事件时 6 秒放行，不让用户干等。
        _readyFallback?.cancel();
        _readyFallback = Timer(const Duration(seconds: 6), () {
          if (_ready != null && !_ready!.isCompleted) {
            _log.warning('ready fallback: connected but no session.ready');
            _completeReady();
          }
        });
      } else if (state ==
              RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
          state ==
              RTCPeerConnectionState.RTCPeerConnectionStateDisconnected) {
        if (_live) {
          _live = false;
          onRemoteClose();
        } else {
          _failReady(const GptLiveException(
            'connection_lost',
            'WebRTC 连接没建起来或中途断了',
          ));
        }
      }
    };

    pc.onIceConnectionState = (state) {
      _log.info('ice state: $state');
    };
    _startStatsLog();

    final offer = await pc.createOffer({'offerToReceiveAudio': true});
    await pc.setLocalDescription(offer);
    await _waitIceGathering(pc);
    final local = await pc.getLocalDescription();
    final ticket = await HaruLiveProtocol.startRealtimeCall(
      baseUrl: baseUrl,
      apiKey: apiKey,
      sdp: local?.sdp ?? offer.sdp ?? '',
      session: HaruLiveProtocol.sessionSettings(
        instructions: card,
        language: language,
      ),
      wav: wav.bytes,
      referenceCard: HaruLiveProtocol.referenceCard(),
    );
    _callId = ticket.callId;
    _log.info('call created: ${ticket.callId}');
    await pc.setRemoteDescription(
      RTCSessionDescription(ticket.answerSdp, 'answer'),
    );
    // session.ready 在通道打开后才到；hosted 平台预填角色卡可能要几秒。
    await _ready!.future.timeout(
      const Duration(seconds: 30),
      onTimeout: () => throw const GptLiveException(
        'timeout',
        '连上了但一直没等到 session.ready',
      ),
    );
    await _applySpeaker(_speakerOn);
    _live = true;
    onLive();
  }

  /// 每 10 秒采样 ICE 状态、选中路径与音频收发包增量：
  /// "对方不回应"时据此区分客户端丢包断链与服务端停发。
  void _startStatsLog() {
    _statsTimer?.cancel();
    _statsTimer = Timer.periodic(const Duration(seconds: 10), (_) async {
      final pc = _pc;
      if (pc == null || _closed) return;
      try {
        final reports = await pc.getStats();
        var pair = '-';
        var out = 0;
        var inn = 0;
        for (final r in reports) {
          final v = r.values;
          if (r.type == 'candidate-pair' &&
              (v['nominated'] == true || v['selected'] == true) &&
              v['state'] == 'succeeded') {
            pair = '${v['localCandidateType']}->${v['remoteCandidateType']} '
                'rtt=${v['currentRoundTripTime']}';
          } else if (r.type == 'outbound-rtp' && v['kind'] == 'audio') {
            out = (v['packetsSent'] as num?)?.toInt() ?? 0;
          } else if (r.type == 'inbound-rtp' && v['kind'] == 'audio') {
            inn = (v['packetsReceived'] as num?)?.toInt() ?? 0;
          }
        }
        _log.info('stats: ice=${pc.iceConnectionState} pair=$pair '
            'out+${out - _lastOutPackets} in+${inn - _lastInPackets}');
        // 下行静默看门狗：服务端正常时连静默期都送舒适噪（in+ 恒约 450/10s）。
        // 上行在发、下行连续 30 秒 0 包 = hosted 会话停发（实测崩过），
        // 立即报因收尾，不让用户对着死空气说话等 ICE 自己断。
        if (inn - _lastInPackets == 0 && out - _lastOutPackets > 0) {
          _inZeroStreak++;
        } else {
          _inZeroStreak = 0;
        }
        _lastOutPackets = out;
        _lastInPackets = inn;
        if (_inZeroStreak >= 3 && _live) {
          _log.warning('server silent watchdog: in+0 for 30s, uplink alive');
          _inZeroStreak = 0;
          _live = false;
          onFailed(
            '服务端停止发送音频（本机链路正常），hosted 会话可能已中断，重拨可恢复',
          );
        }
      } catch (e) {
        _log.warning('stats failed: $e');
      }
    });
  }

  void _wireChannel(RTCDataChannel dc, String origin) {
    dc.onDataChannelState = (state) {
      _log.info('$origin channel state: $state');
    };
    dc.onMessage = (msg) {
      if (msg.isBinary) {
        // hosted 万一用二进制送 JSON：试解，解不出只记长度。
        try {
          _onEvent(utf8.decode(msg.binary));
        } catch (_) {
          _log.info('$origin binary message ${msg.binary.length}B');
        }
        return;
      }
      _onEvent(msg.text);
    };
  }

  void _onEvent(String raw) {
    _log.info('event: ${raw.length > 200 ? '${raw.substring(0, 200)}…' : raw}');
    final event = HaruLiveProtocol.parseEvent(raw);
    if (event == null) return;
    _sawEvents = true;
    // 任何非错误事件都证明会话活着；hosted 的 ready 事件名可能和开源不同。
    if (!event.isError) _completeReady();
    if (event.isReady) {
      _completeReady();
    } else if (event.isText && event.text != null && event.text!.isNotEmpty) {
      _emitModelText(event.text!);
    } else if (event.isError) {
      _failReady(GptLiveException('haru', event.message ?? '服务端报错'));
    } else if (event.isDone) {
      if (_live) {
        _live = false;
        onRemoteClose();
      } else {
        _failReady(const GptLiveException(
          'session_done',
          '会话在接通前就结束了',
        ));
      }
    } else if (event.isLatency) {
      _log.fine('server lag ${event.lagMs}ms');
    }
  }

  /// Haru 按帧吐模型文本，没有 turn 边界事件：同一段话的碎片追加到当前轮，
  /// 静默超过 2 秒再开口算新一轮。用户侧没有转写，不产生用户轮。
  void _emitModelText(String text) {
    final now = DateTime.now();
    final gap = _lastTextAt == null
        ? const Duration(days: 1)
        : now.difference(_lastTextAt!);
    _lastTextAt = now;
    final forceNew = !_modelTurnOpen || gap > const Duration(seconds: 2);
    _modelTurnOpen = true;
    onTranscript(
      fromUser: false,
      text: text,
      replace: false,
      forceNew: forceNew,
    );
  }

  void _completeReady() {
    if (_ready != null && !_ready!.isCompleted) {
      _log.info('ready completed');
      _ready!.complete();
    }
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

  void setMuted(bool value) {
    _muted = value;
    for (final t in _mic?.getAudioTracks() ?? const <MediaStreamTrack>[]) {
      t.enabled = !value;
    }
  }

  Future<void> setSpeaker(bool value) async {
    _speakerOn = value;
    await _applySpeaker(value);
  }

  /// Android 走 audio_route 通道：原生层带外接设备守卫和通话中耳机插拔
  /// 跟随；Helper.setSpeakerphoneOn 会无条件强开外放、压住耳机。
  Future<void> _applySpeaker(bool enabled) async {
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      try {
        await _audioRoute
            .invokeMethod('setSpeakerphone', {'enabled': enabled});
      } catch (e) {
        _log.warning('setSpeakerphone failed: $e');
      }
      return;
    }
    try {
      await Helper.setSpeakerphoneOn(enabled);
    } catch (e) {
      _log.warning('setSpeakerphoneOn failed: $e');
    }
  }

  /// Haru 的 events 通道只认 session.end，插不进文本；先开口靠角色卡【情境】。
  void speakCue(String text) {}

  Future<void> hangUp() async {
    if (_closed) return;
    _closed = true;
    if (_ready != null && !_ready!.isCompleted) _ready!.complete();
    final callId = _callId;
    _callId = null;
    if (callId != null) {
      try {
        await HaruLiveProtocol.hangupRealtime(
          baseUrl: baseUrl,
          apiKey: apiKey,
          callId: callId,
        );
      } catch (e) {
        // 404/503 在协议层已视为已结束；其余失败也只记日志，本地照常收干净。
        _log.warning('hangup request failed: $e');
      }
    }
    await _release();
  }

  Future<void> _waitIceGathering(RTCPeerConnection pc) async {
    if (pc.iceGatheringState ==
        RTCIceGatheringState.RTCIceGatheringStateComplete) {
      return;
    }
    final done = Completer<void>();
    pc.onIceGatheringState = (state) {
      if (state == RTCIceGatheringState.RTCIceGatheringStateComplete &&
          !done.isCompleted) {
        done.complete();
      }
    };
    // 公网 STUN 收集 srflx 候选通常一两秒；最多等 3 秒用已收集到的继续。
    await done.future.timeout(const Duration(seconds: 3), onTimeout: () {});
  }

  Future<void> _release() async {
    _readyFallback?.cancel();
    _readyFallback = null;
    _statsTimer?.cancel();
    _statsTimer = null;
    try {
      for (final t in _mic?.getTracks() ?? const <MediaStreamTrack>[]) {
        await t.stop();
      }
      await _mic?.dispose();
    } catch (_) {}
    _mic = null;
    try {
      await _dc?.close();
    } catch (_) {}
    _dc = null;
    try {
      await _serverDc?.close();
    } catch (_) {}
    _serverDc = null;
    try {
      await _pc?.close();
    } catch (_) {}
    _pc = null;
    try {
      await _audioRoute.invokeMethod('setCallActive', {'active': false});
    } catch (_) {}
    try {
      await VoiceCallAudioSession.instance.exit();
    } catch (_) {}
  }
}