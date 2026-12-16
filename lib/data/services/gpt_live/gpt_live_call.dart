import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import 'package:memex/agent/companion_agent/companion_persona_prompt_builder.dart';
import 'package:memex/data/services/character_service.dart';
import 'package:memex/domain/models/character_model.dart';
import 'package:memex/data/services/persona_chat_service.dart';
import 'package:memex/utils/logger.dart';
import 'package:memex/utils/user_storage.dart';

import 'package:memex/data/services/live_voice/haru_duplex_call.dart';
import 'package:memex/data/services/live_voice/live_voice_persona.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/data/services/live_voice/moss_live_voice.dart';
import 'package:memex/data/services/live_voice/pcm_duplex_call.dart';

import 'gpt_live_client_delegate.dart';
import 'gpt_live_idle_watch.dart';
import 'gpt_live_protocol.dart';
import 'gpt_live_settings.dart';

enum GptLiveCallPhase { idle, connecting, live, ending, ended, failed }

/// 全双工通话。GPT-Live 与 Haru 走 WebRTC，Gemini、MOSS 和阶跃走 WebSocket PCM。
///
/// 第一版只跑在前台（通话页开着时），不进前台服务 isolate；挂断后把转写按轮写回聊天记录。
/// 人设和最近聊天记录在建会话时注入（instructions + input）；若开启手机端委托（`client`），
/// 通话中收到 `session.delegation.created` 时由 [GptLiveClientDelegate] 调只读个人工具回传结果。
class GptLiveCall extends ChangeNotifier {
  GptLiveCall({
    required this.characterId,
    this.callReason = '',
    GptLiveClientDelegate? clientDelegate,
    @visibleForTesting Future<void> Function(String payload)? sendEventOverride,
  }) : _clientDelegate = clientDelegate ?? GptLiveClientDelegate(),
       _sendEventOverride = sendEventOverride;

  final String characterId;

  /// 非空表示这是一通主动打来的催睡电话，内容是起因（床头哨兵的判醒原因）。
  /// 会写进 instructions，并让她接通后先开口。
  final String callReason;

  final GptLiveClientDelegate _clientDelegate;
  final Future<void> Function(String payload)? _sendEventOverride;

  bool get isNudge => callReason.trim().isNotEmpty;
  bool _greeted = false;
  bool _isClientDelegation = false;
  final Set<String> _inFlightDelegations = <String>{};
  final Set<String> _cancelledDelegations = <String>{};
  static final _log = getLogger('GptLiveCall');

  static const _audioRoute = MethodChannel('com.memexlab.memex/audio_route');

  GptLiveCallPhase phase = GptLiveCallPhase.idle;
  String? characterName;
  String sourceLabel = LiveVoiceProvider.gptLive.label;
  String? _characterAvatar;
  String? error;
  bool muted = false;
  bool speakerOn = true;
  int usageSeconds = 0;
  DateTime? startedAt;

  /// 本通怎么结束的，写进“上次通话”记录，方便查断线原因。
  String? _endReason;
  String? _lastServerError;
  bool _recorded = false;
  final transcript = GptLiveTranscript();

  RTCPeerConnection? _pc;
  RTCDataChannel? _dc;
  PcmDuplexCall? _pcm;
  String? _stepDiagnostics;
  HaruDuplexCall? _haru;
  MediaStream? _mic;
  Completer<void>? _closed;
  bool _persisted = false;
  Future<void>? _persistFuture;
  bool _disposed = false;
  Timer? _idleTimer;
  GptLiveIdleWatch? _idleWatch;

  String get subtitle => transcript.lastLine;
  String? get stepStatus => _pcm?.stepStatus;
  String? get characterAvatar => _characterAvatar;
  String? get endReason => _endReason;
  String? get lastServerError => _lastServerError;

