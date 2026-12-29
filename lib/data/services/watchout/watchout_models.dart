import 'watchout_contracts.dart';

/// Fixed Asia/Shanghai UTC offset (+08:00) used when normalizing UTC instants
/// into diary-day wall-clock coordinates.
const Duration kWatchoutBeijingOffset = Duration(hours: 8);

/// 04:00 local day boundary hour: `00:00..03:59` still belongs to the
/// previous diary day.
const int kWatchoutDayStartHour = 4;
const int kWatchoutDayStartMinutes = kWatchoutDayStartHour * 60;

/// Nighttime call-cap window starts at 22:30 (`22:30..03:59`).
const int kWatchoutNightStartMinutes = 22 * 60 + 30;

/// Default daily limits when MCP `caps` omits specific keys.
const int kWatchoutDefaultDailyProactiveCap = 12;
const int kWatchoutDefaultDayCallCap = 1;
const int kWatchoutDefaultNightCallCap = 4;
const int kWatchoutDefaultLocalDailyCallCap = 3;
const int kWatchoutDefaultLessonCooldownMinutes = 720;
const int kWatchoutMaxRecentLogs = 30;

final RegExp _hhmmRe = RegExp(r'^([01]\d|2[0-3]):([0-5]\d)$');
final RegExp _everyRe = RegExp(r'^(?:(\d+)h)?(?:(\d+)m)?$');
final RegExp _simpleMinutesRe = RegExp(r'^(\d+)$');
final RegExp _relativeTimeRe = RegExp(
  r'^([A-Z][A-Z0-9_]{0,15})(?:\s*([+-])\s*(0|(?:(\d+)h)?(?:(\d+)m)?))?$',
);

/// Normalizes [instant] to wall-clock coordinates (`isUtc` instants are shifted
/// to `+08:00` so UTC test runners and Beijing-offset ISO timestamps behave
/// identically; local `DateTime` values keep their local wall-clock fields).
DateTime watchoutWallClock(DateTime instant) {
  if (instant.isUtc) {
    return instant.add(kWatchoutBeijingOffset);
  }
  return instant;
}

/// Returns the `YYYY-MM-DD` diary date for [instant] using the 04:00 boundary.
String watchoutDiaryDateOf(DateTime instant) {
  final wall = watchoutWallClock(instant);
  final dayDate = wall.hour < kWatchoutDayStartHour
      ? DateTime(wall.year, wall.month, wall.day - 1)
      : DateTime(wall.year, wall.month, wall.day);
  final y = dayDate.year.toString().padLeft(4, '0');
  final m = dayDate.month.toString().padLeft(2, '0');
  final d = dayDate.day.toString().padLeft(2, '0');
  return '$y-$m-$d';
}

/// Returns logical minutes in `[240, 1679]` for cross-midnight comparison
/// (`00:00..03:59` maps to `24:00..27:59`).
int watchoutLogicalMinutes(int hour, int minute) {
  final raw = hour * 60 + minute;
  return raw < kWatchoutDayStartMinutes ? raw + 1440 : raw;
}

/// Parses an `HH:MM` string into `(hour, minute)` or `null` if invalid.
({int hour, int minute})? parseWatchoutHhmm(String? raw) {
  if (raw == null) return null;
  final match = _hhmmRe.firstMatch(raw.trim());
  if (match == null) return null;
  return (hour: int.parse(match.group(1)!), minute: int.parse(match.group(2)!));
}

/// Returns logical minutes for `HH:MM` or `null` if invalid.
int? watchoutLogicalMinutesOfHhmm(String? hhmm) {
  final parsed = parseWatchoutHhmm(hhmm);
  if (parsed == null) return null;
  return watchoutLogicalMinutes(parsed.hour, parsed.minute);
}

/// Parses duration strings like `'40m'`, `'1h'`, `'1h30m'`, `'45'` into positive
/// integer minutes.
int? parseWatchoutIntervalMinutes(String? raw) {
  if (raw == null) return null;
  final trimmed = raw.trim().toLowerCase();
  if (trimmed.isEmpty) return null;
  final simple = _simpleMinutesRe.firstMatch(trimmed);
  if (simple != null) {
    final mins = int.tryParse(simple.group(1)!);
    return (mins != null && mins > 0) ? mins : null;
  }
  final match = _everyRe.firstMatch(trimmed);
  if (match == null) return null;
  final hGroup = match.group(1);
  final mGroup = match.group(2);
  if (hGroup == null && mGroup == null) return null;
  final hours = hGroup != null ? int.tryParse(hGroup) ?? 0 : 0;
  final mins = mGroup != null ? int.tryParse(mGroup) ?? 0 : 0;
  final total = hours * 60 + mins;
  return total > 0 ? total : null;
}

/// Returns lowercase 3-letter weekday (`mon..sun`) for `YYYY-MM-DD`, or `null`.
String? watchoutWeekdayFromDate(String date) {
  final parsed = DateTime.tryParse('${date}T00:00:00Z');
  if (parsed == null) return null;
  const names = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  return names[parsed.weekday - 1];
}

/// Evaluates whether a Watch-out `days` filter applies to [weekday].
bool watchoutMatchesDays(List<String>? days, String? weekday) {
  if (days == null || days.isEmpty || weekday == null || weekday.isEmpty) {
    return true;
  }
  final normalized = days.map((e) => e.trim().toLowerCase()).toSet();
  if (normalized.contains('daily') ||
      normalized.contains('all') ||
      normalized.contains(weekday)) {
    return true;
  }
  final isWeekend = weekday == 'sat' || weekday == 'sun';
  return isWeekend
      ? normalized.contains('weekend')
      : normalized.contains('weekday');
}

/// Resolves a fixed `HH:MM` or relative anchor expression (`W+30m`) using
/// [anchors]. Returns `null` if unresolvable.
String? resolveWatchoutTimeExpr(
  String? expr,
  Map<String, WatchoutAnchorSnapshot> anchors,
) {
  if (expr == null) return null;
  final trimmed = expr.trim();
  if (trimmed.isEmpty) return null;
  if (parseWatchoutHhmm(trimmed) != null) return trimmed;
  final match = _relativeTimeRe.firstMatch(trimmed);
  if (match == null) return null;
  final anchorKey = match.group(1)!;
  final anchor = anchors[anchorKey];
  if (anchor == null) return null;
  final base = parseWatchoutHhmm(anchor.time);
  if (base == null) return null;
  var offsetMinutes = 0;
  final deltaToken = match.group(3);
  if (deltaToken != null && deltaToken != '0') {
    final hours = match.group(4) != null ? int.parse(match.group(4)!) : 0;
    final mins = match.group(5) != null ? int.parse(match.group(5)!) : 0;
    offsetMinutes = hours * 60 + mins;
    if (match.group(2) == '-') offsetMinutes = -offsetMinutes;
  }
  final total =
      ((base.hour * 60 + base.minute + offsetMinutes) % 1440 + 1440) % 1440;
  final hh = (total ~/ 60).toString().padLeft(2, '0');
  final mm = (total % 60).toString().padLeft(2, '0');
  return '$hh:$mm';
}

/// Parses `'A' | 'B' | 'C'` (or falls back via `max_level`).
WatchoutTier parseWatchoutTier(
  Object? rawTier, {
  String? maxLevel,
  WatchoutTier fallback = WatchoutTier.b,
}) {
  final text = rawTier?.toString().trim().toUpperCase();
  switch (text) {
    case 'A':
      return WatchoutTier.a;
    case 'B':
      return WatchoutTier.b;
    case 'C':
      return WatchoutTier.c;
  }
  switch (maxLevel?.trim().toLowerCase()) {
    case 'call':
      return WatchoutTier.a;
    case 'voice':
      return WatchoutTier.b;
    case 'text':
    case 'silent':
    case 'none':
      return WatchoutTier.c;
  }
  return fallback;
}

