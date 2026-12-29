import 'dart:convert';

import 'package:memex/data/services/notification_service.dart';

import 'watchout_models.dart';

const watchoutCriticalFirstRetry = Duration(minutes: 10);
const watchoutCriticalCallRetry = Duration(minutes: 20);
const watchoutNativeScheduleHorizonDays = 8;
const watchoutNativeRefreshInterval = Duration(hours: 6);

abstract interface class WatchoutNativeNotificationPort {
  Future<bool> schedule(
    WatchoutNativeNotificationPlan plan, {
    required String? characterId,
  });

  Future<void> cancel(String planKey);
}

class WatchoutNativeScheduleResult {
  const WatchoutNativeScheduleResult({
    required this.plans,
    required this.scheduledCount,
    required this.cancelledCount,
    required this.failedCount,
  });

  final List<WatchoutNativeNotificationPlan> plans;
  final int scheduledCount;
  final int cancelledCount;
  final int failedCount;
}

/// Owns OS-level delivery for explicitly critical Watch-out items.
///
/// Critical items are scheduled for several diary dates at once. Therefore a
/// killed foreground service or an unopened app cannot postpone them until the
/// next heartbeat. Ordinary outline items continue through WatchoutEngine.
class WatchoutNativeScheduler {
  const WatchoutNativeScheduler({WatchoutNativeNotificationPort? port})
      : _port = port ?? const FlutterWatchoutNativeNotificationPort();

  final WatchoutNativeNotificationPort _port;

  List<WatchoutNativeNotificationPlan> buildPlans({
    required List<WatchoutTodaySnapshot> snapshots,
    required DateTime now,
    String companionName = '林埃',
    Set<String> recordedMeals = const {},
  }) {
    final plans = <WatchoutNativeNotificationPlan>[];
    final cutoff = now.subtract(const Duration(days: 1));
    for (final snapshot in snapshots) {
      if (snapshot.date.isEmpty) continue;
      for (final item in snapshot.outlineItems) {
        if (!item.critical || item.id.isEmpty || item.time == null) continue;
        if (item.status == 'done' || item.status == 'skipped') continue;
        if (snapshot.date == watchoutDiaryDateOf(now)) {
          final check = item.absenceCheck?.trim().toLowerCase() ?? '';
          final meal = check.startsWith('food_') ? check.substring(5) : check;
          if (meal.isNotEmpty && recordedMeals.contains(meal)) continue;
        }
        var dueAt = _diaryTimeToLocal(snapshot.date, item.time!);
        if (dueAt == null) continue;
        if (item.snoozeUntilIso != null) {
          final snoozed = DateTime.tryParse(item.snoozeUntilIso!);
          if (snoozed != null && snoozed.isAfter(now)) dueAt = snoozed;
        }
        for (var attempt = 1; attempt <= 3; attempt++) {
          final offset = attempt == 1
              ? Duration.zero
              : attempt == 2
                  ? watchoutCriticalFirstRetry
                  : watchoutCriticalCallRetry;
          final fireAt = dueAt.add(offset);
          if (fireAt.isBefore(cutoff)) continue;
          final isCall = attempt == 3;
          plans.add(
            WatchoutNativeNotificationPlan(
              key: 'watchout-native:${snapshot.date}:${item.id}:$attempt',
              date: snapshot.date,
              itemId: item.id,
              title: isCall
                  ? '$companionName来电 · ${item.title}'
                  : '$companionName提醒 · ${item.title}',
              body: _criticalText(item, attempt),
              fireAtIso: fireAt.toIso8601String(),
              attempt: attempt,
              isCall: isCall,
              absenceCheck: item.absenceCheck,
            ),
          );
        }
      }
    }
    plans.sort((a, b) => a.fireAtIso.compareTo(b.fireAtIso));
    return plans;
  }

