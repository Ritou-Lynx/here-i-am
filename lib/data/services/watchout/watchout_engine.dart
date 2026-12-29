import 'watchout_contracts.dart';
import 'watchout_models.dart';

const watchoutCriticalFollowUpGap = Duration(minutes: 10);

class WatchoutEngineResult {
  const WatchoutEngineResult({
    required this.nextState,
    required this.requests,
    required this.effectiveDisturbMode,
    required this.diaryDate,
  });

  final WatchoutLocalState nextState;
  final List<WatchoutNudgeRequest> requests;
  final WatchoutDisturbMode effectiveDisturbMode;
  final String diaryDate;
}

/// Pure, deterministic reminder state machine for Watch-out M2.
///
/// Handles the 04:00 diary-day boundary, five trigger sources (outline items,
/// dietary absence checks, temporary follow-ups, sedentary loop timers, and
/// package/scheduled contextual lessons), A/B/C escalation & call caps, and
/// quiet-mode queuing with single-summary recovery.
class WatchoutEngine {
  const WatchoutEngine();

  static const Duration tierAFollowUpGap = Duration(minutes: 18);
  static const Duration tierBFollowUpGap = Duration(minutes: 20);
  static const int sedentaryAwakeStartMinutes = 8 * 60 + 30; // 08:30
  static const int sedentaryAwakeEndMinutes = 23 * 60; // 23:00

