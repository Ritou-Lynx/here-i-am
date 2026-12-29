import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:logging/logging.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:memex/agent/mcp/mcp_protocol.dart';
import 'package:memex/agent/built_in_tools/initiate_call_tool.dart';
import 'package:memex/data/services/character_service.dart';
import 'package:memex/data/services/file_system_service.dart';
import 'package:memex/data/services/i_mcp_service.dart';
import 'package:memex/utils/logger.dart';
import 'package:memex/utils/user_storage.dart';

import 'watchout_contracts.dart';
import 'watchout_delivery_router.dart';
import 'watchout_engine.dart';
import 'watchout_models.dart';
import 'watchout_native_scheduler.dart';
import 'watchout_platform_bridge.dart';
import 'watchout_store.dart';

/// Resolved companion metadata passed to [WatchoutDeliveryPort.deliver].
class WatchoutCompanionIdentity {
  const WatchoutCompanionIdentity({
    this.characterId,
    this.characterName,
    this.characterAvatar,
    this.voiceId,
  });

  final String? characterId;
  final String? characterName;
  final String? characterAvatar;
  final String? voiceId;
}

/// Coordinates Watch-out M2 MCP sync, cross-isolate persisted state,
/// deterministic engine evaluation, adaptive delivery, and UI settings control.
class WatchoutCompanionService
    with ChangeNotifier
    implements WatchoutSettingsController {
  WatchoutCompanionService._()
    : _mcpService = null,
      _platformPort = const MethodChannelWatchoutPlatform(),
      _deliveryPort = WatchoutDeliveryRouter(),
      _store = WatchoutStore(),
      _engine = const WatchoutEngine(),
      _nativeScheduler = const WatchoutNativeScheduler(),
      _now = DateTime.now,
      _syncInterval = defaultSyncInterval,
      _resolveUserIdOverride = null,
      _resolveIdentityOverride = null {
    registerRuntimeHooks();
  }

  /// Injectable constructor for unit & integration tests.
  WatchoutCompanionService({
    IMcpQueryService? mcpService,
    WatchoutPlatformPort? platformPort,
    WatchoutDeliveryPort? deliveryPort,
    WatchoutStore? store,
    WatchoutEngine engine = const WatchoutEngine(),
    WatchoutNativeNotificationPort? nativeNotificationPort,
    DateTime Function()? now,
    Duration syncInterval = defaultSyncInterval,
    String? activeUserId,
    Future<String?> Function()? resolveUserId,
    Future<WatchoutCompanionIdentity?> Function(String userId)? resolveIdentity,
    bool registerHooks = true,
  }) : _mcpService = mcpService,
       _platformPort = platformPort ?? const _NoopWatchoutPlatformPort(),
       _deliveryPort = deliveryPort ?? const _NoopWatchoutDeliveryPort(),
       _store = store ?? WatchoutStore(),
       _engine = engine,
       _nativeScheduler = WatchoutNativeScheduler(
         port: nativeNotificationPort ?? const _NoopWatchoutNativePort(),
       ),
       _now = now ?? DateTime.now,
       _syncInterval = syncInterval,
       _activeUserId = activeUserId,
       _resolveUserIdOverride = resolveUserId,
       _resolveIdentityOverride = resolveIdentity {
    if (registerHooks) {
      registerRuntimeHooks();
    }
  }

  static final WatchoutCompanionService instance = WatchoutCompanionService._();

  static const Duration defaultSyncInterval = Duration(minutes: 3);
  static const Duration _defaultPackageLookback = Duration(minutes: 2);
  static const Duration _maxPackageLookback = Duration(minutes: 5);
  static final Logger _logger = getLogger('WatchoutCompanionService');

  IMcpQueryService? _mcpService;
  WatchoutPlatformPort _platformPort;
  WatchoutDeliveryPort _deliveryPort;
  WatchoutStore _store;
  final WatchoutEngine _engine;
  WatchoutNativeScheduler _nativeScheduler;
  final DateTime Function() _now;
  final Duration _syncInterval;
  final Future<String?> Function()? _resolveUserIdOverride;
  final Future<WatchoutCompanionIdentity?> Function(String userId)?
  _resolveIdentityOverride;

  String? _activeUserId;
  bool _ticking = false;
  bool _forceSyncRequested = false;
  int? _lastPackageQueryMs;
  WatchoutTodaySnapshot? _latestSnapshot;
  List<WatchoutLesson> _lessons = const [];
  bool _lessonsLoaded = false;
  bool _nativeScheduleRefreshing = false;

  IMcpQueryService get _effectiveMcp => _mcpService ?? IMcpService.instance;

  @override
  List<WatchoutLesson> get lessons => _lessonsLoaded
      ? List.unmodifiable(_lessons)
      : (_latestSnapshot?.activeLessons ?? const []);

  /// Binds concrete platform/delivery ports (e.g. Worker 2 Android adapters) at
  /// app or foreground-service startup.
  void configurePorts({
    WatchoutPlatformPort? platform,
    WatchoutDeliveryPort? delivery,
    IMcpQueryService? mcpService,
    WatchoutStore? store,
    WatchoutNativeNotificationPort? nativeNotificationPort,
  }) {
    if (platform != null) _platformPort = platform;
    if (delivery != null) _deliveryPort = delivery;
    if (mcpService != null) _mcpService = mcpService;
    if (store != null) _store = store;
    if (nativeNotificationPort != null) {
      _nativeScheduler = WatchoutNativeScheduler(port: nativeNotificationPort);
    }
    registerRuntimeHooks();
  }

  void setActiveUserId(String? userId) {
    _activeUserId = userId;
  }

  /// Registers [WatchoutRuntimeHooks.onVoiceInteractionCompleted] so headset
  /// middle-button voice turns reset the sedentary anchor and schedule an
  /// immediate MCP snapshot refresh on the next tick.
  void registerRuntimeHooks() {
    WatchoutRuntimeHooks.onVoiceInteractionCompleted =
        ({required String userUtterance, required String assistantReply}) =>
            onVoiceInteractionCompleted(
              userUtterance: userUtterance,
              assistantReply: assistantReply,
            );
  }

  /// Resets the sedentary timer anchor and flags the next [tick] for immediate
  /// MCP sync after a completed background voice interaction.
  Future<void> onVoiceInteractionCompleted({
    required String userUtterance,
    required String assistantReply,
    String? userId,
  }) async {
    _forceSyncRequested = true;
    final resolvedUserId = userId ?? await _resolveUserId();
    if (resolvedUserId == null || resolvedUserId.isEmpty) return;
    final nowMs = _now().millisecondsSinceEpoch;
    await _store.update(
      resolvedUserId,
      (current) =>
          current.copyWith(sedentaryAnchorMs: nowMs, forceSyncNextTick: true),
    );
  }

  /// Periodic companion heartbeat invoked by the foreground service or tests.
  ///
  /// Protected by a re-entrancy lock. Falls back to cached local snapshots when
  /// MCP is offline without throwing.
  Future<void> tick(String userId) async {
    if (_ticking) {
      _logger.fine('Watch-out tick skipped (already running)');
      return;
    }
    _ticking = true;
    _activeUserId = userId;
    try {
      final now = _now();
      final diaryDate = watchoutDiaryDateOf(now);
      final initialState = await _store.read(userId);
      if (!initialState.enabled) return;

      WatchoutTodaySnapshot? syncedSnapshot;
      String? syncedAtIso;
      var syncAttemptedAndSucceeded = false;

      if (_shouldSync(initialState, now, diaryDate)) {
        final fetched = await _fetchTodaySnapshotFromMcp();
        if (fetched != null) {
          syncedSnapshot = fetched;
          syncedAtIso = now.toIso8601String();
          syncAttemptedAndSucceeded = true;
        }
      }

      if (syncedSnapshot != null) {
        await _syncNativeScheduleIfNeeded(userId, syncedSnapshot, now);
      }

      final candidateSnapshot = syncedSnapshot ?? initialState.lastSnapshot;
      Set<String>? fetchedMeals;
      if (candidateSnapshot != null &&
          (candidateSnapshot.date.isEmpty ||
              candidateSnapshot.date == diaryDate) &&
          _hasDueFoodAbsenceCheck(
            candidateSnapshot,
            initialState.itemDeliveries,
            now,
          )) {
        fetchedMeals = await _fetchRecordedMealsFromMcp(diaryDate);
      }

      if (fetchedMeals != null) {
        await _cancelNativeRecordedMeals(userId, diaryDate, fetchedMeals);
      }

      var packageHits = const <WatchoutForegroundPackageHit>[];
      if (initialState.packageTriggerEnabled && candidateSnapshot != null) {
        packageHits = await _queryRecentPackageHits(
          candidateSnapshot,
          diaryDate: diaryDate,
          now: now,
        );
      }

      late WatchoutEngineResult evalResult;
      late WatchoutLocalState committedState;

      committedState = await _store.update(userId, (latest) {
        if (!latest.enabled) {
          evalResult = WatchoutEngineResult(
            nextState: latest,
            requests: const [],
            effectiveDisturbMode: _engine.resolveEffectiveDisturbMode(
              latest,
              syncedSnapshot ?? latest.lastSnapshot,
              now,
            ),
            diaryDate: diaryDate,
          );
          return latest;
        }

        final effectiveSnapshot = syncedSnapshot ?? latest.lastSnapshot;
        final rolledLatest =
            (latest.diaryDate != null && latest.diaryDate != diaryDate)
            ? latest.resetForNewDiaryDay(diaryDate)
            : latest;
        final effectiveMeals = fetchedMeals ?? rolledLatest.recordedMealsToday;
        final mergedLatest = syncedSnapshot != null
            ? rolledLatest.copyWith(
                lastSnapshot: syncedSnapshot,
                lastSyncedAtIso: syncedAtIso,
                forceSyncNextTick: false,
                recordedMealsToday: effectiveMeals,
              )
            : rolledLatest.copyWith(recordedMealsToday: effectiveMeals);

        evalResult = _engine.evaluate(
          state: mergedLatest,
          snapshot: effectiveSnapshot,
          now: now,
          recentPackageHits: packageHits,
          recordedMeals: effectiveMeals,
        );

        return evalResult.nextState.copyWith(
          lastSnapshot: effectiveSnapshot,
          lastSyncedAtIso: syncedAtIso ?? mergedLatest.lastSyncedAtIso,
          forceSyncNextTick: syncAttemptedAndSucceeded
              ? false
              : mergedLatest.forceSyncNextTick,
          recordedMealsToday: effectiveMeals,
        );
      });

      if (syncAttemptedAndSucceeded) {
        _forceSyncRequested = false;
      }
      _latestSnapshot = committedState.lastSnapshot ?? _latestSnapshot;

      if (evalResult.requests.isEmpty) return;

      final identity = await _resolveCompanionIdentity(userId);
      for (final request in evalResult.requests) {
        if (request.escalateToCall) {
          await _trySetCallBrief(request);
        }

        WatchoutDeliveryReceipt? receipt;
        try {
          receipt = await _deliveryPort.deliver(
            request: request,
            placeMode: committedState.placeMode,
            disturbMode: evalResult.effectiveDisturbMode,
            characterId: identity?.characterId,
            characterName: identity?.characterName,
            characterAvatar: identity?.characterAvatar,
            voiceId: identity?.voiceId,
          );
        } catch (e) {
          _logger.warning('Watch-out delivery failed for ${request.id}: $e');
          continue;
        }

        final logEntry = WatchoutLogEntry(
          id: request.id,
          atIso: receipt.deliveredAt.toIso8601String(),
          title: request.title,
          tier: watchoutTierToString(request.tier),
          channel: receipt.channel.name,
        );
        await _store.update(userId, (latest) => latest.appendLog(logEntry));
      }
    } finally {
      _ticking = false;
    }
  }

  /// Handles notification quick actions ("已完成" / "推迟20分钟"), syncing to
  /// MCP and updating local persisted state immediately.
  Future<void> handleNotificationAction(
    WatchoutNotificationActionEvent event, {
    String? userId,
  }) async {
    final resolvedUserId = userId ?? await _resolveUserId();
    if (resolvedUserId == null || resolvedUserId.isEmpty) return;

    switch (event.action) {
      case WatchoutNotificationActionKind.done:
        await _markItemDoneForUser(
          resolvedUserId,
          event.itemId,
          nativeDate: event.date,
        );
      case WatchoutNotificationActionKind.snooze20m:
        await _snoozeItemForUser(
          resolvedUserId,
          event.itemId,
          minutes: 20,
          nativeDate: event.date,
        );
    }
  }

  /// Resolves a cold-start native call payload into the ordinary pending-call
  /// path. The opening is spoken by the existing self-hosted voice session;
  /// the structured MCP brief tells Lin'ai which Watch-out item to close.
  Future<String?> prepareNativeCall(String payload) async {
    final call = parseWatchoutNativeCallPayload(payload);
    if (call == null) return null;
    final opening = call.opening.trim().isNotEmpty
        ? call.opening.trim()
        : '宝，是我。该处理「${call.title}」了，你现在准备怎么做？';
    final queued = await queuePendingCall(
      characterId: call.characterId,
      openingMessage: opening,
    );
    if (!queued) return null;
    unawaited(
      _trySetCallBrief(
        WatchoutNudgeRequest(
          id: 'watchout-native:${call.date}:${call.itemId}:3',
          title: call.title,
          spokenText: opening,
          tier: WatchoutTier.a,
          itemId: call.itemId,
          escalateToCall: true,
          callBriefPurpose:
              '关键 Watch-out 事项「${call.title}」已到第三次追盯。'
              '主动确认用户是否已经开始或完成；用户说完成时调用 watchout_item done，'
              '用户要求推迟时调用 watchout_item snooze，不要只口头安慰。',
        ),
      ),
    );
    return call.characterId;
  }

  @override
  Future<WatchoutDashboardSnapshot> loadSnapshot() async {
    final userId = await _resolveUserId();
    final now = _now();
    final diaryDate = watchoutDiaryDateOf(now);
    var state = userId == null
        ? WatchoutLocalState.initial()
        : await _store.read(userId);
    if (state.diaryDate != null && state.diaryDate != diaryDate) {
      state = state.resetForNewDiaryDay(diaryDate);
    }

    var usageGranted = false;
    try {
      usageGranted = await _platformPort.isUsageAccessGranted();
    } catch (e) {
      _logger.fine('isUsageAccessGranted failed: $e');
    }

    final snapshot = state.lastSnapshot;
    if (snapshot != null) {
      _latestSnapshot = snapshot;
    }
    final effectiveMode = _engine.resolveEffectiveDisturbMode(
      state,
      snapshot,
      now,
    );
    final rawUntilIso = snapshot != null
        ? snapshot.mode.untilIso
        : state.lastDisturbUntilIso;
    final disturbUntilIso = effectiveMode == WatchoutDisturbMode.normal
        ? null
        : rawUntilIso;

    final snapshotMatchesDay =
        snapshot != null &&
        (snapshot.date.isEmpty || snapshot.date == diaryDate);
    final rows = <WatchoutOutlineRowSummary>[];
    if (snapshotMatchesDay) {
      for (final item in snapshot.outlineItems) {
        final effectiveDue = _engine.resolveOutlineDueState(
          item,
          state.itemDeliveries[item.id],
          now,
        );
        rows.add(
          WatchoutOutlineRowSummary(
            id: item.id,
            title: item.title,
            tier: item.tier,
            dueState: effectiveDue,
            timeLabel: item.time,
          ),
        );
      }
      for (final item in snapshot.items) {
        final delivery = state.itemDeliveries[item.id];
        final effectiveDue = (delivery?.acknowledged ?? false)
            ? 'done'
            : (delivery?.localSnoozeUntilMs != null &&
                  now.millisecondsSinceEpoch < delivery!.localSnoozeUntilMs!)
            ? 'snoozed'
            : item.dueState;
        rows.add(
          WatchoutOutlineRowSummary(
            id: item.id,
            title: item.title,
            tier: item.tier,
            dueState: effectiveDue,
            timeLabel: item.triggerEvent,
          ),
        );
      }
    }

    return WatchoutDashboardSnapshot(
      enabled: state.enabled,
      placeMode: state.placeMode,
      disturbMode: effectiveMode,
      disturbUntilIso: disturbUntilIso,
      packageTriggerEnabled: state.packageTriggerEnabled,
      usageAccessGranted: usageGranted,
      dailyCallCap: state.dailyCallCap,
      callsUsedToday: state.callsUsedToday,
      lastSyncedAtIso: state.lastSyncedAtIso,
      outlineRows: rows,
      recentLogs: state.recentLogs,
      activeWorkout: snapshotMatchesDay ? snapshot.activeWorkout : null,
      lessons: lessons,
      ptSummary: snapshot?.ptSummary,
      activeOverrides: snapshotMatchesDay ? snapshot.activeOverrides : const [],
      weightSummary: snapshot?.weightSummary,
    );
  }

  @override
  Future<void> setEnabled(bool enabled) async {
    final userId = await _resolveUserId();
    if (userId == null) return;
    if (!enabled) {
      final current = await _store.read(userId);
      final plans = await _nativeScheduler.cancelAll(current.nativePlans);
      await _store.update(
        userId,
        (state) => state.copyWith(
          enabled: false,
          nativePlans: plans,
          nativeScheduleSyncedAtIso: '',
          nativeScheduleOutlineVersion: '',
        ),
      );
      return;
    }
    await _store.update(
      userId,
      (state) => state.copyWith(
        enabled: true,
        forceSyncNextTick: true,
        nativeScheduleSyncedAtIso: '',
      ),
    );
  }

  @override
  Future<void> setPlaceMode(WatchoutPlaceMode mode) async {
    final userId = await _resolveUserId();
    if (userId == null) return;
    await _store.update(userId, (s) => s.copyWith(placeMode: mode));
  }

  @override
  Future<void> setDisturbMode(
    WatchoutDisturbMode mode, {
    int? durationMinutes,
  }) async {
    final userId = await _resolveUserId();
    if (userId == null) return;

    final now = _now();
    final validDuration =
        (mode != WatchoutDisturbMode.normal &&
            durationMinutes != null &&
            durationMinutes >= 5 &&
            durationMinutes <= 1440)
        ? durationMinutes
        : null;

    String? untilIso = validDuration != null
        ? now.add(Duration(minutes: validDuration)).toIso8601String()
        : null;

    final args = <String, dynamic>{
      'action': 'set_mode',
      'mode': mode.name,
      if (validDuration != null) 'minutes': validDuration,
    };

    final mcpData = await _tryCallMcpJson('watchout_item', arguments: args);
    if (mcpData != null && mcpData['mode'] is Map) {
      final modeMap = Map<String, dynamic>.from(mcpData['mode'] as Map);
      final serverUntil = modeMap['until']?.toString().trim();
      untilIso = (serverUntil != null && serverUntil.isNotEmpty)
          ? serverUntil
          : null;
    }

    await _store.update(userId, (current) {
      final updatedMode = WatchoutModeSnapshot(
        current: mode,
        untilIso: mode == WatchoutDisturbMode.normal ? null : untilIso,
        updatedAtIso: now.toIso8601String(),
      );
      final updatedSnapshot = current.lastSnapshot?.copyWith(mode: updatedMode);
      return current.copyWith(
        lastDisturbMode: mode,
        lastDisturbUntilIso: mode == WatchoutDisturbMode.normal
            ? null
            : untilIso,
        clearLastDisturbUntil: mode == WatchoutDisturbMode.normal,
        lastSnapshot: updatedSnapshot,
      );
    });
  }

  @override
  Future<void> setPackageTriggerEnabled(bool enabled) async {
    final userId = await _resolveUserId();
    if (userId == null) return;
    await _store.update(
      userId,
      (s) => s.copyWith(packageTriggerEnabled: enabled),
    );
  }

  @override
  Future<void> setDailyCallCap(int cap) async {
    final userId = await _resolveUserId();
    if (userId == null) return;
    final clamped = cap < 0 ? 0 : cap;
    await _store.update(userId, (s) => s.copyWith(dailyCallCap: clamped));
  }

  @override
  Future<void> openUsageAccessSettings() async {
    try {
      await _platformPort.openUsageAccessSettings();
    } catch (e) {
      _logger.warning('openUsageAccessSettings failed: $e');
    }
  }

  @override
  Future<void> syncNow() async {
    await refreshFromMcp();
  }

  /// Refreshes both `watchout_today` and the full `watchout_lesson` list
  /// (including disabled lessons) from MCP, falling back gracefully to
  /// `_latestSnapshot?.activeLessons` when offline or on legacy servers.
  Future<void> refreshFromMcp() async {
    final userId = await _resolveUserId();
    final fetched = await _fetchTodaySnapshotFromMcp();
    if (fetched != null) {
      _latestSnapshot = fetched;
      _forceSyncRequested = false;
      if (userId != null && userId.isNotEmpty) {
        final nowIso = _now().toIso8601String();
        await _store.update(userId, (current) {
          return current.copyWith(
            lastSnapshot: fetched,
            lastSyncedAtIso: nowIso,
            lastDisturbMode: fetched.mode.current,
            lastDisturbUntilIso: fetched.mode.untilIso,
            clearLastDisturbUntil: fetched.mode.untilIso == null,
            forceSyncNextTick: false,
          );
        });
      }
    } else if (_latestSnapshot == null && userId != null && userId.isNotEmpty) {
      final cached = await _store.read(userId);
      _latestSnapshot = cached.lastSnapshot;
    }

    if (fetched != null && userId != null && userId.isNotEmpty) {
      await _syncNativeScheduleIfNeeded(userId, fetched, _now());
    }

    try {
      final lessonsJson = await _tryCallMcpJson(
        'watchout_lesson',
        arguments: const {'action': 'list', 'include_disabled': true},
      );
      final rawList = lessonsJson?['lessons'];
      if (rawList is List) {
        final parsed = <WatchoutLesson>[];
        for (final entry in rawList) {
          if (entry is Map<String, dynamic>) {
            parsed.add(WatchoutLesson.fromJson(entry));
          } else if (entry is Map) {
            parsed.add(
              WatchoutLesson.fromJson(Map<String, dynamic>.from(entry)),
            );
          }
        }
        _lessons = parsed;
        _lessonsLoaded = true;
      } else {
        _lessons = _latestSnapshot?.activeLessons ?? const [];
        _lessonsLoaded = false;
      }
    } catch (e) {
      _logger.fine('watchout_lesson list failed, falling back: $e');
      _lessons = _latestSnapshot?.activeLessons ?? const [];
      _lessonsLoaded = false;
    }

    notifyListeners();
  }

  @override
  Future<bool> addLesson({
    required String trigger,
    required String advice,
    String category = 'reminder',
    List<String> appNames = const [],
    String? time,
  }) async {
    final trimmedTrigger = trigger.trim();
    final trimmedAdvice = advice.trim();
    if (trimmedTrigger.isEmpty || trimmedAdvice.isEmpty) return false;
    final trimmedTime = time?.trim();
    final normalizedApps = appNames
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList(growable: false);
    final args = <String, dynamic>{
      'action': 'add',
      'trigger': trimmedTrigger,
      'advice': trimmedAdvice,
      'category': category,
      if (normalizedApps.isNotEmpty) 'app_names': normalizedApps,
      if (trimmedTime != null && trimmedTime.isNotEmpty) 'time': trimmedTime,
    };
    final res = await _tryCallMcpJson('watchout_lesson', arguments: args);
    if (res == null) return false;
    await refreshFromMcp();
    return true;
  }

  @override
  Future<bool> setLessonEnabled(String id, bool enabled) async {
    final trimmedId = id.trim();
    if (trimmedId.isEmpty) return false;
    final res = await _tryCallMcpJson(
      'watchout_lesson',
      arguments: {'action': 'update', 'id': trimmedId, 'enabled': enabled},
    );
    if (res == null) return false;
    await refreshFromMcp();
    return true;
  }

  @override
  Future<bool> deleteLesson(String id) async {
    final trimmedId = id.trim();
    if (trimmedId.isEmpty) return false;
    final res = await _tryCallMcpJson(
      'watchout_lesson',
      arguments: {'action': 'delete', 'id': trimmedId},
    );
    if (res == null) return false;
    await refreshFromMcp();
    return true;
  }

  @override
  Future<void> markItemDone(String itemId) async {
    final userId = await _resolveUserId();
    if (userId == null) return;
    await _markItemDoneForUser(userId, itemId);
  }

  Future<void> _markItemDoneForUser(
    String userId,
    String itemId, {
    String? nativeDate,
  }) async {
    final date = nativeDate ?? watchoutDiaryDateOf(_now());
    final before = await _store.read(userId);
    final remainingPlans = await _nativeScheduler.cancelItem(
      plans: before.nativePlans,
      date: date,
      itemId: itemId,
    );
    await _tryCallMcpJson(
      'watchout_item',
      arguments: {'action': 'done', 'id': itemId},
    );
    final nowIso = _now().toIso8601String();
    await _store.update(userId, (current) {
      final deliveries = Map<String, WatchoutItemDeliveryState>.from(
        current.itemDeliveries,
      );
      final prev = deliveries[itemId] ?? const WatchoutItemDeliveryState();
      deliveries[itemId] = prev.copyWith(
        acknowledged: true,
        clearLocalSnooze: true,
      );
      final updatedQueue = current.queuedDuringQuiet
          .where((e) => e.id != itemId)
          .toList();
      final updatedSnapshot = _patchSnapshotItemStatus(
        current.lastSnapshot,
        itemId: itemId,
        status: 'done',
        dueState: 'done',
        updatedAtIso: nowIso,
      );
      return current.copyWith(
        itemDeliveries: deliveries,
        queuedDuringQuiet: updatedQueue,
        lastSnapshot: updatedSnapshot,
        nativePlans: remainingPlans,
      );
    });
  }

  Future<void> _snoozeItemForUser(
    String userId,
    String itemId, {
    required int minutes,
    String? nativeDate,
  }) async {
    final now = _now();
    var snoozeUntil = now.add(Duration(minutes: minutes));
    var snoozeUntilIso = snoozeUntil.toIso8601String();

    final mcpData = await _tryCallMcpJson(
      'watchout_item',
      arguments: {'action': 'snooze', 'id': itemId, 'minutes': minutes},
    );
    if (mcpData != null && mcpData['item'] is Map) {
      final itemMap = Map<String, dynamic>.from(mcpData['item'] as Map);
      final remoteUntil = itemMap['snooze_until']?.toString().trim();
      if (remoteUntil != null && remoteUntil.isNotEmpty) {
        final parsed = DateTime.tryParse(remoteUntil);
        if (parsed != null) {
          snoozeUntil = parsed;
          snoozeUntilIso = remoteUntil;
        }
      }
    }

    final date = nativeDate ?? watchoutDiaryDateOf(now);
    final before = await _store.read(userId);
    var remainingPlans = before.nativePlans;
    if (remainingPlans.any(
      (plan) => plan.date == date && plan.itemId == itemId,
    )) {
      final identity = await _resolveCompanionIdentity(userId);
      remainingPlans = await _nativeScheduler.snoozeItem(
        plans: remainingPlans,
        date: date,
        itemId: itemId,
        until: snoozeUntil,
        characterId: identity?.characterId,
      );
    }

    await _store.update(userId, (current) {
      final deliveries = Map<String, WatchoutItemDeliveryState>.from(
        current.itemDeliveries,
      );
      final prev = deliveries[itemId] ?? const WatchoutItemDeliveryState();
      deliveries[itemId] = prev.copyWith(
        acknowledged: false,
        localSnoozeUntilMs: snoozeUntil.millisecondsSinceEpoch,
      );
      final updatedQueue = current.queuedDuringQuiet
          .where((e) => e.id != itemId)
          .toList();
      final updatedSnapshot = _patchSnapshotItemStatus(
        current.lastSnapshot,
        itemId: itemId,
        status: 'snoozed',
        dueState: 'snoozed',
        snoozeUntilIso: snoozeUntilIso,
        updatedAtIso: now.toIso8601String(),
      );
      return current.copyWith(
        itemDeliveries: deliveries,
        queuedDuringQuiet: updatedQueue,
        lastSnapshot: updatedSnapshot,
        nativePlans: remainingPlans,
      );
    });
  }

  WatchoutTodaySnapshot? _patchSnapshotItemStatus(
    WatchoutTodaySnapshot? snapshot, {
    required String itemId,
    required String status,
    required String dueState,
    String? snoozeUntilIso,
    required String updatedAtIso,
  }) {
    if (snapshot == null) return null;
    final outlineItems = snapshot.outlineItems.map((item) {
      if (item.id != itemId) return item;
      return item.copyWith(
        status: status,
        dueState: dueState,
        snoozeUntilIso: snoozeUntilIso,
        clearSnoozeUntil: snoozeUntilIso == null,
        updatedAtIso: updatedAtIso,
      );
    }).toList();

    final tempItems = snapshot.items.map((item) {
      if (item.id != itemId) return item;
      return item.copyWith(
        status: status,
        dueState: dueState,
        snoozeUntilIso: snoozeUntilIso,
        clearSnoozeUntil: snoozeUntilIso == null,
        updatedAtIso: updatedAtIso,
      );
    }).toList();

    return snapshot.copyWith(outlineItems: outlineItems, items: tempItems);
  }

  bool _shouldSync(WatchoutLocalState state, DateTime now, String diaryDate) {
    if (_forceSyncRequested || state.forceSyncNextTick) return true;
    final snapshot = state.lastSnapshot;
    if (snapshot == null || state.lastSyncedAtIso == null) return true;
    if (snapshot.date.isNotEmpty && snapshot.date != diaryDate) return true;
    final lastSyncedAt = DateTime.tryParse(state.lastSyncedAtIso!);
    if (lastSyncedAt == null) return true;
    return now.difference(lastSyncedAt) >= _syncInterval;
  }

  Future<void> _cancelNativeRecordedMeals(
    String userId,
    String diaryDate,
    Set<String> meals,
  ) async {
    if (meals.isEmpty) return;
    final current = await _store.read(userId);
    var plans = current.nativePlans;
    for (final meal in meals) {
      plans = await _nativeScheduler.cancelMeal(
        plans: plans,
        date: diaryDate,
        meal: meal,
      );
    }
    if (plans.length == current.nativePlans.length) return;
    await _store.update(userId, (state) => state.copyWith(nativePlans: plans));
  }

  bool _hasDueFoodAbsenceCheck(
    WatchoutTodaySnapshot snapshot,
    Map<String, WatchoutItemDeliveryState> deliveries,
    DateTime now,
  ) {
    for (final item in snapshot.outlineItems) {
      final check = item.absenceCheck?.trim().toLowerCase() ?? '';
      if (!check.startsWith('food_') &&
          check != 'breakfast' &&
          check != 'lunch' &&
          check != 'dinner') {
        continue;
      }
      final effectiveState = _engine.resolveOutlineDueState(
        item,
        deliveries[item.id],
        now,
      );
      if (effectiveState == 'due' || effectiveState == 'overdue') {
        return true;
      }
    }
    return false;
  }

  Future<WatchoutTodaySnapshot?> _fetchTodaySnapshotFromMcp() async {
    final json = await _tryCallMcpJson(
      'watchout_today',
      arguments: const {'include_completed': true},
    );
    if (json == null) return null;
    try {
      return WatchoutTodaySnapshot.fromJson(json);
    } catch (e) {
      _logger.warning('Failed to parse watchout_today payload: $e');
      return null;
    }
  }

  Future<WatchoutTodaySnapshot?> _fetchSnapshotForDate(String date) async {
    final json = await _tryCallMcpJson(
      'watchout_today',
      arguments: {'date': date, 'include_completed': true},
    );
    if (json == null) return null;
    try {
      return WatchoutTodaySnapshot.fromJson(json);
    } catch (e) {
      _logger.warning('Failed to parse watchout_today($date): $e');
      return null;
    }
  }

  Future<void> _syncNativeScheduleIfNeeded(
    String userId,
    WatchoutTodaySnapshot currentSnapshot,
    DateTime now, {
    bool force = false,
  }) async {
    if (_nativeScheduleRefreshing) return;
    final initial = await _store.read(userId);
    final lastSync = DateTime.tryParse(initial.nativeScheduleSyncedAtIso ?? '');
    final outlineVersion =
        '${currentSnapshot.outlineSchema ?? ''}|${currentSnapshot.outlineUpdatedAtIso ?? ''}';
    final stale =
        lastSync == null ||
        now.difference(lastSync) >= watchoutNativeRefreshInterval ||
        initial.nativeScheduleOutlineVersion != outlineVersion;
    if (!force && !stale) return;

    _nativeScheduleRefreshing = true;
    try {
      final baseDate = DateTime.tryParse(currentSnapshot.date);
      if (baseDate == null) return;
      final snapshots = <WatchoutTodaySnapshot>[];
      for (
        var offset = 0;
        offset < watchoutNativeScheduleHorizonDays;
        offset++
      ) {
        if (offset == 0) {
          snapshots.add(currentSnapshot);
          continue;
        }
        final date = baseDate
            .add(Duration(days: offset))
            .toIso8601String()
            .substring(0, 10);
        final snapshot = await _fetchSnapshotForDate(date);
        if (snapshot == null) return;
        snapshots.add(snapshot);
      }

      final latest = await _store.read(userId);
      final hasCritical = snapshots.any(
        (snapshot) => snapshot.outlineItems.any((item) => item.critical),
      );
      final identity = hasCritical
          ? await _resolveCompanionIdentity(userId)
          : null;
      final companionName = identity?.characterName?.trim().isNotEmpty == true
          ? identity!.characterName!.trim()
          : '林埃';
      final result = await _nativeScheduler.sync(
        snapshots: snapshots,
        previousPlans: latest.nativePlans,
        now: now,
        characterId: identity?.characterId,
        companionName: companionName,
        recordedMeals: latest.recordedMealsToday,
      );
      await _store.update(
        userId,
        (current) => current.copyWith(
          nativePlans: result.plans,
          nativeScheduleSyncedAtIso: result.failedCount == 0
              ? now.toIso8601String()
              : current.nativeScheduleSyncedAtIso,
          nativeScheduleOutlineVersion: result.failedCount == 0
              ? outlineVersion
              : current.nativeScheduleOutlineVersion,
        ),
      );
      _logger.info(
        'Watch-out native schedule: ${result.scheduledCount} scheduled, '
        '${result.cancelledCount} cancelled, ${result.failedCount} failed',
      );
    } catch (e) {
      _logger.warning('Watch-out native schedule sync failed: $e');
    } finally {
      _nativeScheduleRefreshing = false;
    }
  }

  Future<Set<String>?> _fetchRecordedMealsFromMcp(String diaryDate) async {
    final json = await _tryCallMcpJson(
      'food_day',
      arguments: {'date': diaryDate},
    );
    if (json == null) return null;
    return parseRecordedMealsFromFoodDay(json);
  }

  Future<void> _trySetCallBrief(WatchoutNudgeRequest request) async {
    final rawPurpose = (request.callBriefPurpose ?? request.spokenText).trim();
    if (rawPurpose.isEmpty) return;
    final purpose = rawPurpose.length > 400
        ? rawPurpose.substring(0, 400)
        : rawPurpose;
    await _tryCallMcpJson(
      'watchout_lesson',
      arguments: {
        'action': 'set_call_brief',
        'target_frontend': 'here_i_am_app',
        'purpose': purpose,
        if (request.itemId != null && request.itemId!.isNotEmpty)
          'checklist_ids': [request.itemId!],
        'ttl_minutes': 10,
      },
    );
  }

  Future<Map<String, dynamic>?> _tryCallMcpJson(
    String toolName, {
    Map<String, dynamic>? arguments,
  }) async {
    try {
      final mcp = _effectiveMcp;
      await mcp.ensureConnected();
      if (!mcp.isConnected) return null;
      final result = await mcp.callTool(toolName, arguments: arguments);
      if (result.isError) {
        _logger.fine('MCP $toolName returned error: ${result.text}');
        return null;
      }
      return _decodeJsonMap(result);
    } catch (e) {
      _logger.fine('MCP $toolName offline or failed: $e');
      return null;
    }
  }

  Map<String, dynamic>? _decodeJsonMap(McpToolCallResult result) {
    final text = result.text.trim();
    if (text.isEmpty) return null;
    try {
      final decoded = jsonDecode(text);
      if (decoded is Map<String, dynamic>) {
        final err = decoded['error']?.toString();
        if (err != null && err.isNotEmpty) return null;
        return decoded;
      }
      if (decoded is Map) {
        final map = Map<String, dynamic>.from(decoded);
        final err = map['error']?.toString();
        if (err != null && err.isNotEmpty) return null;
        return map;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  Future<List<WatchoutForegroundPackageHit>> _queryRecentPackageHits(
    WatchoutTodaySnapshot snapshot, {
    required String diaryDate,
    required DateTime now,
  }) async {
    final snapshotIsToday = snapshot.date.isEmpty || snapshot.date == diaryDate;
    final whitelist = <String>{};
    for (final lesson in snapshot.activeLessons) {
      if (lesson.appPackages.isEmpty) continue;
      if (!lesson.appliesOnDiaryDate(
        diaryDate,
        snapshotIsToday: snapshotIsToday,
      )) {
        continue;
      }
      whitelist.addAll(lesson.appPackages);
    }
    if (whitelist.isEmpty) return const [];

    try {
      final granted = await _platformPort.isUsageAccessGranted();
      if (!granted) return const [];
      final endMs = now.millisecondsSinceEpoch;
      final minStartMs = endMs - _maxPackageLookback.inMilliseconds;
      final fallbackStartMs = endMs - _defaultPackageLookback.inMilliseconds;
      var startMs = _lastPackageQueryMs ?? fallbackStartMs;
      if (startMs < minStartMs) startMs = minStartMs;
      if (startMs > endMs) startMs = endMs;
      final hits = await _platformPort.queryRecentForegroundPackages(
        startMs: startMs,
        endMs: endMs,
        whitelistPackages: whitelist,
      );
      _lastPackageQueryMs = endMs;
      return hits;
    } catch (e) {
      _logger.fine('queryRecentForegroundPackages failed: $e');
      return const [];
    }
  }

  Future<String?> _resolveUserId() async {
    if (_activeUserId != null && _activeUserId!.isNotEmpty) {
      return _activeUserId;
    }
    if (_resolveUserIdOverride != null) {
      return await _resolveUserIdOverride();
    }
    try {
      final fromStorage = await UserStorage.getUserId();
      if (fromStorage != null && fromStorage.isNotEmpty) return fromStorage;
    } catch (_) {}
    try {
      final prefs = await SharedPreferences.getInstance();
      final fromPrefs = prefs.getString('current_user_id');
      if (fromPrefs != null && fromPrefs.isNotEmpty) return fromPrefs;
    } catch (_) {}
    return null;
  }

  Future<WatchoutCompanionIdentity?> _resolveCompanionIdentity(
    String userId,
  ) async {
    if (_resolveIdentityOverride != null) {
      return await _resolveIdentityOverride(userId);
    }
    String? characterId;
    String? characterName;
    String? characterAvatar;
    String? voiceId;

    try {
      // Touch FileSystemService.instance first so uninitialized test harnesses
      // fail fast without mutating CharacterService state.
      FileSystemService.instance;
      final character = await CharacterService.instance.getPrimaryCompanion(
        userId,
      );
      characterId = character?.id;
      characterName = character?.name;
      characterAvatar = character?.avatar;
      voiceId = character?.ttsVoiceId;
    } catch (_) {}

    if (voiceId == null || voiceId.isEmpty) {
      try {
        voiceId = await UserStorage.getActiveTtsVoiceId();
      } catch (_) {}
    }

    return WatchoutCompanionIdentity(
      characterId: characterId,
      characterName: characterName,
      characterAvatar: characterAvatar,
      voiceId: voiceId,
    );
  }
}

class _NoopWatchoutPlatformPort implements WatchoutPlatformPort {
  const _NoopWatchoutPlatformPort();

  @override
  Future<void> abandonDuckFocus() async {}

  @override
  Future<bool> acquireDuckFocus() async => false;

  @override
  Future<WatchoutAudioOutputState> getAudioOutputState() async {
    return const WatchoutAudioOutputState(
      wiredHeadsetConnected: false,
      bluetoothHeadsetConnected: false,
    );
  }

  @override
  Future<bool> isUsageAccessGranted() async => false;

  @override
  Future<bool> openUsageAccessSettings() async => false;

  @override
  Future<List<WatchoutForegroundPackageHit>> queryRecentForegroundPackages({
    required int startMs,
    required int endMs,
    required Set<String> whitelistPackages,
  }) async {
    return const [];
  }
}

class _NoopWatchoutNativePort implements WatchoutNativeNotificationPort {
  const _NoopWatchoutNativePort();

  @override
  Future<bool> schedule(
    WatchoutNativeNotificationPlan plan, {
    required String? characterId,
  }) async => true;

  @override
  Future<void> cancel(String planKey) async {}
}

class _NoopWatchoutDeliveryPort implements WatchoutDeliveryPort {
  const _NoopWatchoutDeliveryPort();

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
    return WatchoutDeliveryReceipt(
      requestId: request.id,
      channel: WatchoutDeliveryChannel.suppressed,
      deliveredAt: DateTime.now(),
      detail: 'noop_delivery_port',
    );
  }
}