String watchoutTierToString(WatchoutTier tier) => switch (tier) {
  WatchoutTier.a => 'A',
  WatchoutTier.b => 'B',
  WatchoutTier.c => 'C',
};

WatchoutDisturbMode parseWatchoutDisturbMode(Object? raw) {
  switch (raw?.toString().trim().toLowerCase()) {
    case 'quiet':
      return WatchoutDisturbMode.quiet;
    case 'sleep':
      return WatchoutDisturbMode.sleep;
    default:
      return WatchoutDisturbMode.normal;
  }
}

WatchoutPlaceMode parseWatchoutPlaceMode(Object? raw) {
  switch (raw?.toString().trim().toLowerCase()) {
    case 'home':
      return WatchoutPlaceMode.home;
    default:
      return WatchoutPlaceMode.outing;
  }
}

/// Parses recorded meal names (e.g. `breakfast`, `lunch`, `dinner`) from an MCP
/// `food_day` tool payload. Tolerates both Core `entries[].data.meal` and
/// flattened `entries[].meal` shapes.
Set<String> parseRecordedMealsFromFoodDay(Map<String, dynamic> json) {
  final entries = json['entries'];
  if (entries is! List) return const <String>{};
  final meals = <String>{};
  for (final rawEntry in entries) {
    if (rawEntry is! Map) continue;
    if (rawEntry['deleted_at'] != null) continue;
    final data = rawEntry['data'] is Map ? rawEntry['data'] as Map : rawEntry;
    if (data['voided'] == true) continue;
    final meal = data['meal']?.toString().trim().toLowerCase();
    if (meal != null && meal.isNotEmpty) {
      meals.add(meal);
    }
  }
  return meals;
}

class WatchoutAnchorSnapshot {
  const WatchoutAnchorSnapshot({required this.time, this.source});

  final String time;
  final String? source;

  factory WatchoutAnchorSnapshot.fromJson(Object? raw) {
    if (raw is String) {
      return WatchoutAnchorSnapshot(time: raw.trim());
    }
    if (raw is Map) {
      return WatchoutAnchorSnapshot(
        time: raw['time']?.toString().trim() ?? '',
        source: _nullableString(raw['source']),
      );
    }
    return const WatchoutAnchorSnapshot(time: '');
  }

  Map<String, dynamic> toJson() => {
    'time': time,
    if (source != null) 'source': source,
  };
}

class WatchoutModeSnapshot {
  const WatchoutModeSnapshot({
    this.current = WatchoutDisturbMode.normal,
    this.untilIso,
    this.updatedAtIso,
    this.note,
  });

  final WatchoutDisturbMode current;
  final String? untilIso;
  final String? updatedAtIso;
  final String? note;

  WatchoutModeSnapshot copyWith({
    WatchoutDisturbMode? current,
    String? untilIso,
    bool clearUntil = false,
    String? updatedAtIso,
    String? note,
    bool clearNote = false,
  }) {
    return WatchoutModeSnapshot(
      current: current ?? this.current,
      untilIso: clearUntil ? null : (untilIso ?? this.untilIso),
      updatedAtIso: updatedAtIso ?? this.updatedAtIso,
      note: clearNote ? null : (note ?? this.note),
    );
  }

  factory WatchoutModeSnapshot.fromJson(Object? raw, {String? fallbackUntil}) {
    if (raw is String) {
      return WatchoutModeSnapshot(
        current: parseWatchoutDisturbMode(raw),
        untilIso: fallbackUntil,
      );
    }
    if (raw is Map) {
      return WatchoutModeSnapshot(
        current: parseWatchoutDisturbMode(raw['current']),
        untilIso: _nullableString(raw['until']) ?? fallbackUntil,
        updatedAtIso: _nullableString(raw['updated_at']),
        note: _nullableString(raw['note']),
      );
    }
    return WatchoutModeSnapshot(untilIso: fallbackUntil);
  }

  Map<String, dynamic> toJson() => {
    'current': current.name,
    if (untilIso != null) 'until': untilIso,
    if (updatedAtIso != null) 'updated_at': updatedAtIso,
    if (note != null) 'note': note,
  };
}

class WatchoutCapsSnapshot {
  const WatchoutCapsSnapshot({
    this.dailyProactive = kWatchoutDefaultDailyProactiveCap,
    this.dayCalls = kWatchoutDefaultDayCallCap,
    this.nightCalls = kWatchoutDefaultNightCallCap,
  });

  final int dailyProactive;
  final int dayCalls;
  final int nightCalls;

  factory WatchoutCapsSnapshot.fromJson(Object? raw) {
    if (raw is! Map) return const WatchoutCapsSnapshot();
    return WatchoutCapsSnapshot(
      dailyProactive: _nonNegativeInt(
        raw['daily_proactive'],
        kWatchoutDefaultDailyProactiveCap,
      ),
      dayCalls: _nonNegativeInt(raw['day_calls'], kWatchoutDefaultDayCallCap),
      nightCalls: _nonNegativeInt(
        raw['night_calls'],
        kWatchoutDefaultNightCallCap,
      ),
    );
  }

  Map<String, dynamic> toJson() => {
    'daily_proactive': dailyProactive,
    'day_calls': dayCalls,
    'night_calls': nightCalls,
  };
}

class WatchoutOutlineItemSnapshot {
  const WatchoutOutlineItemSnapshot({
    required this.id,
    required this.title,
    required this.tier,
    this.kind = 'checklist',
    this.maxLevel,
    this.time,
    this.windowEnd,
    this.timeExpr,
    this.windowEndExpr,
    this.days,
    this.category = 'other',
    this.absenceCheck,
    this.notes,
    this.critical = false,
    this.subItems = const [],
    this.status = 'pending',
    this.dueState = 'upcoming',
    this.snoozeUntilIso,
    this.note,
    this.updatedAtIso,
  });

  final String id;
  final String title;
  final WatchoutTier tier;
  final String kind;
  final String? maxLevel;
  final String? time;
  final String? windowEnd;
  final String? timeExpr;
  final String? windowEndExpr;
  final List<String>? days;
  final String category;
  final String? absenceCheck;
  final String? notes;
  final bool critical;
  final List<String> subItems;
  final String status;
  final String dueState;
  final String? snoozeUntilIso;
  final String? note;
  final String? updatedAtIso;

  WatchoutOutlineItemSnapshot copyWith({
    String? status,
    String? dueState,
    String? snoozeUntilIso,
    bool clearSnoozeUntil = false,
    String? note,
    String? updatedAtIso,
  }) {
    return WatchoutOutlineItemSnapshot(
      id: id,
      title: title,
      tier: tier,
      kind: kind,
      maxLevel: maxLevel,
      time: time,
      windowEnd: windowEnd,
      timeExpr: timeExpr,
      windowEndExpr: windowEndExpr,
      days: days,
      category: category,
      absenceCheck: absenceCheck,
      notes: notes,
      critical: critical,
      subItems: subItems,
      status: status ?? this.status,
      dueState: dueState ?? this.dueState,
      snoozeUntilIso: clearSnoozeUntil
          ? null
          : (snoozeUntilIso ?? this.snoozeUntilIso),
      note: note ?? this.note,
      updatedAtIso: updatedAtIso ?? this.updatedAtIso,
    );
  }