  Future<void> start() async {
    if (phase != GptLiveCallPhase.idle) return;
    _setPhase(GptLiveCallPhase.connecting);
    try {
      final provider = await LiveVoiceSettings.getProvider();
      sourceLabel = provider.label;
      notifyListeners();
      if (provider != LiveVoiceProvider.gptLive) {
        if (provider == LiveVoiceProvider.haruLive) {
          await _startHaru();
        } else {
          await _startPcm(provider);
        }
        return;
      }
      final apiKey = await GptLiveSettings.getApiKey();
      if (apiKey == null) {
        throw const GptLiveException(
          'no_api_key',
          '先在 设置 → 语音播放 里填 OpenAI API Key',
        );
      }
      final voice = await GptLiveSettings.getVoice();
      final delegateModel = await GptLiveSettings.getDelegateModel();
      _isClientDelegation =
          delegateModel == GptLiveProtocol.clientDelegationMode;
      final idleHangupMinutes = await GptLiveSettings.getIdleHangupMinutes();
      final userId = await UserStorage.getUserId();
      final character = userId == null
          ? null
          : await CharacterService.instance.getCharacter(userId, characterId);
      characterName = character?.name;
      _characterAvatar = character?.avatar;
      final instructions = buildInstructions(
        name: character?.name ?? '林埃',
        // 和 App 聊天用同一份林埃身份；旧角色卡的 persona 字段 App 已不再使用。
        persona: CompanionPersonaPromptBuilder.build(
          character ??
              CharacterModel(
                id: characterId,
                name: '林埃',
                tags: const [],
                enabled: true,
              ),
        ),
        now: DateTime.now(),
        extra: await GptLiveSettings.getExtraInstructions(),
        callReason: callReason,
        canDelegate: delegateModel.isNotEmpty,
        canUsePersonalTools: _isClientDelegation,
      );
      final history = [...await _loadHistory()];
      if (isNudge) {
        history.add(GptLiveHistoryMessage(
          'developer',
          GptLiveProtocol.nudgeGreeting(callReason),
        ));
      }

      if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
        await Helper.setAndroidAudioConfiguration(
          AndroidAudioConfiguration.communication,
        );
        try {
          await _audioRoute.invokeMethod('setCallActive', {'active': true});
        } catch (e) {
          _log.warning('setCallActive failed: $e');
        }
      }
      final pc = await createPeerConnection({'iceServers': []});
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
      final dc = await pc.createDataChannel(
        GptLiveProtocol.dataChannelLabel,
        RTCDataChannelInit(),
      );
      _dc = dc;
      dc.onMessage = (msg) {
        if (!msg.isBinary) _onEvent(msg.text);
      };
      pc.onConnectionState = (state) {
        if (state == RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
            state ==
                RTCPeerConnectionState.RTCPeerConnectionStateDisconnected) {
          if (phase == GptLiveCallPhase.live) _fail('connection_lost');
        }
      };

      final offer = await pc.createOffer({'offerToReceiveAudio': true});
      await pc.setLocalDescription(offer);
      await _waitIceGathering(pc);
      final local = await pc.getLocalDescription();
      final created = await GptLiveProtocol.createSession(
        apiKey: apiKey,
        body: GptLiveProtocol.buildSessionRequest(
          offerSdp: local?.sdp ?? offer.sdp ?? '',
          instructions: instructions,
          history: history,
          voice: voice,
          delegateModel: delegateModel,
        ),
      );
      await pc.setRemoteDescription(
        RTCSessionDescription(created.answerSdp, 'answer'),
      );
      await _applySpeakerRoute(speakerOn);
      startedAt = DateTime.now();
      _setPhase(GptLiveCallPhase.live);
      _startIdleWatch(idleHangupMinutes);
    } on GptLiveException catch (e) {
      if (phase != GptLiveCallPhase.connecting) return;
      _fail(e.detail ?? e.code);
    } catch (e, st) {
      if (phase != GptLiveCallPhase.connecting) return;
      _log.warning('start failed: $e\n$st');
      _fail(e.runtimeType.toString());
    }
  }

  Future<void> _startPcm(LiveVoiceProvider provider) async {
    final apiKey = await switch (provider) {
      LiveVoiceProvider.geminiLive => LiveVoiceSettings.getGeminiApiKey(),
      LiveVoiceProvider.mossLive => LiveVoiceSettings.getMossApiKey(),
      LiveVoiceProvider.stepAudio ||
      LiveVoiceProvider.stepAudio25 ||
      LiveVoiceProvider.stepAudio25Plan => LiveVoiceSettings.getStepApiKey(),
      _ => throw const GptLiveException('wrong_provider', '不支持此通话模型'),
    };
    if (apiKey == null) {
      throw GptLiveException(
        'no_api_key',
        '先在 设置 → 语音播放 里填 ${provider.label} 的 API Key',
      );
    }
    final idleHangupMinutes = await GptLiveSettings.getIdleHangupMinutes();
    final identity = await _callIdentity(
      canUsePersonalTools: provider == LiveVoiceProvider.mossLive,
    );
    _pcm = PcmDuplexCall(
      provider: provider,
      apiKey: apiKey,
      identity: identity,
      history: provider == LiveVoiceProvider.geminiLive
          ? await _loadHistory()
          : const [],
      voiceName: switch (provider) {
        LiveVoiceProvider.geminiLive => await LiveVoiceSettings.getGeminiVoice(),
        LiveVoiceProvider.stepAudio ||
        LiveVoiceProvider.stepAudio25 ||
        LiveVoiceProvider.stepAudio25Plan =>
          await LiveVoiceSettings.getStepVoice(),
        _ => null,
      },
      mossVoice: provider == LiveVoiceProvider.mossLive
          ? await LiveVoiceSettings.getMossVoice()
          : MossLiveVoice.serverDefault,
      onTranscript: _onPcmTranscript,
      onActivity: ({required bool fromUser}) {
        _idleWatch?.recordActivity(DateTime.now(), fromUser: fromUser);
      },
      onLive: () {},
      onFailed: (message) {
        if (phase == GptLiveCallPhase.connecting ||
            phase == GptLiveCallPhase.live) {
          _fail(message);
        }
      },
      onRemoteClose: () {
        if (phase == GptLiveCallPhase.live) {
          unawaited(hangUp(reason: 'ended:remote'));
        } else if (phase == GptLiveCallPhase.connecting) {
          _fail('连接断开了');
        }
      },
    );
    await _pcm!.start();
    if (phase != GptLiveCallPhase.connecting) return;
    startedAt = DateTime.now();
    _setPhase(GptLiveCallPhase.live);
    _startIdleWatch(idleHangupMinutes);
  }

  /// PCM / Haru 两条连接共用的身份：和 App 聊天同一份林埃人设。
  Future<LiveVoiceIdentity> _callIdentity({
    bool canUsePersonalTools = false,
  }) async {
    final userId = await UserStorage.getUserId();
    final character = userId == null
        ? null
        : await CharacterService.instance.getCharacter(userId, characterId);
    characterName = character?.name;
    _characterAvatar = character?.avatar;
    return LiveVoiceIdentity(
      name: character?.name ?? '林埃',
      persona: CompanionPersonaPromptBuilder.build(
        character ??
            CharacterModel(
              id: characterId,
              name: '林埃',
              tags: const [],
              enabled: true,
            ),
      ),
      now: DateTime.now(),
      extra: await GptLiveSettings.getExtraInstructions(),
      callReason: callReason,
      canUsePersonalTools: canUsePersonalTools,
    );
  }

  /// Haru：REST 上传参考音频 + 建会话，再走 WebRTC。密钥可空（自建无鉴权服务）。
  Future<void> _startHaru() async {
    final referencePath = await LiveVoiceSettings.getHaruReferencePath();
    if (referencePath == null) {
      throw const GptLiveException(
        'no_reference',
        '先在 设置 → 语音播放 里给 Haru 选一段参考音频（3 秒以上单人说话）',
      );
    }
    final idleHangupMinutes = await GptLiveSettings.getIdleHangupMinutes();
    _haru = HaruDuplexCall(
      apiKey: await LiveVoiceSettings.getHaruApiKey() ?? '',
      baseUrl: await LiveVoiceSettings.getHaruBaseUrl() ?? '',
      identity: await _callIdentity(),
      referencePath: referencePath,
      language: await LiveVoiceSettings.getHaruLanguage(),
      onTranscript: _onPcmTranscript,
      onLive: () {},
      onFailed: (message) {
        if (phase == GptLiveCallPhase.connecting ||
            phase == GptLiveCallPhase.live) {
          _fail(message);
        }
      },
      onRemoteClose: () {
        if (phase == GptLiveCallPhase.live) {
          unawaited(hangUp(reason: 'ended:remote'));
        } else if (phase == GptLiveCallPhase.connecting) {
          _fail('连接断开了');
        }
      },
    );
    await _haru!.start();
    if (phase != GptLiveCallPhase.connecting) return;
    startedAt = DateTime.now();
    _setPhase(GptLiveCallPhase.live);
    _startIdleWatch(idleHangupMinutes);
  }

  void _onPcmTranscript({
    required bool fromUser,
    required String text,
    required bool replace,
    required bool forceNew,
    int? turnOrder,
  }) {
    if (text.isEmpty) return;
    _idleWatch?.recordTranscript(DateTime.now(), fromUser: fromUser);
    transcript.addFlexible(
      fromUser: fromUser,
      text: text,
      replace: replace,
      forceNew: forceNew,
      turnOrder: turnOrder,
    );
    notifyListeners();
  }

  Future<void> setMuted(bool value) async {
    muted = value;
    if (_haru != null) {
      _haru!.setMuted(value);
      notifyListeners();
      return;
    }
    if (_pcm != null) {
      _pcm!.setMuted(value);
      notifyListeners();
      return;
    }
    for (final t in _mic?.getAudioTracks() ?? const <MediaStreamTrack>[]) {
      t.enabled = !value;
    }
    notifyListeners();
  }

  Future<void> setSpeaker(bool value) async {
    speakerOn = value;
    if (_haru != null) {
      await _haru!.setSpeaker(value);
      notifyListeners();
      return;
    }
    if (_pcm != null) {
      await _pcm!.setSpeaker(value);
      notifyListeners();
      return;
    }
    await _applySpeakerRoute(value);
    notifyListeners();
  }

  /// 确保当前已有转写立即落库（幂等，可供通话页退出前等待，杜绝聊天页查库早于写库的竞态）。
  Future<void> ensurePersisted() => _persistFuture ??= _persist();

  /// Android 走 audio_route 通道：原生层带外接设备守卫和通话中耳机插拔
  /// 跟随；Helper.setSpeakerphoneOn 会无条件强开外放、压住耳机。
  Future<void> _applySpeakerRoute(bool enabled) async {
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
    } catch (_) {}
  }

  /// 挂断：立即开始写回转写，同时请求服务端正常关闭（最多等 3 秒）并释放连接。
  Future<void> hangUp({String reason = 'user'}) async {
    if (phase == GptLiveCallPhase.ending || phase == GptLiveCallPhase.ended) {
      await (_persistFuture ?? Future<void>.value());
      return;
    }
    _endReason ??= reason;
    final wasLive = phase == GptLiveCallPhase.live;
    _setPhase(GptLiveCallPhase.ending);
    final persistTask = ensurePersisted();
    if (wasLive && _dc?.state == RTCDataChannelState.RTCDataChannelOpen) {
      _closed = Completer<void>();
      try {
        await _dc!.send(RTCDataChannelMessage(GptLiveProtocol.closeEvent()));
        await _closed!.future.timeout(const Duration(seconds: 3));
      } catch (_) {}
    }
    await Future.wait([_release(), persistTask]);
    await _recordEnd();
    _setPhase(GptLiveCallPhase.ended);
  }

  Future<void> _recordEnd() async {
    if (_recorded) return;
    _recorded = true;
    final start = startedAt;
    try {
      await GptLiveSettings.setLastCallRecord(GptLiveCallRecord(
        // 没接通就失败也要留一条，否则设置页看不到这次为什么没打出去。
        startedAt: start ?? DateTime.now(),
        seconds: start == null ? 0 : DateTime.now().difference(start).inSeconds,
        reason: _endReason ?? 'unknown',
        serverError: _lastServerError,
        stepDiagnostics: _stepDiagnostics,
      ));
    } catch (e) {
      _log.warning('record end failed: $e');
    }
  }

  void _onEvent(String raw) {
    final event = GptLiveEvent.parse(raw);
    switch (event) {
      case GptLiveTranscriptDelta():
        _idleWatch?.recordTranscript(
          DateTime.now(),
          fromUser: event.fromUser,
        );
        transcript.add(event);
        notifyListeners();
      case GptLiveUsage(:final seconds):
        usageSeconds = seconds;
        notifyListeners();
      case GptLiveClosed(:final seconds, :final reason):
        if (seconds != null) usageSeconds = seconds;
        _log.info('closed: $reason ${seconds}s');
        if (_closed != null && !_closed!.isCompleted) {
          _closed!.complete();
        } else if (phase == GptLiveCallPhase.live) {
          // 服务端主动关（超时、对方挂断）：照常收尾
          unawaited(hangUp(reason: 'server:${reason ?? 'unknown'}'));
        }
      case GptLiveError(:final code, :final message):
        _log.warning('server error: $code $message');
        _lastServerError = [code, message].whereType<String>().join(' ');
      case GptLiveStarted():
        _greetIfNudge();
      case GptLiveDelegationCreated(:final delegationId, :final requestText):
        _handleDelegationCreated(delegationId, requestText: requestText);
      case GptLiveDelegationCancelled(:final delegationId):
        _cancelledDelegations.add(delegationId);
        _inFlightDelegations.remove(delegationId);
      case null:
        break;
    }
  }

  @visibleForTesting
  void configureClientDelegationForTesting({
    required bool enabled,
    GptLiveCallPhase? phaseOverride,
  }) {
    _isClientDelegation = enabled;
    if (phaseOverride != null) {
      phase = phaseOverride;
    }
  }

  @visibleForTesting
  void handleEventForTesting(String raw) => _onEvent(raw);

  void _handleDelegationCreated(String delegationId, {String? requestText}) {
    if (!_isClientDelegation || phase != GptLiveCallPhase.live) return;
    if (_inFlightDelegations.contains(delegationId) ||
        _cancelledDelegations.contains(delegationId)) {
      return;
    }
    _inFlightDelegations.add(delegationId);
    final turns = transcript.visibleTurns;
    _sendDataChannelEvent(
      GptLiveProtocol.thinkingEvent('正在查询相关记录…', delegationId: delegationId),
      label: 'delegation thinking',
    );
    unawaited(
      _runClientDelegation(
        delegationId,
        turns: turns,
        requestText: requestText,
      ),
    );
  }

  Future<void> _runClientDelegation(
    String delegationId, {
    required List<GptLiveTurn> turns,
    String? requestText,
  }) async {
    bool isCancelled() =>
        _disposed ||
        !_isClientDelegation ||
        phase != GptLiveCallPhase.live ||
        _cancelledDelegations.contains(delegationId);
    try {
      final result = await _clientDelegate.handle(
        recentTurns: turns,
        requestText: requestText,
        now: DateTime.now(),
        isCancelled: isCancelled,
      );
      if (isCancelled()) return;
      final text = result.trim();
      if (text.isEmpty) return;
      _sendDataChannelEvent(
        GptLiveProtocol.commentaryEvent(text, delegationId: delegationId),
        label: 'delegation commentary',
      );
    } catch (e, st) {
      _log.warning('client delegation failed ($delegationId): $e\n$st');
    } finally {
      _inFlightDelegations.remove(delegationId);
    }
  }

  void _sendDataChannelEvent(String payload, {required String label}) {
    final override = _sendEventOverride;
    if (override != null) {
      unawaited(
        override(payload)
            .catchError((Object e) => _log.warning('$label send failed: $e')),
      );
      return;
    }
    final dc = _dc;
    if (dc == null || dc.state != RTCDataChannelState.RTCDataChannelOpen) {
      return;
    }
    unawaited(
      dc
          .send(RTCDataChannelMessage(payload))
          .catchError((Object e) => _log.warning('$label send failed: $e')),
    );
  }

  /// 催睡来电：session.started 后发一次 commentary 让她先开口（只发一次）。
  void _greetIfNudge() {
    if (!isNudge || _greeted) return;
    final dc = _dc;
    if (dc == null || dc.state != RTCDataChannelState.RTCDataChannelOpen) {
      return;
    }
    _greeted = true;
    unawaited(dc
        .send(RTCDataChannelMessage(
          GptLiveProtocol.commentaryEvent(
            GptLiveProtocol.nudgeGreeting(callReason),
          ),
        ))
        .catchError((Object e) => _log.warning('greeting send failed: $e')));
  }

  void _startIdleWatch(int idleMinutes) {
    _idleTimer?.cancel();
    if (idleMinutes <= 0) return;
    _idleWatch = GptLiveIdleWatch(
      idleMinutes: idleMinutes,
      lastTranscriptAt: DateTime.now(),
    );
    _idleTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      // Haru 一条事件都没收到时转写恒空，静音看门狗会误判整通没人说话。
      if (_haru != null && !_haru!.hasEvents) return;
      // MOSS 的 call_timer 读秒或工具执行期间保持活跃，不在静默拉伸中途误挂断。
      if (_pcm?.hasActiveToolWork ?? false) {
        _idleWatch?.recordActivity(DateTime.now());
        return;
      }
      switch (_idleWatch?.evaluate(DateTime.now())) {
        case GptLiveIdleAction.prompt:
          _sendIdlePrompt();
        case GptLiveIdleAction.hangup:
          unawaited(hangUp(reason: 'idle'));
        case GptLiveIdleAction.none:
        case null:
          break;
      }
    });
  }

  void _sendIdlePrompt() {
    // Haru 的 events 通道插不进文本，静音超时只走自动挂断，不发提示。
    if (_haru != null) return;
    if (_pcm != null) {
      _pcm!.speakCue('对方已经好几分钟没说话了。轻声问一句还在不在，如果没回应你就说先挂了。');
      return;
    }
    final dc = _dc;
    if (dc == null || dc.state != RTCDataChannelState.RTCDataChannelOpen) {
      return;
    }
    unawaited(dc
        .send(RTCDataChannelMessage(
          GptLiveProtocol.commentaryEvent(
            '对方已经好几分钟没说话了。轻声问一句还在不在，如果没回应你就说先挂了。',
          ),
        ))
        .catchError((Object e) => _log.warning('idle prompt send failed: $e')));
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
    // 没有 ICE 服务器时收集很快；最多等 3 秒，用已收集到的候选继续
    await done.future.timeout(const Duration(seconds: 3), onTimeout: () {});
  }

  Future<List<GptLiveHistoryMessage>> _loadHistory() async {
    try {
      final rows = await PersonaChatService.instance.getMessages(
        characterId,
        limit: GptLiveProtocol.maxHistoryMessages,
      );
      return [
        for (final m in rows.reversed)
          if (m.messageType == 'chat')
            GptLiveHistoryMessage(
              m.isFromCharacter ? 'assistant' : 'user',
              m.content,
            ),
      ];
    } catch (e) {
      _log.warning('load history failed: $e');
      return const [];
    }
  }

  Future<void> _persist() async {
    if (_persisted) return;
    _persisted = true;
    final turns = transcript.finished;
    if (turns.isEmpty) return;
    try {
      for (final t in turns) {
        final text = t.text.toString().trim();
        if (t.fromUser) {
          await PersonaChatService.instance.addUserMessage(
            characterId,
            text,
            timestamp: t.at,
          );
        } else {
          await PersonaChatService.instance.addCharacterMessage(
            characterId,
            text,
            timestamp: t.at,
            isRead: true,
          );
        }
      }
    } catch (e) {
      _log.warning('persist transcript failed: $e');
    }
  }

  Future<void> _release() async {
    final haru = _haru;
    _haru = null;
    if (haru != null) {
      try {
        await haru.hangUp();
      } catch (e) {
        _log.warning('haru release failed: $e');
      }
    }
    final pcm = _pcm;
    _stepDiagnostics ??= pcm?.stepDiagnostics;
    _pcm = null;
    if (pcm != null) {
      try {
        await pcm.hangUp();
      } catch (e) {
        _log.warning('pcm release failed: $e');
      }
    }
    _isClientDelegation = false;
    _inFlightDelegations.clear();
    _cancelledDelegations.clear();
    if (_pc != null) {
      try {
        await _audioRoute.invokeMethod('setCallActive', {'active': false});
      } catch (_) {}
    }
    try {
      for (final t in _mic?.getTracks() ?? const <MediaStreamTrack>[]) {
        await t.stop();
      }
      await _mic?.dispose();
    } catch (_) {}
    try {
      await _dc?.close();
    } catch (_) {}
    try {
      await _pc?.close();
    } catch (_) {}
    _mic = null;
    _dc = null;
    _pc = null;
  }

  void _fail(String message) {
    error = message;
    _endReason ??= 'failed:$message';
    final persistTask = ensurePersisted();
    unawaited(
      Future.wait([_release(), persistTask]).then((_) => _recordEnd()),
    );
    _setPhase(GptLiveCallPhase.failed);
  }

  void _setPhase(GptLiveCallPhase p) {
    phase = p;
    if (p == GptLiveCallPhase.ending ||
        p == GptLiveCallPhase.ended ||
        p == GptLiveCallPhase.failed) {
      _idleTimer?.cancel();
      _idleTimer = null;
    }
    notifyListeners();
  }

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _isClientDelegation = false;
    _inFlightDelegations.clear();
    _cancelledDelegations.clear();
    _idleTimer?.cancel();
    if (!_persisted && transcript.finished.isNotEmpty) {
      unawaited(ensurePersisted());
    }
    unawaited(_release());
    super.dispose();
  }

  /// 通话用的前端提示词：人设 + 通话说话规则。GPT-Live 把两段合成一条 instructions。
  @visibleForTesting
  static String buildInstructions({
    required String name,
    required String persona,
    required DateTime now,
    String extra = '',
    String callReason = '',
    bool canDelegate = false,
    bool canUsePersonalTools = false,
  }) {
    return LiveVoicePersona.gptLiveInstructions(LiveVoiceIdentity(
      name: name,
      persona: persona,
      now: now,
      extra: extra,
      callReason: callReason,
      canDelegate: canDelegate,
      canUsePersonalTools: canUsePersonalTools,
    ));
  }
}
