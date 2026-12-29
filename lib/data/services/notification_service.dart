import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:timezone/data/latest_all.dart' as tz_data;
import 'package:timezone/timezone.dart' as tz;

import 'package:memex/data/services/active_persona_chat_service.dart';
import 'package:memex/data/services/file_system_service.dart';
import 'package:memex/data/services/watchout/watchout_companion_service.dart';
import 'package:memex/data/services/watchout/watchout_delivery_router.dart';
import 'package:memex/utils/logger.dart';
import 'package:memex/utils/user_storage.dart';

@pragma('vm:entry-point')
Future<void> watchoutNotificationTapBackground(
  NotificationResponse response,
) async {
  final event = WatchoutDeliveryRouter.tryParseNotificationResponse(
    actionId: response.actionId,
    payload: response.payload,
  );
  if (event == null) return;
  try {
    final prefs = await SharedPreferences.getInstance();
    final userId = prefs.getString('current_user_id');
    if (userId != null && userId.isNotEmpty) {
      final dataRoot = await UserStorage.resolveDataRoot(userId);
      await FileSystemService.init(dataRoot, startAssetServer: false);
      WatchoutCompanionService.instance.setActiveUserId(userId);
    }
    await WatchoutCompanionService.instance.handleNotificationAction(event);
  } catch (_) {}
}

bool _isWatchoutCardPayload(String? payload) {
  if (payload == null || !payload.trimLeft().startsWith('{')) return false;
  try {
    final decoded = jsonDecode(payload);
    return decoded is Map &&
        decoded['native'] != true &&
        decoded['kind']?.toString() == WatchoutDeliveryRouter.payloadKind;
  } catch (_) {
    return false;
  }
}

typedef NotificationTapCallback = void Function(String? payload);

/// Wraps [flutter_local_notifications] for agent-initiated push notifications.
class NotificationService {
  NotificationService._();
  static final NotificationService instance = NotificationService._();

  final _logger = getLogger('NotificationService');
  final _plugin = FlutterLocalNotificationsPlugin();

  // v2: high-importance channel to bypass Android background deferral.
  // Channels are immutable after creation, so we rev the ID to force recreate.
  static const String channelAgentCheckin = 'agent_checkin_v2';
  static const String channelCompanionCall = 'companion_call_v1';
  static const int agentCheckinNotificationId = 0;
  static const int companionCallNotificationId = 1;

  static bool _tzInitialized = false;

  /// Grace period before the native scheduled-reminder fallback fires. The
  /// exact-alarm Dart callback / foreground tick delivers near dueAt and cancels
  /// this on success; if both are frozen by the OEM the native receiver still
  /// fires after the grace window, so the reminder is never silently lost.
  static const Duration reminderFallbackGrace = Duration(seconds: 45);

  /// Stable int32 notification id for a reminder's native fallback. Kept in a
  /// distinct namespace from [CheckinService.alarmIdForReminder] (0x40000000…)
  /// and the fixed check-in/call ids (0/1) so they never collide.
  static int notificationIdForReminder(String reminderId) {
    var hash = 0x811c9dc5;
    for (final codeUnit in reminderId.codeUnits) {
      hash ^= codeUnit;
      hash = (hash * 0x01000193) & 0x7fffffff;
    }
    return 0x20000000 | (hash & 0x1fffffff);
  }

  bool _initialized = false;
  NotificationTapCallback? _onTap;

  // Payload captured when a notification tap arrives before setTapHandler()
  // has been wired (cold start: initialize() fires the callback immediately,
  // but the app-level handler isn't set yet).  Replay once the handler is set.
  String? _pendingPayload;

  /// True if a cold-start payload was buffered and replayed via [setTapHandler].
  /// Callers use this to skip [getLaunchPayload()] and avoid double-processing.
  bool _consumedPendingPayload = false;

  /// Register a handler called when the user taps a notification.
  /// [payload] is the characterId (or null for non-character notifications).
  void setTapHandler(NotificationTapCallback handler) {
    _onTap = handler;
    if (_pendingPayload != null) {
      _consumedPendingPayload = true;
      final payload = _pendingPayload;
      _pendingPayload = null;
      handler(payload);
    }
  }

  /// Whether [setTapHandler] already replayed a buffered cold-start payload.
  bool get consumedPendingPayload => _consumedPendingPayload;