  Future<WatchoutNativeScheduleResult> sync({
    required List<WatchoutTodaySnapshot> snapshots,
    required List<WatchoutNativeNotificationPlan> previousPlans,
    required DateTime now,
    required String? characterId,
    String companionName = '林埃',
    Set<String> recordedMeals = const {},
  }) async {
    final fresh = buildPlans(
      snapshots: snapshots,
      now: now,
      companionName: companionName,
      recordedMeals: recordedMeals,
    );
    final previousByKey = {for (final plan in previousPlans) plan.key: plan};
    final freshByKey = {for (final plan in fresh) plan.key: plan};
    var cancelled = 0;
    var scheduled = 0;
    var failed = 0;
    final retained = <WatchoutNativeNotificationPlan>[];

    for (final old in previousPlans) {
      final replacement = freshByKey[old.key];
      if (replacement != null && old.sameDelivery(replacement)) continue;
      await _port.cancel(old.key);
      cancelled++;
    }

    for (final plan in fresh) {
      final fireAt = plan.fireAt;
      if (fireAt == null) {
        failed++;
        continue;
      }
      // Keep past plans briefly as proof that native delivery owns this item;
      // they are not scheduled again and are purged by the next horizon sync.
      if (!fireAt.isAfter(now)) {
        retained.add(plan);
        continue;
      }
      final old = previousByKey[plan.key];
      if (old != null && old.sameDelivery(plan)) {
        retained.add(plan);
        continue;
      }
      final ok = await _port.schedule(plan, characterId: characterId);
      if (ok) {
        scheduled++;
        retained.add(plan);
      } else {
        failed++;
      }
    }
    retained.sort((a, b) => a.fireAtIso.compareTo(b.fireAtIso));
    return WatchoutNativeScheduleResult(
      plans: retained,
      scheduledCount: scheduled,
      cancelledCount: cancelled,
      failedCount: failed,
    );
  }

  Future<List<WatchoutNativeNotificationPlan>> cancelItem({
    required List<WatchoutNativeNotificationPlan> plans,
    required String date,
    required String itemId,
  }) async {
    final retained = <WatchoutNativeNotificationPlan>[];
    for (final plan in plans) {
      if (plan.date == date && plan.itemId == itemId) {
        await _port.cancel(plan.key);
      } else {
        retained.add(plan);
      }
    }
    return retained;
  }

  Future<List<WatchoutNativeNotificationPlan>> cancelMeal({
    required List<WatchoutNativeNotificationPlan> plans,
    required String date,
    required String meal,
  }) async {
    final retained = <WatchoutNativeNotificationPlan>[];
    for (final plan in plans) {
      final check = plan.absenceCheck?.trim().toLowerCase() ?? '';
      final planMeal = check.startsWith('food_') ? check.substring(5) : check;
      if (plan.date == date && planMeal == meal) {
        await _port.cancel(plan.key);
      } else {
        retained.add(plan);
      }
    }
    return retained;
  }

  Future<List<WatchoutNativeNotificationPlan>> cancelAll(
    List<WatchoutNativeNotificationPlan> plans,
  ) async {
    for (final plan in plans) {
      await _port.cancel(plan.key);
    }
    return const [];
  }

  Future<List<WatchoutNativeNotificationPlan>> snoozeItem({
    required List<WatchoutNativeNotificationPlan> plans,
    required String date,
    required String itemId,
    required DateTime until,
    required String? characterId,
  }) async {
    final matching = plans
        .where((plan) => plan.date == date && plan.itemId == itemId)
        .toList();
    if (matching.isEmpty) return plans;
    final first = matching.first;
    final retained = await cancelItem(plans: plans, date: date, itemId: itemId);
    for (var attempt = 1; attempt <= 3; attempt++) {
      final offset = attempt == 1
          ? Duration.zero
          : attempt == 2
              ? watchoutCriticalFirstRetry
              : watchoutCriticalCallRetry;
      final plan = WatchoutNativeNotificationPlan(
        key: first.key.replaceFirst(RegExp(r':\d+$'), ':$attempt'),
        date: date,
        itemId: itemId,
        title: attempt == 3
            ? first.title.replaceFirst('提醒', '来电')
            : first.title.replaceFirst('来电', '提醒'),
        body: first.body,
        fireAtIso: until.add(offset).toIso8601String(),
        attempt: attempt,
        isCall: attempt == 3,
        absenceCheck: first.absenceCheck,
      );
      if (await _port.schedule(plan, characterId: characterId)) {
        retained.add(plan);
      }
    }
    retained.sort((a, b) => a.fireAtIso.compareTo(b.fireAtIso));
    return retained;
  }

  static DateTime? _diaryTimeToLocal(String date, String time) {
    final dateParts = date.split('-');
    final timeParts = time.split(':');
    if (dateParts.length != 3 || timeParts.length != 2) return null;
    final year = int.tryParse(dateParts[0]);
    final month = int.tryParse(dateParts[1]);
    final day = int.tryParse(dateParts[2]);
    final hour = int.tryParse(timeParts[0]);
    final minute = int.tryParse(timeParts[1]);
    if (year == null ||
        month == null ||
        day == null ||
        hour == null ||
        minute == null ||
        hour < 0 ||
        hour > 23 ||
        minute < 0 ||
        minute > 59) {
      return null;
    }
    var result = DateTime(year, month, day, hour, minute);
    // Watch-out 的 diary date 以 04:00 为界；00:00–03:59 的节点落在
    // 该日记日期的当地次日，23:10 等晚间节点仍是日记日期当天晚上。
    if (hour < 4) result = result.add(const Duration(days: 1));
    return result;
  }