  factory WatchoutOutlineItemSnapshot.fromJson(Map<String, dynamic> json) {
    final maxLevel = _nullableString(json['max_level']);
    return WatchoutOutlineItemSnapshot(
      id: json['id']?.toString() ?? '',
      title: json['title']?.toString() ?? '',
      tier: parseWatchoutTier(json['tier'], maxLevel: maxLevel),
      kind: _nullableString(json['kind']) ?? 'checklist',
      maxLevel: maxLevel,
      time: _nullableString(json['time']),
      windowEnd: _nullableString(json['window_end']),
      timeExpr: _nullableString(json['time_expr']),
      windowEndExpr: _nullableString(json['window_end_expr']),
      days: _stringListOrNull(json['days']),
      category: _nullableString(json['category']) ?? 'other',
      absenceCheck: _nullableString(json['absence_check']),
      notes: _nullableString(json['notes']),
      critical: json['critical'] == true,
      subItems: _stringList(json['sub_items']),
      status: _nullableString(json['status']) ?? 'pending',
      dueState: _nullableString(json['due_state']) ?? 'upcoming',
      snoozeUntilIso: _nullableString(json['snooze_until']),
      note: _nullableString(json['note']),
      updatedAtIso: _nullableString(json['updated_at']),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'kind': kind,
    'title': title,
    'tier': watchoutTierToString(tier),
    if (maxLevel != null) 'max_level': maxLevel,
    if (time != null) 'time': time,
    if (windowEnd != null) 'window_end': windowEnd,
    if (timeExpr != null) 'time_expr': timeExpr,
    if (windowEndExpr != null) 'window_end_expr': windowEndExpr,
    if (days != null) 'days': days,
    'category': category,
    if (absenceCheck != null) 'absence_check': absenceCheck,
    if (notes != null) 'notes': notes,
    'critical': critical,
    'sub_items': subItems,
    'status': status,
    'due_state': dueState,
    if (snoozeUntilIso != null) 'snooze_until': snoozeUntilIso,
    if (note != null) 'note': note,
    if (updatedAtIso != null) 'updated_at': updatedAtIso,
  };
}

class WatchoutRuleSnapshot {
  const WatchoutRuleSnapshot({
    required this.id,
    required this.kind,
    required this.title,
    this.tier = WatchoutTier.c,
    this.maxLevel,
    this.days,
    this.trigger,
    this.advice,
    this.intervalMinutes,
    this.every,
    this.notes,
    this.subItems = const [],
    this.enabled = true,
  });

  final String id;
  final String kind;
  final String title;
  final WatchoutTier tier;
  final String? maxLevel;
  final List<String>? days;
  final String? trigger;
  final String? advice;
  final int? intervalMinutes;
  final String? every;
  final String? notes;
  final List<String> subItems;
  final bool enabled;

  factory WatchoutRuleSnapshot.fromJson(Map<String, dynamic> json) {
    final maxLevel = _nullableString(json['max_level']);
    final every = _nullableString(json['every']);
    final rawInterval = json['interval_minutes'];
    int? intervalMinutes;
    if (rawInterval is num && rawInterval.toInt() > 0) {
      intervalMinutes = rawInterval.toInt();
    } else {
      intervalMinutes = parseWatchoutIntervalMinutes(every);
    }
    return WatchoutRuleSnapshot(
      id: json['id']?.toString() ?? '',
      kind: _nullableString(json['kind']) ?? 'rule',
      title: json['title']?.toString() ?? '',
      tier: parseWatchoutTier(
        json['tier'],
        maxLevel: maxLevel,
        fallback: WatchoutTier.c,
      ),
      maxLevel: maxLevel,
      days: _stringListOrNull(json['days']),
      trigger: _nullableString(json['trigger']),
      advice: _nullableString(json['advice']),
      intervalMinutes: intervalMinutes,
      every: every,
      notes: _nullableString(json['notes']),
      subItems: _stringList(json['sub_items']),
      enabled: json['enabled'] is bool ? json['enabled'] as bool : true,
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'kind': kind,
    'title': title,
    'tier': watchoutTierToString(tier),
    if (maxLevel != null) 'max_level': maxLevel,
    if (days != null) 'days': days,
    if (trigger != null) 'trigger': trigger,
    if (advice != null) 'advice': advice,
    if (intervalMinutes != null) 'interval_minutes': intervalMinutes,
    if (every != null) 'every': every,
    if (notes != null) 'notes': notes,
    'sub_items': subItems,
    'enabled': enabled,
  };
}

class WatchoutTempItemSnapshot {
  const WatchoutTempItemSnapshot({
    required this.id,
    required this.title,
    required this.tier,
    this.kind = 'followup',
    this.status = 'pending',
    this.dueAtIso,
    this.dueState = 'pending',
    this.triggerEvent,
    this.snoozeUntilIso,
    this.note,
    this.createdAtIso,
    this.updatedAtIso,
  });

  final String id;
  final String title;
  final WatchoutTier tier;
  final String kind;
  final String status;
  final String? dueAtIso;
  final String dueState;
  final String? triggerEvent;
  final String? snoozeUntilIso;
  final String? note;
  final String? createdAtIso;
  final String? updatedAtIso;

  WatchoutTempItemSnapshot copyWith({
    String? status,
    String? dueState,
    String? snoozeUntilIso,
    bool clearSnoozeUntil = false,
    String? note,
    String? updatedAtIso,
  }) {
    return WatchoutTempItemSnapshot(
      id: id,
      title: title,
      tier: tier,
      kind: kind,
      status: status ?? this.status,
      dueAtIso: dueAtIso,
      dueState: dueState ?? this.dueState,
      triggerEvent: triggerEvent,
      snoozeUntilIso: clearSnoozeUntil
          ? null
          : (snoozeUntilIso ?? this.snoozeUntilIso),
      note: note ?? this.note,
      createdAtIso: createdAtIso,
      updatedAtIso: updatedAtIso ?? this.updatedAtIso,
    );
  }

  factory WatchoutTempItemSnapshot.fromJson(Map<String, dynamic> json) {
    return WatchoutTempItemSnapshot(
      id: json['id']?.toString() ?? '',
      title: json['title']?.toString() ?? '',
      tier: parseWatchoutTier(json['tier'], fallback: WatchoutTier.b),
      kind: _nullableString(json['kind']) ?? 'followup',
      status: _nullableString(json['status']) ?? 'pending',
      dueAtIso: _nullableString(json['due_at']),
      dueState: _nullableString(json['due_state']) ?? 'pending',
      triggerEvent: _nullableString(json['trigger_event']),
      snoozeUntilIso: _nullableString(json['snooze_until']),
      note: _nullableString(json['note']),
      createdAtIso: _nullableString(json['created_at']),
      updatedAtIso: _nullableString(json['updated_at']),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'kind': kind,
    'tier': watchoutTierToString(tier),
    'status': status,
    if (dueAtIso != null) 'due_at': dueAtIso,
    'due_state': dueState,
    if (triggerEvent != null) 'trigger_event': triggerEvent,
    if (snoozeUntilIso != null) 'snooze_until': snoozeUntilIso,
    if (note != null) 'note': note,
    if (createdAtIso != null) 'created_at': createdAtIso,
    if (updatedAtIso != null) 'updated_at': updatedAtIso,
  };
}

const Map<String, String> kWatchoutPackageLabels = {
  'com.taobao.taobao': '淘宝',
  'com.tmall.wireless': '天猫',
  'com.sankuai.meituan': '美团',
  'com.sankuai.meituan.takeoutnew': '美团',
  'me.ele': '饿了么',
  'com.jingdong.app.mall': '京东',
  'com.xunmeng.pinduoduo': '拼多多',
  'com.wudaokou.hippo': '盒马',
  'com.yaya.zone': '叮咚买菜',
  'cn.samsclub.app': '山姆',
  'com.dianping.v1': '大众点评',
  'com.eg.android.AlipayGphone': '支付宝',
  'com.tencent.mm': '微信',
  'com.ss.android.lark': '飞书',
  'com.xingin.xhs': '小红书',
};

/// Maps a known Android [packageName] to a concise Chinese app name for UI
/// chips, falling back to the raw package ID when unmapped.
String watchoutFriendlyAppLabel(String packageName) {
  final trimmed = packageName.trim();
  return kWatchoutPackageLabels[trimmed] ?? trimmed;
}

typedef WatchoutLesson = WatchoutLessonSnapshot;

class WatchoutResolvedLeadTime {
  const WatchoutResolvedLeadTime({
    required this.leadMinutes,
    required this.time,
  });

