/// Shared data contracts and port interfaces for Watch-out M2.
///
/// Kept free of UI, MethodChannel, and database imports so the reminder engine,
/// Android platform bridge, delivery router, background voice session, and
/// settings dashboard can evolve and unit-test in parallel without circular
/// dependencies.
library;

import 'watchout_models.dart';

/// User's current physical place policy for loudspeaker routing when no
/// external headset is connected.
enum WatchoutPlaceMode {
  /// Home / alone: brief, gentle loudspeaker TTS is permitted when no headset
  /// is connected (unless system DND/silent or quiet/sleep mode is active).
  home,

  /// Out / office: loudspeaker output is strictly forbidden when no headset
  /// is connected; automatically degrades to vibration/text notification.
  outing,
}

/// Companion disturbance mode (synced with MCP `watchout_today.mode`).
enum WatchoutDisturbMode {
  normal,
  quiet,
  sleep,
}

/// Importance tier from `outline.json` / temporary items / lessons.
enum WatchoutTier {
  a,
  b,
  c,
}

/// Real-time audio peripheral & ringer state reported by Android AudioManager.
class WatchoutAudioOutputState {
  const WatchoutAudioOutputState({
    required this.wiredHeadsetConnected,
    required this.bluetoothHeadsetConnected,
    this.ringerSilentOrDnd = false,
  });

  final bool wiredHeadsetConnected;
  final bool bluetoothHeadsetConnected;
  final bool ringerSilentOrDnd;

  bool get hasHeadset => wiredHeadsetConnected || bluetoothHeadsetConnected;
}

/// Foreground package resume event returned for whitelisted packages only.
class WatchoutForegroundPackageHit {
  const WatchoutForegroundPackageHit({
    required this.packageName,
    required this.resumedAtMs,
  });

  final String packageName;
  final int resumedAtMs;
}

/// Native Android bridge port (registered on both main Activity and foreground
/// service isolate engines via `applicationContext`).
abstract interface class WatchoutPlatformPort {
  Future<WatchoutAudioOutputState> getAudioOutputState();

  /// Requests `AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` so background music lowers
  /// volume while TTS speaks. Returns true if focus was granted.
  Future<bool> acquireDuckFocus();

  /// Releases the transient ducking audio focus so music returns to full volume.
  Future<void> abandonDuckFocus();

  /// Checks whether Android `PACKAGE_USAGE_STATS` is granted.
  Future<bool> isUsageAccessGranted();

  /// Opens system Usage Access settings page (safe no-op if unavailable).
  Future<bool> openUsageAccessSettings();

  /// Queries `UsageStatsManager.queryEvents` in `[startMs, endMs]` and returns
  /// ONLY `ACTIVITY_RESUMED` hits matching [whitelistPackages]. Never reads UI text.
  Future<List<WatchoutForegroundPackageHit>> queryRecentForegroundPackages({
    required int startMs,
    required int endMs,
    required Set<String> whitelistPackages,
  });
}

/// Concrete delivery channel selected by [WatchoutDeliveryPort].
enum WatchoutDeliveryChannel {
  headsetDuckTts,
  homeSpeakerTts,
  silentNotification,
  incomingCall,
  suppressed,
}

/// Quick action tapped on a Watch-out notification.
enum WatchoutNotificationActionKind {
  done,
  snooze20m,
}

class WatchoutNotificationActionEvent {
  const WatchoutNotificationActionEvent({
    required this.itemId,
    required this.action,
    this.date,
  });

  final String itemId;
  final WatchoutNotificationActionKind action;
  final String? date;
}

/// Outbound reminder request emitted by the deterministic Watch-out engine.
class WatchoutNudgeRequest {
  const WatchoutNudgeRequest({
    required this.id,
    required this.title,
    required this.spokenText,
    required this.tier,
    this.itemId,
    this.escalateToCall = false,
    this.allowQuickActions = true,
    this.callBriefPurpose,
  });

  /// Unique delivery key (e.g. `2026-12-13:morning_ritual:1`).
  final String id;

  /// Short notification title / summary.
  final String title;

  /// Natural brief spoken/body line.
  final String spokenText;

  final WatchoutTier tier;

  /// Target MCP outline/temp item ID when quick actions (`done` / `snooze`) apply.
  final String? itemId;

  /// True only when Tier-A reaches call escalation and daily call caps allow it.
  final bool escalateToCall;

  /// Whether to attach "已完成" / "推迟20分钟" quick buttons on the notification.
  final bool allowQuickActions;

  /// Structured purpose passed to CallKit / `set_call_brief` on call escalation.
  final String? callBriefPurpose;
}

class WatchoutDeliveryReceipt {
  const WatchoutDeliveryReceipt({
    required this.requestId,
    required this.channel,
    required this.deliveredAt,
    this.detail,
  });

  final String requestId;
  final WatchoutDeliveryChannel channel;
  final DateTime deliveredAt;
  final String? detail;
}