  WatchoutEngineResult evaluate({
    required WatchoutLocalState state,
    required WatchoutTodaySnapshot? snapshot,
    required DateTime now,
    List<WatchoutForegroundPackageHit> recentPackageHits = const [],
    Set<String> recordedMeals = const {},
  }) {
    final diaryDate = watchoutDiaryDateOf(now);
    final nowMs = now.millisecondsSinceEpoch;
    final wall = watchoutWallClock(now);
    final nowRawMin = wall.hour * 60 + wall.minute;
    final nowLogicalMin = watchoutLogicalMinutes(wall.hour, wall.minute);
    final isNightWindow = nowLogicalMin >= kWatchoutNightStartMinutes;

    var working = state;
    if (working.diaryDate == null) {
      working = working.copyWith(diaryDate: diaryDate);
    } else if (working.diaryDate != diaryDate) {
      working = working.resetForNewDiaryDay(diaryDate);
    }

    final effectiveMode = resolveEffectiveDisturbMode(working, snapshot, now);

    if (!working.enabled) {
      return WatchoutEngineResult(
        nextState: working,
        requests: const [],
        effectiveDisturbMode: effectiveMode,
        diaryDate: diaryDate,
      );
    }

    final snapshotMatchesDay =
        snapshot != null &&
        (snapshot.date.isEmpty || snapshot.date == diaryDate);
    final caps = snapshot?.caps ?? const WatchoutCapsSnapshot();

    if (effectiveMode == WatchoutDisturbMode.sleep) {
      final slept = working.copyWith(
        lastDisturbMode: WatchoutDisturbMode.sleep,
        lastDisturbUntilIso:
            snapshot?.mode.untilIso ?? working.lastDisturbUntilIso,
        clearSedentaryAnchor: true,
      );
      return WatchoutEngineResult(
        nextState: slept,
        requests: const [],
        effectiveDisturbMode: effectiveMode,
        diaryDate: diaryDate,
      );
    }

    if (effectiveMode == WatchoutDisturbMode.quiet) {
      final queued = List<WatchoutQueuedItem>.from(working.queuedDuringQuiet);
      final existingIds = queued.map((e) => e.id).toSet();

      if (snapshotMatchesDay) {
        final candidates = _collectDueCandidates(
          snapshot: snapshot,
          deliveries: working.itemDeliveries,
          now: now,
          nowMs: nowMs,
          recordedMeals: recordedMeals,
          nativeOwnsCritical: working.nativeScheduleSyncedAtIso != null,
        );
        for (final candidate in candidates) {
          if (candidate.tier != WatchoutTier.a &&
              candidate.tier != WatchoutTier.b) {
            continue;
          }
          if (existingIds.contains(candidate.id)) continue;
          final delivery = working.itemDeliveries[candidate.id];
          if (!_isAttemptEligible(
            candidate.tier,
            delivery,
            nowMs,
            critical: candidate.critical,
          )) {
            continue;
          }
          queued.add(
            WatchoutQueuedItem(
              id: candidate.id,
              title: candidate.title,
              tier: candidate.tier,
              timeLabel: candidate.timeLabel,
              queuedAtMs: nowMs,
            ),
          );
          existingIds.add(candidate.id);
        }
      }

      final quietState = working.copyWith(
        lastDisturbMode: WatchoutDisturbMode.quiet,
        lastDisturbUntilIso:
            snapshot?.mode.untilIso ?? working.lastDisturbUntilIso,
        queuedDuringQuiet: queued,
      );
      return WatchoutEngineResult(
        nextState: quietState,
        requests: const [],
        effectiveDisturbMode: effectiveMode,
        diaryDate: diaryDate,
      );
    }

    // Mode == normal.
    final deliveries = Map<String, WatchoutItemDeliveryState>.from(
      working.itemDeliveries,
    );
    var proactiveUsed = working.proactiveCountToday;

    // Quiet -> normal recovery: flush pending queued A/B items as 1 merged nudge.
    if (working.queuedDuringQuiet.isNotEmpty) {
      final pendingQueued = _filterStillPendingQueuedItems(
        queued: working.queuedDuringQuiet,
        snapshot: snapshotMatchesDay ? snapshot : null,
        deliveries: deliveries,
        now: now,
        nowMs: nowMs,
        recordedMeals: recordedMeals,
      );

      final requests = <WatchoutNudgeRequest>[];
      if (pendingQueued.isNotEmpty && proactiveUsed < caps.dailyProactive) {
        final highestTier = pendingQueued.any((e) => e.tier == WatchoutTier.a)
            ? WatchoutTier.a
            : WatchoutTier.b;
        final isSingle = pendingQueued.length == 1;
        final titles = pendingQueued.map((e) => e.title).toList();
        final summaryText = isSingle
            ? '刚忙完啦，提醒一下这件事还没处理：${titles.first}。'
            : '刚忙完啦，提醒一下还有 ${pendingQueued.length} 件事没处理：${titles.join('、')}。';
        final summaryTitle = isSingle
            ? titles.first
            : '刚忙完，还有 ${pendingQueued.length} 件事未处理';

        requests.add(
          WatchoutNudgeRequest(
            id: '$diaryDate:quiet_flush:$nowMs',
            title: summaryTitle,
            spokenText: summaryText,
            tier: highestTier,
            itemId: isSingle ? pendingQueued.first.id : null,
            escalateToCall: false,
            allowQuickActions: isSingle,
          ),
        );
        proactiveUsed += 1;

        for (final item in pendingQueued) {
          final prev = deliveries[item.id] ?? const WatchoutItemDeliveryState();
          deliveries[item.id] = prev.copyWith(
            attempts: prev.attempts + 1,
            lastSentAtMs: nowMs,
          );
        }
      }

      final flushedState = working.copyWith(
        lastDisturbMode: WatchoutDisturbMode.normal,
        clearLastDisturbUntil: true,
        queuedDuringQuiet: const [],
        itemDeliveries: deliveries,
        proactiveCountToday: proactiveUsed,
      );
      return WatchoutEngineResult(
        nextState: flushedState,
        requests: requests,
        effectiveDisturbMode: effectiveMode,
        diaryDate: diaryDate,
      );
    }

    // Regular normal-mode evaluation.
    final requests = <WatchoutNudgeRequest>[];
    var callsUsed = working.callsUsedToday;
    var dayCallsUsed = working.dayCallsUsedToday;
    var nightCallsUsed = working.nightCallsUsedToday;
    final lessonTs = Map<String, int>.from(working.lessonLastTriggeredAtMs);
    final scheduledLessons = Set<String>.from(
      working.scheduledLessonsTriggeredToday,
    );
    var sedentaryAnchorMs = working.sedentaryAnchorMs;

    // 1, 2 & 3. Outline items (with dietary absence check) + Temporary items.
    if (snapshotMatchesDay) {
      final candidates = _collectDueCandidates(
        snapshot: snapshot,
        deliveries: deliveries,
        now: now,
        nowMs: nowMs,
        recordedMeals: recordedMeals,
        nativeOwnsCritical: working.nativeScheduleSyncedAtIso != null,
      );

      for (final candidate in candidates) {
        if (proactiveUsed >= caps.dailyProactive) break;
        final prev =
            deliveries[candidate.id] ?? const WatchoutItemDeliveryState();
        if (!_isAttemptEligible(
          candidate.tier,
          prev,
          nowMs,
          critical: candidate.critical,
        )) {
          continue;
        }

        final nextAttempt = prev.attempts + 1;
        var escalateToCall = false;
        String? callBriefPurpose;

        if (candidate.tier == WatchoutTier.a && nextAttempt == 3) {
          final withinLocalCap = callsUsed < working.dailyCallCap;
          final withinPeriodCap = isNightWindow
              ? nightCallsUsed < caps.nightCalls
              : dayCallsUsed < caps.dayCalls;
          if (withinLocalCap && withinPeriodCap) {
            escalateToCall = true;
            callBriefPurpose = _buildCallBriefPurpose(candidate);
            callsUsed += 1;
            if (isNightWindow) {
              nightCallsUsed += 1;
            } else {
              dayCallsUsed += 1;
            }
          }
        }

        requests.add(
          WatchoutNudgeRequest(
            id: '$diaryDate:${candidate.id}:$nextAttempt',
            title: candidate.title,
            spokenText: _buildItemSpokenText(
              candidate,
              attempt: nextAttempt,
              escalateToCall: escalateToCall,
            ),
            tier: candidate.tier,
            itemId: candidate.id,
            escalateToCall: escalateToCall,
            allowQuickActions: true,
            callBriefPurpose: callBriefPurpose,
          ),
        );
        deliveries[candidate.id] = prev.copyWith(
          attempts: nextAttempt,
          lastSentAtMs: nowMs,
          escalatedCall: prev.escalatedCall || escalateToCall,
        );
        proactiveUsed += 1;
      }
    }

    // 5a. Contextual lessons: foreground package whitelist trigger.
    if (working.packageTriggerEnabled &&
        snapshot != null &&
        recentPackageHits.isNotEmpty) {
      final packageNewestHitMs = <String, int>{};
      for (final hit in recentPackageHits) {
        final prev = packageNewestHitMs[hit.packageName];
        if (prev == null || hit.resumedAtMs > prev) {
          packageNewestHitMs[hit.packageName] = hit.resumedAtMs;
        }
      }

      final triggeredLessonIds = <String>{};
      for (final entry in packageNewestHitMs.entries) {
        if (proactiveUsed >= caps.dailyProactive) break;
        final packageName = entry.key;
        final newestHitMs = entry.value;
        final matched = <WatchoutLessonSnapshot>[];

        for (final lesson in snapshot.activeLessons) {
          if (!lesson.enabled) continue;
          if (triggeredLessonIds.contains(lesson.id)) continue;
          if (lesson.appPackages.isEmpty) continue;
          if (!lesson.appliesOnDiaryDate(
            diaryDate,
            snapshotIsToday: snapshotMatchesDay,
          )) {
            continue;
          }
          if (!lesson.appPackages.contains(packageName)) continue;

          final lastTriggered = lessonTs[lesson.id];
          final cooldownMs = lesson.cooldownMinutes * 60 * 1000;
          final cooldownOk =
              lastTriggered == null ||
              (cooldownMs > 0
                  ? nowMs - lastTriggered >= cooldownMs
                  : newestHitMs > lastTriggered);
          if (!cooldownOk) continue;

          matched.add(lesson);
        }

        if (matched.isEmpty) continue;

        for (final lesson in matched) {
          lessonTs[lesson.id] = nowMs;
          triggeredLessonIds.add(lesson.id);
        }

        if (matched.length == 1) {
          final lesson = matched.single;
          requests.add(
            WatchoutNudgeRequest(
              id: '$diaryDate:lesson_pkg:${lesson.id}:$nowMs',
              title: lesson.trigger,
              spokenText: lesson.advice,
              tier: WatchoutTier.c,
              itemId: null,
              escalateToCall: false,
              allowQuickActions: false,
            ),
          );
        } else {
          final preview = matched
              .take(3)
              .map((l) {
                final prefix = switch (l.category) {
                  'food_blacklist' => '【避雷】',
                  'food_whitelist' => '【复购】',
                  _ => '',
                };
                return '$prefix${l.trigger}：${l.advice}';
              })
              .join('；');
          final body = matched.length > 3
              ? '$preview 等${matched.length}条'
              : preview;
          requests.add(
            WatchoutNudgeRequest(
              id: '$diaryDate:lesson_pkg_batch:${matched.first.id}:$nowMs',
              title: '随身提醒（${matched.length}条）',
              spokenText: body,
              tier: WatchoutTier.c,
              itemId: null,
              escalateToCall: false,
              allowQuickActions: false,
            ),
          );
        }
        proactiveUsed += 1;
      }
    }

    // 5b. Contextual lessons: lightweight periodic scheduled lessons.
    if (snapshotMatchesDay) {
      for (final lesson in snapshot.activeLessons) {
        if (proactiveUsed >= caps.dailyProactive) break;
        if (!lesson.enabled || !lesson.appliesToday) continue;
        if (lesson.resolvedLeadTimes.isNotEmpty) continue;
        if (scheduledLessons.contains(lesson.id)) continue;

        final targetHhmm =
            lesson.resolvedTime ??
            resolveWatchoutTimeExpr(lesson.time, snapshot.anchors);
        final targetLogicalMin = watchoutLogicalMinutesOfHhmm(targetHhmm);
        if (targetLogicalMin == null) continue;
        if (nowLogicalMin < targetLogicalMin) continue;

        requests.add(
          WatchoutNudgeRequest(
            id: '$diaryDate:lesson_sched:${lesson.id}:1',
            title: lesson.trigger,
            spokenText: lesson.advice,
            tier: WatchoutTier.c,
            itemId: null,
            escalateToCall: false,
            allowQuickActions: false,
          ),
        );
        scheduledLessons.add(lesson.id);
        proactiveUsed += 1;
      }
    }

    // 5c. Contextual lessons: event-linked pre-departure packing reminders.
    if (snapshotMatchesDay) {
      for (final lesson in snapshot.activeLessons) {
        if (!lesson.enabled || !lesson.appliesToday) continue;
        if (lesson.resolvedLeadTimes.isEmpty) continue;

        final packItemId = 'lesson_pack:${lesson.id}';
        final packDelivery = deliveries[packItemId];
        if (packDelivery?.acknowledged == true) continue;
        final snoozeUntilMs = packDelivery?.localSnoozeUntilMs;
        if (snoozeUntilMs != null && nowMs < snoozeUntilMs) continue;

        final matchedEventLogicalMin = watchoutLogicalMinutesOfHhmm(
          lesson.matchedEventTime,
        );
        final dueLeads = <WatchoutResolvedLeadTime>[];

        for (final lead in lesson.resolvedLeadTimes) {
          final key = 'lesson_lead:${lesson.id}:${lead.leadMinutes}';
          if (scheduledLessons.contains(key)) continue;

          final leadLogicalMin = watchoutLogicalMinutesOfHhmm(lead.time);
          if (leadLogicalMin == null) continue;

          if (matchedEventLogicalMin != null &&
              nowLogicalMin > matchedEventLogicalMin) {
            scheduledLessons.add(key);
            continue;
          }

          if (nowLogicalMin < leadLogicalMin) continue;

          if (nowLogicalMin - leadLogicalMin > 25) {
            scheduledLessons.add(key);
            continue;
          }

          dueLeads.add(lead);
        }

        if (dueLeads.isEmpty) continue;
        if (proactiveUsed >= caps.dailyProactive) break;

        dueLeads.sort((a, b) => a.leadMinutes.compareTo(b.leadMinutes));
        final selected = dueLeads.first;
        for (final lead in dueLeads) {
          scheduledLessons.add('lesson_lead:${lesson.id}:${lead.leadMinutes}');
        }

        final eventTimePart = lesson.matchedEventTime ?? '';
        final eventName =
            lesson.matchedEventTitle ?? lesson.linkedEvent ?? '日程';
        requests.add(
          WatchoutNudgeRequest(
            id: '$diaryDate:lesson_lead:${lesson.id}:${selected.leadMinutes}',
            title: lesson.trigger,
            spokenText:
                '距离$eventTimePart$eventName还有${selected.leadMinutes}分钟：${lesson.advice}',
            tier: WatchoutTier.c,
            itemId: packItemId,
            escalateToCall: false,
            allowQuickActions: true,
          ),
        );
        proactiveUsed += 1;
      }
    }

    // 4. Sedentary timer loop rule (08:30..23:00, normal mode).
    if (snapshot != null &&
        nowRawMin >= sedentaryAwakeStartMinutes &&
        nowRawMin <= sedentaryAwakeEndMinutes) {
      final weekday = watchoutWeekdayFromDate(diaryDate);
      final timerRule = snapshot.rules.cast<WatchoutRuleSnapshot?>().firstWhere(
        (r) =>
            r != null &&
            r.enabled &&
            r.kind == 'timer' &&
            r.intervalMinutes != null &&
            r.intervalMinutes! > 0 &&
            watchoutMatchesDays(r.days, weekday),
        orElse: () => null,
      );
      if (timerRule != null) {
        if (sedentaryAnchorMs == null) {
          sedentaryAnchorMs = nowMs;
        } else {
          final intervalMs = timerRule.intervalMinutes! * 60 * 1000;
          if (nowMs - sedentaryAnchorMs >= intervalMs &&
              proactiveUsed < caps.dailyProactive) {
            final spoken =
                timerRule.advice ??
                timerRule.notes ??
                '已经坐了${timerRule.intervalMinutes}分钟啦，起来走动伸展一下吧。';
            requests.add(
              WatchoutNudgeRequest(
                id: '$diaryDate:${timerRule.id}:$nowMs',
                title: timerRule.title,
                spokenText: spoken,
                tier: WatchoutTier.c,
                itemId: null,
                escalateToCall: false,
                allowQuickActions: false,
              ),
            );
            sedentaryAnchorMs = nowMs;
            proactiveUsed += 1;
          }
        }
      }
    }

    final nextState = working.copyWith(
      lastDisturbMode: WatchoutDisturbMode.normal,
      clearLastDisturbUntil: true,
      itemDeliveries: deliveries,
      lessonLastTriggeredAtMs: lessonTs,
      scheduledLessonsTriggeredToday: scheduledLessons,
      sedentaryAnchorMs: sedentaryAnchorMs,
      callsUsedToday: callsUsed,
      dayCallsUsedToday: dayCallsUsed,
      nightCallsUsedToday: nightCallsUsed,
      proactiveCountToday: proactiveUsed,
    );

    return WatchoutEngineResult(
      nextState: nextState,
      requests: requests,
      effectiveDisturbMode: effectiveMode,
      diaryDate: diaryDate,
    );
  }