  final int leadMinutes;
  final String time;

  factory WatchoutResolvedLeadTime.fromJson(Map<String, dynamic> json) {
    return WatchoutResolvedLeadTime(
      leadMinutes: _nonNegativeInt(json['lead_minutes'], 0),
      time: _nullableString(json['time']) ?? '',
    );
  }

  Map<String, dynamic> toJson() => {'lead_minutes': leadMinutes, 'time': time};
}

class WatchoutLessonSnapshot {
  const WatchoutLessonSnapshot({
    required this.id,
    required this.trigger,
    required this.advice,
    this.category = 'reminder',
    this.appPackages = const [],
    this.cooldownMinutes = kWatchoutDefaultLessonCooldownMinutes,
    this.time,
    this.resolvedTime,
    this.days,
    this.appliesToday = true,
    this.enabled = true,
    this.linkedEvent,
    this.leadMinutes = const [],
    this.resolvedLeadTimes = const [],
    this.matchedEventTitle,
    this.matchedEventTime,
  });

  final String id;
  final String trigger;
  final String advice;
  final String category;
  final List<String> appPackages;
  final int cooldownMinutes;
  final String? time;
  final String? resolvedTime;
  final List<String>? days;
  final bool appliesToday;
  final bool enabled;
  final String? linkedEvent;
  final List<int> leadMinutes;
  final List<WatchoutResolvedLeadTime> resolvedLeadTimes;
  final String? matchedEventTitle;
  final String? matchedEventTime;

  String get categoryLabel {
    if (linkedEvent != null && linkedEvent!.isNotEmpty) {
      return '行前清单（$linkedEvent）';
    }
    return switch (category) {
      'food_blacklist' => '外卖避雷',
      'food_whitelist' => '好吃复购',
      'experience' => '生活经验',
      _ => (time != null && time!.isNotEmpty) ? '定时提醒' : '情境提醒',
    };
  }

  /// Deduplicated user-friendly app names mapped from [appPackages].
  List<String> get friendlyAppLabels {
    final out = <String>[];
    final seen = <String>{};
    for (final pkg in appPackages) {
      final label = watchoutFriendlyAppLabel(pkg);
      if (label.isNotEmpty && seen.add(label)) {
        out.add(label);
      }
    }
    return out;
  }

  bool appliesOnDiaryDate(String diaryDate, {required bool snapshotIsToday}) {
    if (!enabled) return false;
    if (snapshotIsToday) return appliesToday;
    final weekday = watchoutWeekdayFromDate(diaryDate);
    return watchoutMatchesDays(days, weekday);
  }

  factory WatchoutLessonSnapshot.fromJson(Map<String, dynamic> json) {
    final rawCooldown = json['cooldown_minutes'];
    final cooldownMinutes = rawCooldown is num && rawCooldown.toInt() >= 0
        ? rawCooldown.toInt()
        : kWatchoutDefaultLessonCooldownMinutes;
    return WatchoutLessonSnapshot(
      id: json['id']?.toString() ?? '',
      trigger: json['trigger']?.toString() ?? '',
      advice: json['advice']?.toString() ?? '',
      category: _nullableString(json['category']) ?? 'reminder',
      appPackages: _stringList(json['app_packages']),
      cooldownMinutes: cooldownMinutes,
      time: _nullableString(json['time']),
      resolvedTime: _nullableString(json['resolved_time']),
      days: _stringListOrNull(json['days']),
      appliesToday: json['applies_today'] is bool
          ? json['applies_today'] as bool
          : true,
      enabled: json['enabled'] is bool ? json['enabled'] as bool : true,
      linkedEvent: _nullableString(json['linked_event']),
      leadMinutes: _positiveIntList(json['lead_minutes']),
      resolvedLeadTimes: _mapList(
        json['resolved_lead_times'],
        WatchoutResolvedLeadTime.fromJson,
      ).where((e) => e.leadMinutes > 0 && e.time.isNotEmpty).toList(),
      matchedEventTitle: _nullableString(json['matched_event_title']),
      matchedEventTime: _nullableString(json['matched_event_time']),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'trigger': trigger,
    'advice': advice,
    'category': category,
    'app_packages': appPackages,
    'cooldown_minutes': cooldownMinutes,
    if (time != null) 'time': time,
    if (resolvedTime != null) 'resolved_time': resolvedTime,
    if (days != null) 'days': days,
    'applies_today': appliesToday,
    'enabled': enabled,
    if (linkedEvent != null) 'linked_event': linkedEvent,
    if (leadMinutes.isNotEmpty) 'lead_minutes': leadMinutes,
    if (resolvedLeadTimes.isNotEmpty)
      'resolved_lead_times': resolvedLeadTimes.map((e) => e.toJson()).toList(),
    if (matchedEventTitle != null) 'matched_event_title': matchedEventTitle,
    if (matchedEventTime != null) 'matched_event_time': matchedEventTime,
  };
}

class WatchoutActiveWorkout {
  const WatchoutActiveWorkout({
    required this.sessionId,
    required this.title,
    this.focusNote,
    this.progressSummary = '',
    this.nextPrompt,
    this.totalSteps = 0,
    this.completedSteps = 0,
    this.currentStepIndex = 0,
    this.currentSet = 0,
  });

  final String sessionId;
  final String title;
  final String? focusNote;
  final String progressSummary;
  final String? nextPrompt;
  final int totalSteps;
  final int completedSteps;
  final int currentStepIndex;
  final int currentSet;

  static WatchoutActiveWorkout? tryFromJson(Object? raw) {
    if (raw is! Map) return null;
    final map = raw is Map<String, dynamic>
        ? raw
        : Map<String, dynamic>.from(raw);
    final sessionId = _nullableString(map['session_id']) ?? '';
    final title = _nullableString(map['title']) ?? '';
    if (sessionId.isEmpty && title.isEmpty) return null;
    return WatchoutActiveWorkout.fromJson(map);
  }

  factory WatchoutActiveWorkout.fromJson(Map<String, dynamic> json) {
    return WatchoutActiveWorkout(
      sessionId: _nullableString(json['session_id']) ?? '',
      title: _nullableString(json['title']) ?? '',
      focusNote: _nullableString(json['focus_note']),
      progressSummary: _nullableString(json['progress_summary']) ?? '',
      nextPrompt: _nullableString(json['next_prompt']),
      totalSteps: _nonNegativeInt(json['total_steps'], 0),
      completedSteps: _nonNegativeInt(json['completed_steps'], 0),
      currentStepIndex: _nonNegativeInt(json['current_step_index'], 0),
      currentSet: _nonNegativeInt(json['current_set'], 0),
    );
  }

  Map<String, dynamic> toJson() => {
    'session_id': sessionId,
    'title': title,
    if (focusNote != null) 'focus_note': focusNote,
    'progress_summary': progressSummary,
    if (nextPrompt != null) 'next_prompt': nextPrompt,
    'total_steps': totalSteps,
    'completed_steps': completedSteps,
    'current_step_index': currentStepIndex,
    'current_set': currentSet,
  };
}

class WatchoutPtSummary {
  const WatchoutPtSummary({
    this.packageName,
    this.totalSessions = 0,
    this.completedSessions = 0,
    this.remainingSessions = 0,
    this.costPerSessionCny,
    this.cycleNote,
    this.nextSuggestedType,
    this.latestSessionFocus,
    this.latestSessionDate,
    this.latestHomework,
  });

  final String? packageName;
  final int totalSessions;
  final int completedSessions;
  final int remainingSessions;
  final double? costPerSessionCny;
  final String? cycleNote;
  final String? nextSuggestedType;
  final String? latestSessionFocus;
  final String? latestSessionDate;
  final String? latestHomework;