  Future<void> initialize() async {
    if (_initialized) return;

    // Native scheduled-reminder fallback needs the IANA tz database loaded.
    // We schedule with tz.TZDateTime.from(dueAt, tz.local), which preserves the
    // absolute instant of dueAt regardless of the local zone name, so no
    // device-timezone lookup is required for a correct fire time.
    if (!_tzInitialized) {
      tz_data.initializeTimeZones();
      _tzInitialized = true;
    }

    const androidSettings = AndroidInitializationSettings(
      '@drawable/ic_stat_here_i_am',
    );
    const initSettings = InitializationSettings(android: androidSettings);

    await _plugin.initialize(
      initSettings,
      onDidReceiveBackgroundNotificationResponse:
          watchoutNotificationTapBackground,
      onDidReceiveNotificationResponse: (NotificationResponse response) {
        final watchoutAction =
            WatchoutDeliveryRouter.tryParseNotificationResponse(
              actionId: response.actionId,
              payload: response.payload,
            );
        if (watchoutAction != null) {
          unawaited(
            WatchoutCompanionService.instance.handleNotificationAction(
              watchoutAction,
            ),
          );
          return;
        }
        final payload = response.payload;
        if (payload == null ||
            payload.isEmpty ||
            _isWatchoutCardPayload(payload)) {
          return;
        }
        if (_onTap != null) {
          _onTap!(payload);
        } else {
          _pendingPayload = payload;
        }
      },
    );

    final androidPlugin = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();

    await androidPlugin?.createNotificationChannel(
      const AndroidNotificationChannel(
        channelAgentCheckin,
        'Agent Check-ins',
        description: 'AI agent proactive check-in notifications',
        importance: Importance.high,
        enableVibration: true,
        playSound: true,
      ),
    );

    await androidPlugin?.createNotificationChannel(
      const AndroidNotificationChannel(
        channelCompanionCall,
        'Companion Call',
        description: 'Incoming voice call from your companion',
        importance: Importance.max,
        enableVibration: true,
        playSound: true,
      ),
    );

    _initialized = true;
    _logger.info('NotificationService initialized');
  }

  /// Returns the payload that launched the app on cold start, or null if the
  /// app was not launched from a notification tap.  Call once after
  /// [initialize()] to recover cold-start notification taps that bypass
  /// [onDidReceiveNotificationResponse].
  Future<String?> getLaunchPayload() async {
    final details = await _plugin.getNotificationAppLaunchDetails();
    if (details == null || !details.didNotificationLaunchApp) return null;
    return details.notificationResponse?.payload;
  }

