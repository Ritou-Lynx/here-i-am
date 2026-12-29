import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:audio_session/audio_session.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:just_audio/just_audio.dart';
import 'package:memex/agent/built_in_tools/initiate_call_tool.dart';
import 'package:memex/data/services/callkit_service.dart';
import 'package:memex/data/services/notification_service.dart';
import 'package:memex/data/services/tts_service.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/data/services/watchout/watchout_platform_bridge.dart';
import 'package:memex/utils/logger.dart';
import 'package:memex/utils/user_storage.dart';

typedef WatchoutSpeakTtsCallback = Future<void> Function(
  String text, {
  String? voiceId,
});

typedef WatchoutShowNotificationCallback = Future<void> Function({
  required String requestId,
  required String title,
  required String body,
  required bool silent,
  String? itemId,
  String? payload,
  List<AndroidNotificationAction> actions,
});

typedef WatchoutIncomingCallCallback = Future<bool> Function({
  required WatchoutNudgeRequest request,
  String? characterId,
  String? characterName,
  String? characterAvatar,
});

/// Adaptive delivery router for Watch-out M2 reminders.
///
/// Decides between:
/// - [WatchoutDeliveryChannel.suppressed] when disturb mode is not normal,
/// - [WatchoutDeliveryChannel.incomingCall] for escalated Tier-A nudges,
/// - [WatchoutDeliveryChannel.headsetDuckTts] when wired/Bluetooth audio is active,
/// - [WatchoutDeliveryChannel.homeSpeakerTts] when at home with ringer active,
/// - [WatchoutDeliveryChannel.silentNotification] when outing or silent/DND
///   (strictly suppressing loudspeaker TTS).
class WatchoutDeliveryRouter implements WatchoutDeliveryPort {
  WatchoutDeliveryRouter({
    WatchoutPlatformPort platform = const MethodChannelWatchoutPlatform(),
    WatchoutSpeakTtsCallback? speakTts,
    WatchoutShowNotificationCallback? showNotification,
    WatchoutIncomingCallCallback? triggerIncomingCall,
    DateTime Function()? now,
  })  : _platform = platform,
        _speakTts = speakTts,
        _showNotification = showNotification,
        _triggerIncomingCall = triggerIncomingCall,
        _now = now ?? DateTime.now;

  static const String actionDoneId = 'watchout_done';
  static const String actionSnooze20mId = 'watchout_snooze_20m';
  static const String payloadKind = 'watchout';

  static const String channelWatchoutSilent = 'watchout_silent_v1';
  static const String channelWatchoutVibrate = 'watchout_vibrate_v1';

  static final _log = getLogger('WatchoutDeliveryRouter');

  final WatchoutPlatformPort _platform;
  final WatchoutSpeakTtsCallback? _speakTts;
  final WatchoutShowNotificationCallback? _showNotification;
  final WatchoutIncomingCallCallback? _triggerIncomingCall;
  final DateTime Function() _now;

  bool _channelsCreated = false;

  /// Encodes notification payload when [itemId] is present so quick actions
  /// ("已完成" / "推迟20分钟") can be routed back to the Watch-out item.
  static String? encodeNotificationPayload({String? itemId}) {
    final trimmed = itemId?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return jsonEncode(<String, dynamic>{
      'kind': payloadKind,
      'itemId': trimmed,
    });
  }

  /// Builds Watch-out notification quick action buttons when allowed and an
  /// [itemId] is attached.
  static List<AndroidNotificationAction> buildQuickActions({
    required bool allowQuickActions,
    required String? itemId,
  }) {
    final trimmed = itemId?.trim();
    if (!allowQuickActions || trimmed == null || trimmed.isEmpty) {
      return const [];
    }
    return const [
      AndroidNotificationAction(
        actionDoneId,
        '已完成',
        showsUserInterface: false,
      ),
      AndroidNotificationAction(
        actionSnooze20mId,
        '推迟20分钟',
        showsUserInterface: false,
      ),
    ];
  }

  /// Parses a `flutter_local_notifications` response into a
  /// [WatchoutNotificationActionEvent], or returns null if it does not belong
  /// to Watch-out quick actions.
  static WatchoutNotificationActionEvent? tryParseNotificationResponse({
    String? actionId,
    String? payload,
  }) {
    final WatchoutNotificationActionKind? kind;
    switch (actionId) {
      case actionDoneId:
        kind = WatchoutNotificationActionKind.done;
      case actionSnooze20mId:
        kind = WatchoutNotificationActionKind.snooze20m;
      default:
        return null;
    }

    if (payload == null || payload.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(payload);
      if (decoded is! Map) return null;
      if (decoded['kind']?.toString() != payloadKind) return null;
      final itemId = decoded['itemId']?.toString().trim();
      if (itemId == null || itemId.isEmpty) return null;
      return WatchoutNotificationActionEvent(
        itemId: itemId,
        action: kind,
        date: decoded['date']?.toString(),
      );
    } catch (_) {
      return null;
    }
  }