  static WatchoutPtSummary? tryFromJson(Object? raw) {
    if (raw is! Map) return null;
    final map = raw is Map<String, dynamic>
        ? raw
        : Map<String, dynamic>.from(raw);
    if (map['configured'] == false) {
      return null;
    }
    if (map['configured'] != true && map['total_sessions'] == null) {
      return null;
    }
    return WatchoutPtSummary.fromJson(map);
  }

  factory WatchoutPtSummary.fromJson(Map<String, dynamic> json) {
    final total = _nonNegativeInt(json['total_sessions'], 0);
    final completed = _nonNegativeInt(json['completed_sessions'], 0);
    final fallbackRemaining = total > completed ? total - completed : 0;
    final rawLatest = json['latest_session'];
    final latestMap = rawLatest is Map ? rawLatest : null;
    return WatchoutPtSummary(
      packageName: _nullableString(json['package_name']),
      totalSessions: total,
      completedSessions: completed,
      remainingSessions: _nonNegativeInt(
        json['remaining_sessions'],
        fallbackRemaining,
      ),
      costPerSessionCny: _doubleOrNull(json['cost_per_session_cny']),
      cycleNote: _nullableString(json['cycle_note']),
      nextSuggestedType: _nullableString(json['next_suggested_type']),
      latestSessionFocus:
          _nullableString(json['latest_session_focus']) ??
          _nullableString(latestMap?['coach_focus']),
      latestSessionDate:
          _nullableString(json['latest_session_date']) ??
          _nullableString(latestMap?['date']),
      latestHomework:
          _nullableString(json['latest_homework']) ??
          _nullableString(latestMap?['homework']),
    );
  }

  Map<String, dynamic> toJson() => {
    'configured': true,
    if (packageName != null) 'package_name': packageName,
    'total_sessions': totalSessions,
    'completed_sessions': completedSessions,
    'remaining_sessions': remainingSessions,
    if (costPerSessionCny != null) 'cost_per_session_cny': costPerSessionCny,
    if (cycleNote != null) 'cycle_note': cycleNote,
    if (nextSuggestedType != null) 'next_suggested_type': nextSuggestedType,
    if (latestSessionFocus != null) 'latest_session_focus': latestSessionFocus,
    if (latestSessionDate != null) 'latest_session_date': latestSessionDate,
    if (latestHomework != null) 'latest_homework': latestHomework,
  };
}

class WatchoutOverrideSummary {
  const WatchoutOverrideSummary({
    required this.id,
    required this.title,
    this.startDate,
    this.endDate,
    this.days,
  });

  final String id;
  final String title;
  final String? startDate;
  final String? endDate;
  final List<String>? days;

  factory WatchoutOverrideSummary.fromJson(Map<String, dynamic> json) {
    return WatchoutOverrideSummary(
      id: _nullableString(json['id']) ?? '',
      title: _nullableString(json['title']) ?? '',
      startDate: _nullableString(json['start_date']),
      endDate: _nullableString(json['end_date']),
      days: _stringListOrNull(json['days']),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    if (startDate != null) 'start_date': startDate,
    if (endDate != null) 'end_date': endDate,
    if (days != null) 'days': days,
  };
}

class WatchoutWeightSummary {
  const WatchoutWeightSummary({
    this.todayKg,
    this.latestKg,
    this.latestDate,
    this.deltaVsPrevKg,
    this.avg7dKg,
  });

  final double? todayKg;
  final double? latestKg;
  final String? latestDate;
  final double? deltaVsPrevKg;
  final double? avg7dKg;

  static WatchoutWeightSummary? tryFromJson(Object? raw) {
    if (raw is! Map) return null;
    final map = raw is Map<String, dynamic>
        ? raw
        : Map<String, dynamic>.from(raw);
    final summary = WatchoutWeightSummary.fromJson(map);
    if (summary.todayKg == null &&
        summary.latestKg == null &&
        summary.latestDate == null &&
        summary.deltaVsPrevKg == null &&
        summary.avg7dKg == null) {
      return null;
    }
    return summary;
  }

  factory WatchoutWeightSummary.fromJson(Map<String, dynamic> json) {
    return WatchoutWeightSummary(
      todayKg: _doubleOrNull(json['today_kg']),
      latestKg: _doubleOrNull(json['latest_kg']),
      latestDate: _nullableString(json['latest_date']),
      deltaVsPrevKg: _doubleOrNull(json['delta_vs_prev_kg']),
      avg7dKg: _doubleOrNull(json['avg_7d_kg']),
    );
  }

  Map<String, dynamic> toJson() => {
    if (todayKg != null) 'today_kg': todayKg,
    if (latestKg != null) 'latest_kg': latestKg,
    if (latestDate != null) 'latest_date': latestDate,
    if (deltaVsPrevKg != null) 'delta_vs_prev_kg': deltaVsPrevKg,
    if (avg7dKg != null) 'avg_7d_kg': avg7dKg,
  };
}

class WatchoutTodaySnapshot {
  const WatchoutTodaySnapshot({
    required this.date,
    this.weekday = '',
    this.today = '',
    this.nowIso,
    this.wakeAt,
    this.anchors = const {},
    this.mode = const WatchoutModeSnapshot(),
    this.outlineLoaded = false,
    this.outlineSchema,
    this.outlineUpdatedAtIso,
    this.outlineItems = const [],
    this.rules = const [],
    this.items = const [],
    this.caps = const WatchoutCapsSnapshot(),
    this.activeLessons = const [],
    this.activeWorkout,
    this.ptSummary,
    this.activeOverrides = const [],
    this.weightSummary,
  });

  final String date;
  final String weekday;
  final String today;
  final String? nowIso;
  final String? wakeAt;
  final Map<String, WatchoutAnchorSnapshot> anchors;
  final WatchoutModeSnapshot mode;
  final bool outlineLoaded;
  final String? outlineSchema;
  final String? outlineUpdatedAtIso;
  final List<WatchoutOutlineItemSnapshot> outlineItems;
  final List<WatchoutRuleSnapshot> rules;
  final List<WatchoutTempItemSnapshot> items;
  final WatchoutCapsSnapshot caps;
  final List<WatchoutLessonSnapshot> activeLessons;
  final WatchoutActiveWorkout? activeWorkout;
  final WatchoutPtSummary? ptSummary;
  final List<WatchoutOverrideSummary> activeOverrides;
  final WatchoutWeightSummary? weightSummary;

  WatchoutTodaySnapshot copyWith({
    WatchoutModeSnapshot? mode,
    List<WatchoutOutlineItemSnapshot>? outlineItems,
    List<WatchoutTempItemSnapshot>? items,
    WatchoutActiveWorkout? activeWorkout,
    bool clearActiveWorkout = false,
    WatchoutPtSummary? ptSummary,
    List<WatchoutOverrideSummary>? activeOverrides,
    WatchoutWeightSummary? weightSummary,
  }) {
    return WatchoutTodaySnapshot(
      date: date,
      weekday: weekday,
      today: today,
      nowIso: nowIso,
      wakeAt: wakeAt,
      anchors: anchors,
      mode: mode ?? this.mode,
      outlineLoaded: outlineLoaded,
      outlineSchema: outlineSchema,
      outlineUpdatedAtIso: outlineUpdatedAtIso,
      outlineItems: outlineItems ?? this.outlineItems,
      rules: rules,
      items: items ?? this.items,
      caps: caps,
      activeLessons: activeLessons,
      activeWorkout: clearActiveWorkout
          ? null
          : (activeWorkout ?? this.activeWorkout),
      ptSummary: ptSummary ?? this.ptSummary,
      activeOverrides: activeOverrides ?? this.activeOverrides,
      weightSummary: weightSummary ?? this.weightSummary,
    );
  }