  /// Show a local notification from the agent.
  /// [payload] is forwarded to the tap handler (e.g. the characterId).
  Future<void> showAgentNotification({
    required String title,
    required String body,
    String? payload,
    int id = agentCheckinNotificationId,
  }) async {
    if (!_initialized) {
      _logger.warning('NotificationService not initialized');
      return;
    }

    if (payload != null &&
        payload.isNotEmpty &&
        await ActivePersonaChatService.instance.isActive(payload)) {
      _logger.info(
        'Agent notification suppressed: active persona chat ($payload)',
      );
      return;
    }

    await _plugin.show(
      id,
      title,
      body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          channelAgentCheckin,
          'Agent Check-ins',
          channelDescription: 'AI agent proactive notifications',
          importance: Importance.high,
          priority: Priority.high,
          enableVibration: true,
          playSound: true,
          fullScreenIntent: false, // popup, but not lock-screen takeover
          category: AndroidNotificationCategory.message,
          autoCancel: true,
          styleInformation: BigTextStyleInformation(body),
          icon: '@drawable/ic_stat_here_i_am',
        ),
      ),
      payload: payload,
    );
    _logger.info('Agent notification shown: $title');
  }

  /// Show an incoming-call style notification.
  /// [payload] should be `call:<characterId>` so the tap handler can route correctly.
  Future<void> showCallNotification({
    required String title,
    required String body,
    required String payload,
    int id = companionCallNotificationId,
  }) async {
    if (!_initialized) {
      _logger.warning('NotificationService not initialized');
      return;
    }

    await _plugin.show(
      id,
      title,
      body,
      const NotificationDetails(
        android: AndroidNotificationDetails(
          channelCompanionCall,
          'Companion Call',
          channelDescription: 'Incoming voice call from your companion',
          importance: Importance.max,
          priority: Priority.max,
          enableVibration: true,
          playSound: true,
          fullScreenIntent: true,
          category: AndroidNotificationCategory.call,
          autoCancel: true,
          icon: '@drawable/ic_stat_here_i_am',
        ),
      ),
      payload: payload,
    );
    _logger.info('Call notification shown: $title');
  }

  /// Schedule a native OS notification as a guaranteed delivery fallback for a
  /// reminder. Fires from the native ScheduledNotificationReceiver even when the
  /// OEM freezes the Dart alarm isolate or kills the companion foreground
  /// service. Scheduled at [dueAt] + [reminderFallbackGrace]; the primary path
  /// cancels it via [cancelScheduledNotification] when it delivers in time.
  ///
  /// Returns true when the OS accepted the schedule. Android-only; a false
  /// return means the exact-alarm Dart callback remains the sole delivery path.
  Future<bool> scheduleReminderNotification({
    required String reminderId,
    required DateTime dueAt,
    required String title,
    required String body,
    required bool isCall,
    String? payload,
  }) async {
    if (!Platform.isAndroid) return false;
    if (!_initialized) {
      await initialize();
    }
    final fireAt = dueAt.add(reminderFallbackGrace);
    if (!fireAt.isAfter(DateTime.now())) return false;
    final id = notificationIdForReminder(reminderId);
    final details = isCall
        ? const NotificationDetails(
            android: AndroidNotificationDetails(
              channelCompanionCall,
              'Companion Call',
              channelDescription: 'Incoming voice call from your companion',
              importance: Importance.max,
              priority: Priority.max,
              enableVibration: true,
              playSound: true,
              fullScreenIntent: true,
              category: AndroidNotificationCategory.call,
              autoCancel: true,
              icon: '@drawable/ic_stat_here_i_am',
            ),
          )
        : NotificationDetails(
            android: AndroidNotificationDetails(
              channelAgentCheckin,
              'Agent Check-ins',
              channelDescription: 'AI agent proactive notifications',
              importance: Importance.high,
              priority: Priority.high,
              enableVibration: true,
              playSound: true,
              fullScreenIntent: false,
              category: AndroidNotificationCategory.message,
              autoCancel: true,
              styleInformation: BigTextStyleInformation(body),
              icon: '@drawable/ic_stat_here_i_am',
            ),
          );
    try {
      await _plugin.zonedSchedule(
        id,
        title,
        body,
        tz.TZDateTime.from(fireAt, tz.local),
        details,
        androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
        uiLocalNotificationDateInterpretation:
            UILocalNotificationDateInterpretation.absoluteTime,
        payload: payload,
      );
      _logger.info(
        'Reminder fallback notification scheduled (id=$id, fireAt=$fireAt, '
        'call=$isCall)',
      );
      return true;
    } catch (e) {
      _logger.warning(
        'Failed to schedule reminder fallback notification (id=$id): $e',
      );
      return false;
    }
  }

  /// Android-owned Watch-out delivery. Registered with AlarmManager so it does
  /// not depend on the Flutter process or the foreground heartbeat staying alive.
  Future<bool> scheduleWatchoutNotification({
    required String planKey,
    required DateTime fireAt,
    required String title,
    required String body,
    required String payload,
    bool isCall = false,
    bool allowQuickActions = true,
  }) async {
    if (!Platform.isAndroid) return false;
    if (!fireAt.isAfter(DateTime.now())) return false;
    if (!_initialized) {
      await initialize();
    }
    _logger.info(
      'Watchout schedule start: $planKey @ ${fireAt.toIso8601String()}',
    );
    try {
      await _plugin.zonedSchedule(
        notificationIdForReminder(planKey),
        title,
        body,
        tz.TZDateTime.from(fireAt, tz.local),
        NotificationDetails(
          android: AndroidNotificationDetails(
            isCall ? channelCompanionCall : channelAgentCheckin,
            isCall ? 'Companion Call' : 'Agent Check-ins',
            channelDescription: isCall
                ? 'Critical Watch-out incoming calls'
                : 'Critical Watch-out reminders with completion actions',
            importance: Importance.max,
            priority: Priority.max,
            playSound: true,
            enableVibration: true,
            fullScreenIntent: isCall,
            category: isCall
                ? AndroidNotificationCategory.call
                : AndroidNotificationCategory.alarm,
            timeoutAfter: isCall ? 60 * 1000 : null,
            actions: allowQuickActions
                ? const [
                    AndroidNotificationAction(
                      WatchoutDeliveryRouter.actionDoneId,
                      '已完成',
                      showsUserInterface: false,
                      cancelNotification: true,
                    ),
                    AndroidNotificationAction(
                      WatchoutDeliveryRouter.actionSnooze20mId,
                      '推迟20分钟',
                      showsUserInterface: false,
                      cancelNotification: true,
                    ),
                  ]
                : const [],
          ),
        ),
        androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
        uiLocalNotificationDateInterpretation:
            UILocalNotificationDateInterpretation.absoluteTime,
        payload: payload,
      );
      _logger.info('Watchout scheduled: $planKey @ ${fireAt.toIso8601String()}');
      return true;
    } catch (e) {
      _logger.warning('Failed to schedule Watch-out notification $planKey: $e');
      return false;
    }
  }

  Future<bool?> canScheduleExactNotifications() async {
    final androidPlugin = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    return androidPlugin?.canScheduleExactNotifications();
  }

  Future<void> cancelScheduledNotification(int id) async {
    if (!_initialized) {
      await initialize();
    }
    await _plugin.cancel(id);
    _logger.info('Scheduled notification cancelled (id=$id)');
  }

  Future<void> cancelAgentNotification() async {
    // Agent notifications are Android-only; on desktop the generic
    // flutter_local_notifications platform interface is never registered
    // (the Windows implementation is Dart/FFI-registered), so `cancel`
    // would dereference an unset late instance.
    if (!Platform.isAndroid) return;
    if (!_initialized) {
      await initialize();
    }
    await _plugin.cancel(agentCheckinNotificationId);
    _logger.info('Agent notification cancelled');
  }

  /// Ask for Android 13+ notification permission from a foreground screen.
  Future<bool?> requestNotificationsPermissionIfNeeded() async {
    if (!Platform.isAndroid) return null;
    if (!_initialized) {
      await initialize();
    }

    final androidPlugin = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    final enabled = await androidPlugin?.areNotificationsEnabled();
    if (enabled != false) return enabled;

    final granted = await androidPlugin?.requestNotificationsPermission();
    _logger.info('Notification permission granted: $granted');
    return granted;
  }
}