  /// Resolves the active disturb mode, honoring `until` expiry locally even
  /// before the next MCP sync.
  WatchoutDisturbMode resolveEffectiveDisturbMode(
    WatchoutLocalState state,
    WatchoutTodaySnapshot? snapshot,
    DateTime now,
  ) {
    final rawMode = snapshot?.mode.current ?? state.lastDisturbMode;
    final untilIso = snapshot != null
        ? snapshot.mode.untilIso
        : state.lastDisturbUntilIso;
    if (rawMode != WatchoutDisturbMode.normal && untilIso != null) {
      final until = DateTime.tryParse(untilIso);
      if (until != null &&
          now.millisecondsSinceEpoch >= until.millisecondsSinceEpoch) {
        return WatchoutDisturbMode.normal;
      }
    }
    return rawMode;
  }

  /// Resolves an outline item's effective `due_state` at [now], including local
  /// ack/snooze and dynamic time-window transitions when offline between syncs.
  String resolveOutlineDueState(
    WatchoutOutlineItemSnapshot item,
    WatchoutItemDeliveryState? delivery,
    DateTime now,
  ) {
    final rawStatus = item.status.trim().toLowerCase();
    final rawDueState = item.dueState.trim().toLowerCase();
    if (rawStatus == 'done' ||
        rawDueState == 'done' ||
        (delivery?.acknowledged ?? false)) {
      return 'done';
    }
    if (rawStatus == 'skipped' || rawDueState == 'skipped') {
      return 'skipped';
    }
    final nowMs = now.millisecondsSinceEpoch;
    final localSnoozeMs = delivery?.localSnoozeUntilMs;
    if (localSnoozeMs != null && nowMs < localSnoozeMs) {
      return 'snoozed';
    }
    if (rawStatus == 'snoozed' || rawDueState == 'snoozed') {
      final until = item.snoozeUntilIso != null
          ? DateTime.tryParse(item.snoozeUntilIso!)
          : null;
      if (until != null && nowMs < until.millisecondsSinceEpoch) {
        return 'snoozed';
      }
      return _computeOutlineTimeState(item, now) ?? 'due';
    }
    if (rawDueState == 'due' || rawDueState == 'overdue') {
      return rawDueState;
    }
    return _computeOutlineTimeState(item, now) ?? rawDueState;
  }