  factory WatchoutTodaySnapshot.fromJson(Map<String, dynamic> json) {
    final date = json['date']?.toString() ?? '';
    final anchors = <String, WatchoutAnchorSnapshot>{};
    final rawAnchors = json['anchors'];
    if (rawAnchors is Map) {
      for (final entry in rawAnchors.entries) {
        final key = entry.key.toString();
        if (key.isEmpty) continue;
        anchors[key] = WatchoutAnchorSnapshot.fromJson(entry.value);
      }
    }
    return WatchoutTodaySnapshot(
      date: date,
      weekday: json['weekday']?.toString() ?? '',
      today: _nullableString(json['today']) ?? date,
      nowIso: _nullableString(json['now']),
      wakeAt: _nullableString(json['wake_at']),
      anchors: anchors,
      mode: WatchoutModeSnapshot.fromJson(
        json['mode'],
        fallbackUntil: _nullableString(json['mode_until']),
      ),
      outlineLoaded: json['outline_loaded'] is bool
          ? json['outline_loaded'] as bool
          : false,
      outlineSchema: _nullableString(json['outline_schema']),
      outlineUpdatedAtIso: _nullableString(json['outline_updated_at']),
      outlineItems: _mapList(
        json['outline_items'],
        WatchoutOutlineItemSnapshot.fromJson,
      ),
      rules: _mapList(json['rules'], WatchoutRuleSnapshot.fromJson),
      items: _mapList(json['items'], WatchoutTempItemSnapshot.fromJson),
      caps: WatchoutCapsSnapshot.fromJson(json['caps']),
      activeLessons: _mapList(
        json['active_lessons'],
        WatchoutLessonSnapshot.fromJson,
      ),
      activeWorkout: WatchoutActiveWorkout.tryFromJson(json['active_workout']),
      ptSummary: WatchoutPtSummary.tryFromJson(json['pt_summary']),
      activeOverrides: _mapList(
        json['active_overrides'],
        WatchoutOverrideSummary.fromJson,
      ),
      weightSummary: WatchoutWeightSummary.tryFromJson(json['weight_summary']),
    );
  }

  Map<String, dynamic> toJson() => {
    'date': date,
    'weekday': weekday,
    'today': today,
    if (nowIso != null) 'now': nowIso,
    if (wakeAt != null) 'wake_at': wakeAt,
    'anchors': {
      for (final entry in anchors.entries) entry.key: entry.value.toJson(),
    },
    'mode': mode.toJson(),
    'outline_loaded': outlineLoaded,
    if (outlineSchema != null) 'outline_schema': outlineSchema,
    if (outlineUpdatedAtIso != null) 'outline_updated_at': outlineUpdatedAtIso,
    'outline_items': outlineItems.map((e) => e.toJson()).toList(),
    'rules': rules.map((e) => e.toJson()).toList(),
    'items': items.map((e) => e.toJson()).toList(),
    'caps': caps.toJson(),
    'active_lessons': activeLessons.map((e) => e.toJson()).toList(),
    if (activeWorkout != null) 'active_workout': activeWorkout!.toJson(),
    if (ptSummary != null) 'pt_summary': ptSummary!.toJson(),
    if (activeOverrides.isNotEmpty)
      'active_overrides': activeOverrides.map((e) => e.toJson()).toList(),
    if (weightSummary != null) 'weight_summary': weightSummary!.toJson(),
  };
}

class WatchoutItemDeliveryState {
  const WatchoutItemDeliveryState({
    this.attempts = 0,
    this.lastSentAtMs,
    this.escalatedCall = false,
    this.acknowledged = false,
    this.localSnoozeUntilMs,
  });

  final int attempts;
  final int? lastSentAtMs;
  final bool escalatedCall;
  final bool acknowledged;
  final int? localSnoozeUntilMs;

  WatchoutItemDeliveryState copyWith({
    int? attempts,
    int? lastSentAtMs,
    bool? escalatedCall,
    bool? acknowledged,
    int? localSnoozeUntilMs,
    bool clearLocalSnooze = false,
  }) {
    return WatchoutItemDeliveryState(
      attempts: attempts ?? this.attempts,
      lastSentAtMs: lastSentAtMs ?? this.lastSentAtMs,
      escalatedCall: escalatedCall ?? this.escalatedCall,
      acknowledged: acknowledged ?? this.acknowledged,
      localSnoozeUntilMs: clearLocalSnooze
          ? null
          : (localSnoozeUntilMs ?? this.localSnoozeUntilMs),
    );
  }

  factory WatchoutItemDeliveryState.fromJson(Object? raw) {
    if (raw is! Map) return const WatchoutItemDeliveryState();
    return WatchoutItemDeliveryState(
      attempts: _nonNegativeInt(raw['attempts'], 0),
      lastSentAtMs: _intOrNull(raw['lastSentAtMs']),
      escalatedCall: raw['escalatedCall'] == true,
      acknowledged: raw['acknowledged'] == true,
      localSnoozeUntilMs: _intOrNull(raw['localSnoozeUntilMs']),
    );
  }

  Map<String, dynamic> toJson() => {
    'attempts': attempts,
    if (lastSentAtMs != null) 'lastSentAtMs': lastSentAtMs,
    'escalatedCall': escalatedCall,
    'acknowledged': acknowledged,
    if (localSnoozeUntilMs != null) 'localSnoozeUntilMs': localSnoozeUntilMs,
  };
}

class WatchoutQueuedItem {
  const WatchoutQueuedItem({
    required this.id,
    required this.title,
    required this.tier,
    this.timeLabel,
    this.queuedAtMs = 0,
  });

  final String id;
  final String title;
  final WatchoutTier tier;
  final String? timeLabel;
  final int queuedAtMs;

  factory WatchoutQueuedItem.fromJson(Map<String, dynamic> json) {
    return WatchoutQueuedItem(
      id: json['id']?.toString() ?? '',
      title: json['title']?.toString() ?? '',
      tier: parseWatchoutTier(json['tier'], fallback: WatchoutTier.b),
      timeLabel: _nullableString(json['timeLabel']),
      queuedAtMs: _nonNegativeInt(json['queuedAtMs'], 0),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'tier': watchoutTierToString(tier),
    if (timeLabel != null) 'timeLabel': timeLabel,
    'queuedAtMs': queuedAtMs,
  };
}

/// One OS-scheduled notification owned by Watch-out rather than by the
/// foreground heartbeat. Keeping the plan in the state file lets a cold start
/// cancel stale or completed follow-ups without relying on in-memory IDs.
class WatchoutNativeNotificationPlan {
  const WatchoutNativeNotificationPlan({
    required this.key,
    required this.date,
    required this.itemId,
    required this.title,
    required this.body,
    required this.fireAtIso,
    required this.attempt,
    this.isCall = false,
    this.absenceCheck,
  });

  final String key;
  final String date;
  final String itemId;
  final String title;
  final String body;
  final String fireAtIso;
  final int attempt;
  final bool isCall;
  final String? absenceCheck;

  DateTime? get fireAt => DateTime.tryParse(fireAtIso);

  bool sameDelivery(WatchoutNativeNotificationPlan other) {
    return key == other.key &&
        title == other.title &&
        body == other.body &&
        fireAtIso == other.fireAtIso &&
        attempt == other.attempt &&
        isCall == other.isCall &&
        absenceCheck == other.absenceCheck;
  }

  factory WatchoutNativeNotificationPlan.fromJson(Map<String, dynamic> json) {
    return WatchoutNativeNotificationPlan(
      key: json['key']?.toString() ?? '',
      date: json['date']?.toString() ?? '',
      itemId: json['itemId']?.toString() ?? '',
      title: json['title']?.toString() ?? '',
      body: json['body']?.toString() ?? '',
      fireAtIso: json['fireAtIso']?.toString() ?? '',
      attempt: _nonNegativeInt(json['attempt'], 0),
      isCall: json['isCall'] == true,
      absenceCheck: _nullableString(json['absenceCheck']),
    );
  }