  @override
  Future<WatchoutDeliveryReceipt> deliver({
    required WatchoutNudgeRequest request,
    required WatchoutPlaceMode placeMode,
    required WatchoutDisturbMode disturbMode,
    String? characterId,
    String? characterName,
    String? characterAvatar,
    String? voiceId,
  }) async {
    if (disturbMode != WatchoutDisturbMode.normal) {
      return WatchoutDeliveryReceipt(
        requestId: request.id,
        channel: WatchoutDeliveryChannel.suppressed,
        deliveredAt: _now(),
        detail: 'disturb_${disturbMode.name}',
      );
    }

    if (request.escalateToCall) {
      final callResult = await _deliverIncomingCall(
        request: request,
        characterId: characterId,
        characterName: characterName,
        characterAvatar: characterAvatar,
      );
      if (callResult) {
        return WatchoutDeliveryReceipt(
          requestId: request.id,
          channel: WatchoutDeliveryChannel.incomingCall,
          deliveredAt: _now(),
          detail: 'callkit',
        );
      }
      await _deliverNotification(request: request, silent: false);
      return WatchoutDeliveryReceipt(
        requestId: request.id,
        channel: WatchoutDeliveryChannel.silentNotification,
        deliveredAt: _now(),
        detail: 'call_fallback_notification',
      );
    }

    final audio = await _platform.getAudioOutputState();
    final lineToSpeak = request.spokenText.trim().isNotEmpty
        ? request.spokenText.trim()
        : request.title.trim();

    if (audio.hasHeadset) {
      await _deliverNotification(request: request, silent: true);
      final ttsErr = await _speakWithDuckFocus(lineToSpeak, voiceId: voiceId);
      final headsetType = audio.bluetoothHeadsetConnected &&
              audio.wiredHeadsetConnected
          ? 'headset_wired_and_bluetooth'
          : audio.bluetoothHeadsetConnected
              ? 'headset_bluetooth'
              : 'headset_wired';
      return WatchoutDeliveryReceipt(
        requestId: request.id,
        channel: WatchoutDeliveryChannel.headsetDuckTts,
        deliveredAt: _now(),
        detail: ttsErr ?? headsetType,
      );
    }

    if (placeMode == WatchoutPlaceMode.home && !audio.ringerSilentOrDnd) {
      await _deliverNotification(request: request, silent: true);
      final ttsErr = await _speakWithDuckFocus(lineToSpeak, voiceId: voiceId);
      return WatchoutDeliveryReceipt(
        requestId: request.id,
        channel: WatchoutDeliveryChannel.homeSpeakerTts,
        deliveredAt: _now(),
        detail: ttsErr ?? 'home_speaker',
      );
    }

    // Outing/office or silent/DND with no headset: strictly no TTS output.
    await _deliverNotification(request: request, silent: false);
    final reason =
        audio.ringerSilentOrDnd ? 'ringer_silent_or_dnd' : 'place_outing';
    return WatchoutDeliveryReceipt(
      requestId: request.id,
      channel: WatchoutDeliveryChannel.silentNotification,
      deliveredAt: _now(),
      detail: reason,
    );
  }

  Future<bool> _deliverIncomingCall({
    required WatchoutNudgeRequest request,
    required String? characterId,
    required String? characterName,
    required String? characterAvatar,
  }) async {
    final custom = _triggerIncomingCall;
    if (custom != null) {
      try {
        return await custom(
          request: request,
          characterId: characterId,
          characterName: characterName,
          characterAvatar: characterAvatar,
        );
      } catch (e, st) {
        _log.warning('Custom incoming call handler failed: $e', e, st);
        return false;
      }
    }

    final cid = characterId?.trim() ?? '';
    final cname = characterName?.trim() ?? '';
    if (cid.isEmpty || cname.isEmpty) {
      _log.info('Call escalation skipped: missing character info');
      return false;
    }

    final purpose = request.callBriefPurpose?.trim();
    final opening = (purpose != null && purpose.isNotEmpty)
        ? purpose
        : (request.spokenText.trim().isNotEmpty
            ? request.spokenText.trim()
            : request.title);

    try {
      final queued = await queuePendingCall(
        characterId: cid,
        openingMessage: opening,
      );
      if (!queued) return false;
      return await CallkitService.instance.showPendingIncomingCall(
        characterId: cid,
        nameCaller: cname,
        avatarUrl: characterAvatar,
      );
    } catch (e, st) {
      _log.warning('Default incoming call escalation failed: $e', e, st);
      return false;
    }
  }