  String _resolveTempDueState(
    WatchoutTempItemSnapshot item,
    WatchoutItemDeliveryState? delivery,
    DateTime now,
  ) {
    final rawStatus = item.status.trim().toLowerCase();
    final rawDueState = item.dueState.trim().toLowerCase();
    if (rawStatus == 'dropped' || rawDueState == 'dropped') {
      return 'dropped';
    }
    if (rawStatus == 'done' ||
        rawDueState == 'done' ||
        (delivery?.acknowledged ?? false)) {
      return 'done';
    }
    final nowMs = now.millisecondsSinceEpoch;
    final localSnoozeMs = delivery?.localSnoozeUntilMs;
    if (localSnoozeMs != null && nowMs < localSnoozeMs) {
      return 'snoozed';
    }
    if (rawStatus == 'snoozed' || rawDueState == 'snoozed') {
      final until = item.snoozeUntilIso != null
          ? DateTime.tryParse(item.snoozeUntilIso!)
          : null;
      if (until != null && nowMs < until.millisecondsSinceEpoch) {
        return 'snoozed';
      }
      return 'due';
    }
    if (rawStatus == 'pending') {
      if (rawDueState == 'due' || rawDueState == 'overdue') {
        return rawDueState;
      }
      if (item.dueAtIso != null) {
        final dueAt = DateTime.tryParse(item.dueAtIso!);
        if (dueAt != null) {
          final dueMs = dueAt.millisecondsSinceEpoch;
          if (nowMs < dueMs) return 'upcoming';
          if (nowMs <= dueMs + 30 * 60 * 1000) return 'due';
          return 'overdue';
        }
      }
    }
    return rawDueState;
  }