  Map<String, dynamic> toJson() => {
    'key': key,
    'date': date,
    'itemId': itemId,
    'title': title,
    'body': body,
    'fireAtIso': fireAtIso,
    'attempt': attempt,
    'isCall': isCall,
    if (absenceCheck != null) 'absenceCheck': absenceCheck,
  };
}

/// Persisted cross-isolate runtime state for Watch-out M2.
class WatchoutLocalState {
  const WatchoutLocalState({
    this.enabled = true,
    this.placeMode = WatchoutPlaceMode.outing,
    this.packageTriggerEnabled = true,
    this.dailyCallCap = kWatchoutDefaultLocalDailyCallCap,
    this.diaryDate,
    this.itemDeliveries = const {},
    this.lessonLastTriggeredAtMs = const {},
    this.scheduledLessonsTriggeredToday = const {},
    this.sedentaryAnchorMs,
    this.callsUsedToday = 0,
    this.dayCallsUsedToday = 0,
    this.nightCallsUsedToday = 0,
    this.proactiveCountToday = 0,
    this.lastDisturbMode = WatchoutDisturbMode.normal,
    this.lastDisturbUntilIso,
    this.queuedDuringQuiet = const [],
    this.recentLogs = const [],
    this.lastSnapshot,
    this.lastSyncedAtIso,
    this.forceSyncNextTick = false,
    this.recordedMealsToday = const {},
    this.nativePlans = const [],
    this.nativeScheduleSyncedAtIso,
    this.nativeScheduleOutlineVersion,
  });

  factory WatchoutLocalState.initial() => const WatchoutLocalState();

  final bool enabled;
  final WatchoutPlaceMode placeMode;
  final bool packageTriggerEnabled;
  final int dailyCallCap;

  /// `YYYY-MM-DD` diary date (04:00 boundary) owning daily counters & deliveries.
  final String? diaryDate;

  /// `item_id -> delivery tracking` for the active [diaryDate].
  final Map<String, WatchoutItemDeliveryState> itemDeliveries;

  /// `lesson_id -> lastTriggeredAtMs` persisted across diary days for cooldowns.
  final Map<String, int> lessonLastTriggeredAtMs;

  /// Lesson IDs whose periodic scheduled reminder already fired on [diaryDate].
  final Set<String> scheduledLessonsTriggeredToday;

  /// Sedentary timer anchor timestamp in epoch milliseconds.
  final int? sedentaryAnchorMs;

  final int callsUsedToday;
  final int dayCallsUsedToday;
  final int nightCallsUsedToday;
  final int proactiveCountToday;

  final WatchoutDisturbMode lastDisturbMode;
  final String? lastDisturbUntilIso;

  /// Deduplicated A/B items queued while `mode == quiet`, flushed as a single
  /// combined nudge upon returning to `normal`.
  final List<WatchoutQueuedItem> queuedDuringQuiet;

  /// Up to [kWatchoutMaxRecentLogs] entries, stored most-recent-first.
  final List<WatchoutLogEntry> recentLogs;

  final WatchoutTodaySnapshot? lastSnapshot;
  final String? lastSyncedAtIso;
  final bool forceSyncNextTick;
  final Set<String> recordedMealsToday;
  final List<WatchoutNativeNotificationPlan> nativePlans;
  final String? nativeScheduleSyncedAtIso;
  final String? nativeScheduleOutlineVersion;

  WatchoutLocalState copyWith({
    bool? enabled,
    WatchoutPlaceMode? placeMode,
    bool? packageTriggerEnabled,
    int? dailyCallCap,
    String? diaryDate,
    Map<String, WatchoutItemDeliveryState>? itemDeliveries,
    Map<String, int>? lessonLastTriggeredAtMs,
    Set<String>? scheduledLessonsTriggeredToday,
    int? sedentaryAnchorMs,
    bool clearSedentaryAnchor = false,
    int? callsUsedToday,
    int? dayCallsUsedToday,
    int? nightCallsUsedToday,
    int? proactiveCountToday,
    WatchoutDisturbMode? lastDisturbMode,
    String? lastDisturbUntilIso,
    bool clearLastDisturbUntil = false,
    List<WatchoutQueuedItem>? queuedDuringQuiet,
    List<WatchoutLogEntry>? recentLogs,
    WatchoutTodaySnapshot? lastSnapshot,
    bool clearLastSnapshot = false,
    String? lastSyncedAtIso,
    bool? forceSyncNextTick,
    Set<String>? recordedMealsToday,
    List<WatchoutNativeNotificationPlan>? nativePlans,
    String? nativeScheduleSyncedAtIso,
    String? nativeScheduleOutlineVersion,
  }) {
    return WatchoutLocalState(
      enabled: enabled ?? this.enabled,
      placeMode: placeMode ?? this.placeMode,
      packageTriggerEnabled:
          packageTriggerEnabled ?? this.packageTriggerEnabled,
      dailyCallCap: dailyCallCap ?? this.dailyCallCap,
      diaryDate: diaryDate ?? this.diaryDate,
      itemDeliveries: itemDeliveries ?? this.itemDeliveries,
      lessonLastTriggeredAtMs:
          lessonLastTriggeredAtMs ?? this.lessonLastTriggeredAtMs,
      scheduledLessonsTriggeredToday:
          scheduledLessonsTriggeredToday ?? this.scheduledLessonsTriggeredToday,
      sedentaryAnchorMs: clearSedentaryAnchor
          ? null
          : (sedentaryAnchorMs ?? this.sedentaryAnchorMs),
      callsUsedToday: callsUsedToday ?? this.callsUsedToday,
      dayCallsUsedToday: dayCallsUsedToday ?? this.dayCallsUsedToday,
      nightCallsUsedToday: nightCallsUsedToday ?? this.nightCallsUsedToday,
      proactiveCountToday: proactiveCountToday ?? this.proactiveCountToday,
      lastDisturbMode: lastDisturbMode ?? this.lastDisturbMode,
      lastDisturbUntilIso: clearLastDisturbUntil
          ? null
          : (lastDisturbUntilIso ?? this.lastDisturbUntilIso),
      queuedDuringQuiet: queuedDuringQuiet ?? this.queuedDuringQuiet,
      recentLogs: recentLogs ?? this.recentLogs,
      lastSnapshot: clearLastSnapshot
          ? null
          : (lastSnapshot ?? this.lastSnapshot),
      lastSyncedAtIso: lastSyncedAtIso ?? this.lastSyncedAtIso,
      forceSyncNextTick: forceSyncNextTick ?? this.forceSyncNextTick,
      recordedMealsToday: recordedMealsToday ?? this.recordedMealsToday,
      nativePlans: nativePlans ?? this.nativePlans,
      nativeScheduleSyncedAtIso:
          nativeScheduleSyncedAtIso ?? this.nativeScheduleSyncedAtIso,
      nativeScheduleOutlineVersion:
          nativeScheduleOutlineVersion ?? this.nativeScheduleOutlineVersion,
    );
  }

  /// Prepends [entry] and caps [recentLogs] at [kWatchoutMaxRecentLogs].
  WatchoutLocalState appendLog(WatchoutLogEntry entry) {
    final updated = [entry, ...recentLogs];
    return copyWith(
      recentLogs: updated.length > kWatchoutMaxRecentLogs
          ? updated.sublist(0, kWatchoutMaxRecentLogs)
          : updated,
    );
  }

  /// Resets daily counters and per-day delivery history for [newDiaryDate] while
  /// keeping user preferences, cross-day lesson cooldowns, logs, and cached
  /// snapshot.
  WatchoutLocalState resetForNewDiaryDay(String newDiaryDate) {
    return copyWith(
      diaryDate: newDiaryDate,
      itemDeliveries: const {},
      scheduledLessonsTriggeredToday: const {},
      clearSedentaryAnchor: true,
      callsUsedToday: 0,
      dayCallsUsedToday: 0,
      nightCallsUsedToday: 0,
      proactiveCountToday: 0,
      queuedDuringQuiet: const [],
      recordedMealsToday: const {},
    );
  }