/// Adaptive output port implemented by Worker 2.
abstract interface class WatchoutDeliveryPort {
  Future<WatchoutDeliveryReceipt> deliver({
    required WatchoutNudgeRequest request,
    required WatchoutPlaceMode placeMode,
    required WatchoutDisturbMode disturbMode,
    String? characterId,
    String? characterName,
    String? characterAvatar,
    String? voiceId,
  });
}

/// Summary row of an outline / temp item for the Settings dashboard.
class WatchoutOutlineRowSummary {
  const WatchoutOutlineRowSummary({
    required this.id,
    required this.title,
    required this.tier,
    required this.dueState,
    this.timeLabel,
  });

  final String id;
  final String title;
  final WatchoutTier tier;
  final String dueState;
  final String? timeLabel;
}

/// Recent reminder log entry shown on the Watch-out Settings & Log page.
class WatchoutLogEntry {
  const WatchoutLogEntry({
    required this.id,
    required this.atIso,
    required this.title,
    required this.tier,
    required this.channel,
  });

  final String id;
  final String atIso;
  final String title;
  final String tier;
  final String channel;

  Map<String, dynamic> toJson() => {
        'id': id,
        'atIso': atIso,
        'title': title,
        'tier': tier,
        'channel': channel,
      };

  factory WatchoutLogEntry.fromJson(Map<String, dynamic> json) {
    return WatchoutLogEntry(
      id: json['id']?.toString() ?? '',
      atIso: json['atIso']?.toString() ?? '',
      title: json['title']?.toString() ?? '',
      tier: json['tier']?.toString() ?? 'C',
      channel: json['channel']?.toString() ?? 'silentNotification',
    );
  }
}

/// Snapshot consumed by `WatchoutSettingsPage`.
class WatchoutDashboardSnapshot {
  const WatchoutDashboardSnapshot({
    required this.enabled,
    required this.placeMode,
    required this.disturbMode,
    required this.packageTriggerEnabled,
    required this.usageAccessGranted,
    required this.dailyCallCap,
    required this.callsUsedToday,
    this.disturbUntilIso,
    this.lastSyncedAtIso,
    this.outlineRows = const [],
    this.recentLogs = const [],
    this.activeWorkout,
    this.lessons = const [],
    this.ptSummary,
    this.activeOverrides = const [],
    this.weightSummary,
  });

  final bool enabled;
  final WatchoutPlaceMode placeMode;
  final WatchoutDisturbMode disturbMode;
  final String? disturbUntilIso;
  final bool packageTriggerEnabled;
  final bool usageAccessGranted;
  final int dailyCallCap;
  final int callsUsedToday;
  final String? lastSyncedAtIso;
  final List<WatchoutOutlineRowSummary> outlineRows;
  final List<WatchoutLogEntry> recentLogs;
  final WatchoutActiveWorkout? activeWorkout;
  final List<WatchoutLesson> lessons;
  final WatchoutPtSummary? ptSummary;
  final List<WatchoutOverrideSummary> activeOverrides;
  final WatchoutWeightSummary? weightSummary;
}

typedef WatchoutCompanionController = WatchoutSettingsController;

/// Controller interface injected into `WatchoutSettingsPage` so UI widget tests
/// can run without real foreground services or MCP network calls.
abstract interface class WatchoutSettingsController {
  Future<WatchoutDashboardSnapshot> loadSnapshot();
  Future<void> setEnabled(bool enabled);
  Future<void> setPlaceMode(WatchoutPlaceMode mode);
  Future<void> setDisturbMode(WatchoutDisturbMode mode, {int? durationMinutes});
  Future<void> setPackageTriggerEnabled(bool enabled);
  Future<void> setDailyCallCap(int cap);
  Future<void> openUsageAccessSettings();
  Future<void> syncNow();
  Future<void> markItemDone(String itemId);

  /// All situational lessons (including disabled ones) for management UI.
  List<WatchoutLesson> get lessons;

  Future<bool> addLesson({
    required String trigger,
    required String advice,
    String category = 'reminder',
    List<String> appNames = const [],
    String? time,
  });

  Future<bool> setLessonEnabled(String id, bool enabled);
  Future<bool> deleteLesson(String id);
}

/// Lightweight cross-module hook so `BackgroundVoiceSession` (headset middle
/// button) can notify Watch-out after a quick voice interaction without hard
/// coupling to engine internals.
class WatchoutRuntimeHooks {
  WatchoutRuntimeHooks._();

  static Future<void> Function({
    required String userUtterance,
    required String assistantReply,
  })? onVoiceInteractionCompleted;

  static Future<void> notifyVoiceInteraction({
    required String userUtterance,
    required String assistantReply,
  }) async {
    final hook = onVoiceInteractionCompleted;
    if (hook != null) {
      await hook(
        userUtterance: userUtterance,
        assistantReply: assistantReply,
      );
    }
  }
}