  String? _computeOutlineTimeState(
    WatchoutOutlineItemSnapshot item,
    DateTime now,
  ) {
    final wall = watchoutWallClock(now);
    final nowMin = watchoutLogicalMinutes(wall.hour, wall.minute);
    final startMin = watchoutLogicalMinutesOfHhmm(item.time);
    final endMin = watchoutLogicalMinutesOfHhmm(item.windowEnd);
    if (startMin != null) {
      var effectiveEnd = endMin ?? (startMin + 30);
      if (effectiveEnd < startMin) effectiveEnd += 1440;
      if (nowMin < startMin) return 'upcoming';
      if (nowMin <= effectiveEnd) return 'due';
      return 'overdue';
    }
    if (endMin != null) {
      return nowMin <= endMin ? 'due' : 'overdue';
    }
    return null;
  }

  bool isAbsenceSatisfied(
    WatchoutOutlineItemSnapshot item,
    Set<String> recordedMeals,
  ) {
    final check = item.absenceCheck?.trim().toLowerCase();
    if (check == null || check.isEmpty) return false;
    if (check.startsWith('food_') && check.length > 5) {
      final meal = check.substring(5);
      return recordedMeals.contains(meal);
    }
    if (check == 'breakfast' || check == 'lunch' || check == 'dinner') {
      return recordedMeals.contains(check);
    }
    return false;
  }