  factory WatchoutLocalState.fromJson(Map<String, dynamic> json) {
    final itemDeliveries = <String, WatchoutItemDeliveryState>{};
    final rawDeliveries = json['itemDeliveries'];
    if (rawDeliveries is Map) {
      for (final entry in rawDeliveries.entries) {
        final key = entry.key.toString();
        if (key.isEmpty) continue;
        itemDeliveries[key] = WatchoutItemDeliveryState.fromJson(entry.value);
      }
    }

    final lessonLastTriggeredAtMs = <String, int>{};
    final rawLessonTs = json['lessonLastTriggeredAtMs'];
    if (rawLessonTs is Map) {
      for (final entry in rawLessonTs.entries) {
        final key = entry.key.toString();
        final ts = _intOrNull(entry.value);
        if (key.isNotEmpty && ts != null) {
          lessonLastTriggeredAtMs[key] = ts;
        }
      }
    }

    final scheduledToday = <String>{};
    final rawScheduled = json['scheduledLessonsTriggeredToday'];
    if (rawScheduled is List) {
      for (final item in rawScheduled) {
        final id = item?.toString() ?? '';
        if (id.isNotEmpty) scheduledToday.add(id);
      }
    }

    final recordedMealsToday = <String>{};
    final rawMeals = json['recordedMealsToday'];
    if (rawMeals is List) {
      for (final item in rawMeals) {
        final meal = item?.toString().trim().toLowerCase() ?? '';
        if (meal.isNotEmpty) recordedMealsToday.add(meal);
      }
    }

    final nativePlans = _mapList(
      json['nativePlans'],
      WatchoutNativeNotificationPlan.fromJson,
    ).where((plan) => plan.key.isNotEmpty && plan.fireAt != null).toList();

    final queuedDuringQuiet = _mapList(
      json['queuedDuringQuiet'],
      WatchoutQueuedItem.fromJson,
    ).where((e) => e.id.isNotEmpty).toList();

    final recentLogs = _mapList(
      json['recentLogs'],
      WatchoutLogEntry.fromJson,
    ).take(kWatchoutMaxRecentLogs).toList();

    WatchoutTodaySnapshot? lastSnapshot;
    final rawSnapshot = json['lastSnapshot'];
    if (rawSnapshot is Map) {
      lastSnapshot = WatchoutTodaySnapshot.fromJson(
        Map<String, dynamic>.from(rawSnapshot),
      );
    }

    return WatchoutLocalState(
      enabled: json['enabled'] is bool ? json['enabled'] as bool : true,
      placeMode: parseWatchoutPlaceMode(json['placeMode']),
      packageTriggerEnabled: json['packageTriggerEnabled'] is bool
          ? json['packageTriggerEnabled'] as bool
          : true,
      dailyCallCap: _nonNegativeInt(
        json['dailyCallCap'],
        kWatchoutDefaultLocalDailyCallCap,
      ),
      diaryDate: _nullableString(json['diaryDate']),
      itemDeliveries: itemDeliveries,
      lessonLastTriggeredAtMs: lessonLastTriggeredAtMs,
      scheduledLessonsTriggeredToday: scheduledToday,
      sedentaryAnchorMs: _intOrNull(json['sedentaryAnchorMs']),
      callsUsedToday: _nonNegativeInt(json['callsUsedToday'], 0),
      dayCallsUsedToday: _nonNegativeInt(json['dayCallsUsedToday'], 0),
      nightCallsUsedToday: _nonNegativeInt(json['nightCallsUsedToday'], 0),
      proactiveCountToday: _nonNegativeInt(json['proactiveCountToday'], 0),
      lastDisturbMode: parseWatchoutDisturbMode(json['lastDisturbMode']),
      lastDisturbUntilIso: _nullableString(json['lastDisturbUntilIso']),
      queuedDuringQuiet: queuedDuringQuiet,
      recentLogs: recentLogs,
      lastSnapshot: lastSnapshot,
      lastSyncedAtIso: _nullableString(json['lastSyncedAtIso']),
      forceSyncNextTick: json['forceSyncNextTick'] == true,
      recordedMealsToday: recordedMealsToday,
      nativePlans: nativePlans,
      nativeScheduleSyncedAtIso: _nullableString(
        json['nativeScheduleSyncedAtIso'],
      ),
      nativeScheduleOutlineVersion: _nullableString(
        json['nativeScheduleOutlineVersion'],
      ),
    );
  }

  Map<String, dynamic> toJson() => {
    'version': 1,
    'enabled': enabled,
    'placeMode': placeMode.name,
    'packageTriggerEnabled': packageTriggerEnabled,
    'dailyCallCap': dailyCallCap,
    if (diaryDate != null) 'diaryDate': diaryDate,
    'itemDeliveries': {
      for (final entry in itemDeliveries.entries)
        entry.key: entry.value.toJson(),
    },
    'lessonLastTriggeredAtMs': lessonLastTriggeredAtMs,
    'scheduledLessonsTriggeredToday': scheduledLessonsTriggeredToday.toList(),
    if (sedentaryAnchorMs != null) 'sedentaryAnchorMs': sedentaryAnchorMs,
    'callsUsedToday': callsUsedToday,
    'dayCallsUsedToday': dayCallsUsedToday,
    'nightCallsUsedToday': nightCallsUsedToday,
    'proactiveCountToday': proactiveCountToday,
    'lastDisturbMode': lastDisturbMode.name,
    if (lastDisturbUntilIso != null) 'lastDisturbUntilIso': lastDisturbUntilIso,
    'queuedDuringQuiet': queuedDuringQuiet.map((e) => e.toJson()).toList(),
    'recentLogs': recentLogs.map((e) => e.toJson()).toList(),
    if (lastSnapshot != null) 'lastSnapshot': lastSnapshot!.toJson(),
    if (lastSyncedAtIso != null) 'lastSyncedAtIso': lastSyncedAtIso,
    'forceSyncNextTick': forceSyncNextTick,
    'recordedMealsToday': recordedMealsToday.toList(),
    'nativePlans': nativePlans.map((plan) => plan.toJson()).toList(),
    if (nativeScheduleSyncedAtIso != null)
      'nativeScheduleSyncedAtIso': nativeScheduleSyncedAtIso,
    if (nativeScheduleOutlineVersion != null)
      'nativeScheduleOutlineVersion': nativeScheduleOutlineVersion,
  };
}

String? _nullableString(Object? value) {
  if (value == null) return null;
  final text = value.toString().trim();
  return text.isEmpty ? null : text;
}

int _nonNegativeInt(Object? value, int fallback) {
  if (value is num) {
    final v = value.toInt();
    return v >= 0 ? v : fallback;
  }
  return fallback;
}

int? _intOrNull(Object? value) {
  if (value is num) return value.toInt();
  return null;
}

double? _doubleOrNull(Object? value) {
  if (value is num) return value.toDouble();
  return null;
}

List<int> _positiveIntList(Object? raw) {
  if (raw is! List) return const [];
  final out = <int>[];
  for (final item in raw) {
    if (item is num) {
      final v = item.toInt();
      if (v > 0) out.add(v);
    }
  }
  return out;
}

List<String> _stringList(Object? raw) {
  if (raw is! List) return const [];
  return raw
      .map((e) => e?.toString().trim() ?? '')
      .where((s) => s.isNotEmpty)
      .toList();
}

List<String>? _stringListOrNull(Object? raw) {
  if (raw is! List) return null;
  final list = _stringList(raw);
  return list.isEmpty ? null : list;
}

List<T> _mapList<T>(Object? raw, T Function(Map<String, dynamic>) builder) {
  if (raw is! List) return const [];
  final out = <T>[];
  for (final item in raw) {
    if (item is Map<String, dynamic>) {
      out.add(builder(item));
    } else if (item is Map) {
      out.add(builder(Map<String, dynamic>.from(item)));
    }
  }
  return out;
}