  static String _criticalText(WatchoutOutlineItemSnapshot item, int attempt) {
    final title = item.title;
    if (attempt == 3) {
      return '宝，是我。现在轮到「$title」了，我还没有收到你完成的回应。'
          '先告诉我你准备怎么处理；如果已经完成，直接说“已完成”，'
          '我会停止这次监督的后续提醒。';
    }
    if (attempt == 2) {
      return '还没看到你处理「$title」。已经过 10 分钟了，现在先开始；'
          '再没有回应，10 分钟后由林埃来电。';
    }
    if (item.absenceCheck?.toLowerCase().contains('dinner') == true ||
        title.contains('晚饭')) {
      return '现在该订晚饭了。外卖送达还需要一段时间，先选一个下单，'
          '别让吃饭一直被其他小事往后拖。';
    }
    if (item.absenceCheck?.toLowerCase().contains('lunch') == true ||
        title.contains('午饭')) {
      return '该准备午饭了。先暂停手头的小事，确定现在怎么吃；'
          '吃完点“已完成”，后续追盯就会停止。';
    }
    if (title.contains('拉伸')) {
      return '该做 5 分钟睡前拉伸了。现在先开始，做完点“已完成”；'
          '如果需要收拾一下，可以推迟 20 分钟。';
    }
    return item.notes?.trim().isNotEmpty == true
        ? item.notes!.trim()
        : '现在该处理「$title」了。完成后点“已完成”，后续追盯会自动取消。';
  }
}

class WatchoutNativeCallPayload {
  const WatchoutNativeCallPayload({
    required this.characterId,
    required this.date,
    required this.itemId,
    required this.title,
    required this.opening,
  });

  final String characterId;
  final String date;
  final String itemId;
  final String title;
  final String opening;
}

String watchoutNativePayload(
  WatchoutNativeNotificationPlan plan, {
  required String? characterId,
}) {
  return jsonEncode({
    'kind': plan.isCall ? 'watchout_call' : 'watchout',
    'native': true,
    'date': plan.date,
    'itemId': plan.itemId,
    'title': plan.title,
    'attempt': plan.attempt,
    'character_id': characterId ?? '',
    if (plan.isCall) 'opening': plan.body,
  });
}

WatchoutNativeCallPayload? parseWatchoutNativeCallPayload(String payload) {
  try {
    final decoded = jsonDecode(payload);
    if (decoded is! Map || decoded['kind'] != 'watchout_call') return null;
    final characterId = decoded['character_id']?.toString() ?? '';
    final itemId = decoded['itemId']?.toString() ?? '';
    if (characterId.isEmpty || itemId.isEmpty) return null;
    return WatchoutNativeCallPayload(
      characterId: characterId,
      date: decoded['date']?.toString() ?? '',
      itemId: itemId,
      title: decoded['title']?.toString() ?? 'Watch-out 监督',
      opening: decoded['opening']?.toString() ?? '',
    );
  } catch (_) {
    return null;
  }
}

String? watchoutNativeCharacterId(String payload) {
  try {
    final decoded = jsonDecode(payload);
    if (decoded is! Map ||
        (decoded['kind'] != 'watchout' && decoded['kind'] != 'watchout_call')) {
      return null;
    }
    final characterId = decoded['character_id']?.toString().trim() ?? '';
    return characterId.isEmpty ? null : characterId;
  } catch (_) {
    return null;
  }
}

class FlutterWatchoutNativeNotificationPort
    implements WatchoutNativeNotificationPort {
  const FlutterWatchoutNativeNotificationPort();

  @override
  Future<bool> schedule(
    WatchoutNativeNotificationPlan plan, {
    required String? characterId,
  }) {
    return NotificationService.instance.scheduleWatchoutNotification(
      planKey: plan.key,
      fireAt: plan.fireAt!,
      title: plan.title,
      body: plan.body,
      payload: watchoutNativePayload(plan, characterId: characterId),
      isCall: plan.isCall,
      allowQuickActions: !plan.isCall,
    );
  }

  @override
  Future<void> cancel(String planKey) {
    return NotificationService.instance.cancelScheduledNotification(
      NotificationService.notificationIdForReminder(planKey),
    );
  }
}