  List<_DueCandidate> _collectDueCandidates({
    required WatchoutTodaySnapshot snapshot,
    required Map<String, WatchoutItemDeliveryState> deliveries,
    required DateTime now,
    required int nowMs,
    required Set<String> recordedMeals,
    bool nativeOwnsCritical = false,
  }) {
    final out = <_DueCandidate>[];

    for (var i = 0; i < snapshot.outlineItems.length; i++) {
      final item = snapshot.outlineItems[i];
      if (item.id.isEmpty) continue;
      if (nativeOwnsCritical && item.critical) continue;
      final dueState = resolveOutlineDueState(item, deliveries[item.id], now);
      if (dueState != 'due' && dueState != 'overdue') continue;
      if (isAbsenceSatisfied(item, recordedMeals)) continue;
      out.add(
        _DueCandidate(
          id: item.id,
          title: item.title,
          tier: item.tier,
          critical: item.critical,
          isOverdue: dueState == 'overdue',
          timeLabel: item.time,
          notes: item.notes,
          order: i,
        ),
      );
    }

    final baseOrder = snapshot.outlineItems.length;
    for (var i = 0; i < snapshot.items.length; i++) {
      final item = snapshot.items[i];
      if (item.id.isEmpty) continue;
      final dueState = _resolveTempDueState(item, deliveries[item.id], now);
      if (dueState != 'due' && dueState != 'overdue') continue;
      out.add(
        _DueCandidate(
          id: item.id,
          title: item.title,
          tier: item.tier,
          isOverdue: dueState == 'overdue',
          timeLabel: item.triggerEvent,
          notes: item.note,
          order: baseOrder + i,
        ),
      );
    }

    out.sort((a, b) {
      final tierCmp = a.tier.index.compareTo(b.tier.index);
      if (tierCmp != 0) return tierCmp;
      if (a.isOverdue != b.isOverdue) return a.isOverdue ? -1 : 1;
      return a.order.compareTo(b.order);
    });
    return out;
  }