  Future<String?> _speakWithDuckFocus(
    String text, {
    required String? voiceId,
  }) async {
    if (text.isEmpty) return null;
    try {
      await _platform.acquireDuckFocus();
      final speaker = _speakTts ?? _defaultSpeakTts;
      await speaker(text, voiceId: voiceId);
      return null;
    } catch (e, st) {
      _log.warning('Watch-out TTS playback failed: $e', e, st);
      return 'tts_error: $e';
    } finally {
      try {
        await _platform.abandonDuckFocus();
      } catch (e) {
        _log.warning('abandonDuckFocus failed: $e');
      }
    }
  }

  Future<void> _deliverNotification({
    required WatchoutNudgeRequest request,
    required bool silent,
  }) async {
    final payload = encodeNotificationPayload(itemId: request.itemId);
    final actions = buildQuickActions(
      allowQuickActions: request.allowQuickActions,
      itemId: request.itemId,
    );
    final body = request.spokenText.trim().isNotEmpty
        ? request.spokenText.trim()
        : request.title;

    try {
      final show = _showNotification ?? _defaultShowNotification;
      await show(
        requestId: request.id,
        title: request.title,
        body: body,
        silent: silent,
        itemId: request.itemId,
        payload: payload,
        actions: actions,
      );
    } catch (e, st) {
      _log.warning('Watch-out notification failed: $e', e, st);
    }
  }

  Future<void> _defaultSpeakTts(String text, {String? voiceId}) async {
    var resolvedVoiceId = voiceId?.trim();
    if (resolvedVoiceId == null || resolvedVoiceId.isEmpty) {
      resolvedVoiceId = (await UserStorage.getActiveTtsVoiceId())?.trim();
    }
    if (resolvedVoiceId == null || resolvedVoiceId.isEmpty) {
      _log.info('Watch-out TTS skipped: no active voiceId configured');
      return;
    }

    final filePath = await TtsService.textToSpeech(
      text: text,
      voiceId: resolvedVoiceId,
    );
    final file = File(filePath);
    if (!await file.exists() || await file.length() == 0) {
      _log.warning('Watch-out TTS audio missing or empty: $filePath');
      return;
    }

    // Disable just_audio's automatic audio-session activation so native
    // AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK managed by WatchoutPlatformPort stays
    // in control across the entire clip.
    final player = AudioPlayer(
      handleAudioSessionActivation: false,
      androidApplyAudioAttributes: false,
    );
    try {
      if (!kIsWeb && Platform.isAndroid) {
        try {
          await player.setAndroidAudioAttributes(
            const AndroidAudioAttributes(
              contentType: AndroidAudioContentType.speech,
              usage: AndroidAudioUsage.assistanceNavigationGuidance,
            ),
          );
        } catch (e) {
          _log.fine('setAndroidAudioAttributes ignored: $e');
        }
      }
      await player.setFilePath(filePath);
      await player.play();
      await player.playerStateStream
          .firstWhere((s) => s.processingState == ProcessingState.completed)
          .timeout(const Duration(seconds: 30));
    } finally {
      await player.dispose();
    }
  }

  Future<void> _defaultShowNotification({
    required String requestId,
    required String title,
    required String body,
    required bool silent,
    String? itemId,
    String? payload,
    List<AndroidNotificationAction> actions = const [],
  }) async {
    if (kIsWeb || !Platform.isAndroid) return;

    await NotificationService.instance.initialize();
    final plugin = FlutterLocalNotificationsPlugin();
    final androidPlugin = plugin.resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin>();

    if (!_channelsCreated && androidPlugin != null) {
      await androidPlugin.createNotificationChannel(
        const AndroidNotificationChannel(
          channelWatchoutSilent,
          'Watch-out 轻提醒',
          description: 'Watch-out 语音播报伴随卡片',
          importance: Importance.low,
          enableVibration: false,
          playSound: false,
        ),
      );
      await androidPlugin.createNotificationChannel(
        const AndroidNotificationChannel(
          channelWatchoutVibrate,
          'Watch-out 提醒',
          description: 'Watch-out 震动与文字提醒',
          importance: Importance.high,
          enableVibration: true,
          playSound: false,
        ),
      );
      _channelsCreated = true;
    }

    final notificationId = 0x574F0000 + (requestId.hashCode & 0x7FFF);
    final channelId = silent ? channelWatchoutSilent : channelWatchoutVibrate;
    final channelName = silent ? 'Watch-out 轻提醒' : 'Watch-out 提醒';

    await plugin.show(
      notificationId,
      title,
      body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          channelId,
          channelName,
          channelDescription: 'Watch-out proactive reminders',
          importance: silent ? Importance.low : Importance.high,
          priority: silent ? Priority.low : Priority.high,
          silent: silent,
          playSound: false,
          enableVibration: !silent,
          autoCancel: true,
          category: AndroidNotificationCategory.reminder,
          styleInformation: BigTextStyleInformation(body),
          icon: '@drawable/ic_stat_here_i_am',
          actions: actions.isEmpty ? null : actions,
        ),
      ),
      payload: payload,
    );
  }
}