  List<WatchoutQueuedItem> _filterStillPendingQueuedItems({
    required List<WatchoutQueuedItem> queued,
    required WatchoutTodaySnapshot? snapshot,
    required Map<String, WatchoutItemDeliveryState> deliveries,
    required DateTime now,
    required int nowMs,
    required Set<String> recordedMeals,
  }) {
    final outlineById = {
      for (final item
          in snapshot?.outlineItems ?? const <WatchoutOutlineItemSnapshot>[])
        item.id: item,
    };
    final tempById = {
      for (final item in snapshot?.items ?? const <WatchoutTempItemSnapshot>[])
        item.id: item,
    };

    final pending = <WatchoutQueuedItem>[];
    for (final q in queued) {
      final delivery = deliveries[q.id];
      if (delivery?.acknowledged == true) continue;
      if (delivery?.localSnoozeUntilMs != null &&
          nowMs < delivery!.localSnoozeUntilMs!) {
        continue;
      }

      final outlineItem = outlineById[q.id];
      if (outlineItem != null) {
        final state = resolveOutlineDueState(outlineItem, delivery, now);
        if (state != 'due' && state != 'overdue') continue;
        if (isAbsenceSatisfied(outlineItem, recordedMeals)) continue;
        pending.add(q);
        continue;
      }

      final tempItem = tempById[q.id];
      if (tempItem != null) {
        final state = _resolveTempDueState(tempItem, delivery, now);
        if (state != 'due' && state != 'overdue') continue;
        pending.add(q);
        continue;
      }

      // Offline / minimal snapshot without item details: keep unacknowledged item.
      pending.add(q);
    }
    return pending;
  }

  bool _isAttemptEligible(
    WatchoutTier tier,
    WatchoutItemDeliveryState? delivery,
    int nowMs, {
    bool critical = false,
  }) {
    final attempts = delivery?.attempts ?? 0;
    final lastSentAtMs = delivery?.lastSentAtMs;
    switch (tier) {
      case WatchoutTier.a:
        if (attempts == 0) return true;
        if (attempts >= 3 || lastSentAtMs == null) return false;
        final gap = critical ? watchoutCriticalFollowUpGap : tierAFollowUpGap;
        return nowMs - lastSentAtMs >= gap.inMilliseconds;
      case WatchoutTier.b:
        if (attempts == 0) return true;
        if (attempts >= 2 || lastSentAtMs == null) return false;
        return nowMs - lastSentAtMs >= tierBFollowUpGap.inMilliseconds;
      case WatchoutTier.c:
        return attempts == 0;
    }
  }

  String _buildItemSpokenText(
    _DueCandidate candidate, {
    required int attempt,
    required bool escalateToCall,
  }) {
    final noteSuffix = (candidate.notes != null && candidate.notes!.isNotEmpty)
        ? '（${candidate.notes}）'
        : '';
    if (escalateToCall) {
      return '宝，${candidate.title} 已经提醒好几次啦，打个电话确认一下处理好了没有$noteSuffix。';
    }
    if (attempt > 1) {
      return '再轻声提醒一下，${candidate.title}$noteSuffix，方便的话记得确认一下哦。';
    }
    return '到点啦，${candidate.title}$noteSuffix。';
  }

  String _buildCallBriefPurpose(_DueCandidate candidate) {
    final timePart =
        candidate.timeLabel != null && candidate.timeLabel!.isNotEmpty
        ? '（原定 ${candidate.timeLabel}）'
        : '';
    final raw = 'A 档事项「${candidate.title}」$timePart多次提醒未确认，请轻声打电话确认进展。';
    return raw.length > 400 ? raw.substring(0, 400) : raw;
  }
}

class _DueCandidate {
  const _DueCandidate({
    required this.id,
    required this.title,
    required this.tier,
    required this.isOverdue,
    required this.order,
    this.timeLabel,
    this.notes,
    this.critical = false,
  });

  final String id;
  final String title;
  final WatchoutTier tier;
  final bool isOverdue;
  final int order;
  final String? timeLabel;
  final String? notes;
  final bool critical;
}
