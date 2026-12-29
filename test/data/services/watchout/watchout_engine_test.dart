import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:memex/agent/mcp/mcp_protocol.dart';
import 'package:memex/data/services/i_mcp_service.dart';
import 'package:memex/data/services/watchout/watchout_companion_service.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/data/services/watchout/watchout_engine.dart';
import 'package:memex/data/services/watchout/watchout_models.dart';
import 'package:memex/data/services/watchout/watchout_native_scheduler.dart';
import 'package:memex/data/services/watchout/watchout_store.dart';

class _McpCallRecord {
  const _McpCallRecord(this.tool, this.arguments);

  final String tool;
  final Map<String, dynamic>? arguments;
}

class _FakeMcpService implements IMcpQueryService {
  bool connected = true;
  bool throwOnCall = false;
  final List<_McpCallRecord> calls = [];
  final Map<String, FutureOr<McpToolCallResult> Function(Map<String, dynamic>?)>
      handlers = {};

  @override
  bool get isConnected => connected;

  @override
  String? get lastError => connected ? null : 'offline';

  @override
  Future<void> ensureConnected() async {}

  @override
  Future<McpToolCallResult> callTool(
    String name, {
    Map<String, dynamic>? arguments,
  }) async {
    calls.add(_McpCallRecord(name, arguments));
    if (throwOnCall) {
      throw const SocketException('simulated offline');
    }
    final handler = handlers[name];
    if (handler != null) {
      return await handler(arguments);
    }
    return const McpToolCallResult(
      content: [McpContentItem(type: 'text', text: '{}')],
    );
  }
}

class _FakePlatformPort implements WatchoutPlatformPort {
  bool usageGranted = true;
  bool openSettingsCalled = false;
  List<WatchoutForegroundPackageHit> recentHits = const [];
  final List<Set<String>> queriedWhitelists = [];

  @override
  Future<void> abandonDuckFocus() async {}

  @override
  Future<bool> acquireDuckFocus() async => true;

  @override
  Future<WatchoutAudioOutputState> getAudioOutputState() async {
    return const WatchoutAudioOutputState(
      wiredHeadsetConnected: false,
      bluetoothHeadsetConnected: false,
    );
  }

  @override
  Future<bool> isUsageAccessGranted() async => usageGranted;

  @override
  Future<bool> openUsageAccessSettings() async {
    openSettingsCalled = true;
    return true;
  }

  @override
  Future<List<WatchoutForegroundPackageHit>> queryRecentForegroundPackages({
    required int startMs,
    required int endMs,
    required Set<String> whitelistPackages,
  }) async {
    queriedWhitelists.add(whitelistPackages);
    return recentHits
        .where((hit) => whitelistPackages.contains(hit.packageName))
        .toList();
  }
}

class _DeliveredCall {
  const _DeliveredCall({
    required this.request,
    required this.placeMode,
    required this.disturbMode,
    required this.sequenceOrder,
  });

  final WatchoutNudgeRequest request;
  final WatchoutPlaceMode placeMode;
  final WatchoutDisturbMode disturbMode;
  final int sequenceOrder;
}

class _FakeDeliveryPort implements WatchoutDeliveryPort {
  _FakeDeliveryPort({required this.clock, this.eventOrder});

  final DateTime Function() clock;
  final List<String>? eventOrder;
  final List<_DeliveredCall> deliveries = [];
  WatchoutDeliveryChannel nextChannel = WatchoutDeliveryChannel.silentNotification;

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
    eventOrder?.add('deliver:${request.id}');
    final channel = request.escalateToCall
        ? WatchoutDeliveryChannel.incomingCall
        : nextChannel;
    deliveries.add(
      _DeliveredCall(
        request: request,
        placeMode: placeMode,
        disturbMode: disturbMode,
        sequenceOrder: deliveries.length,
      ),
    );
    return WatchoutDeliveryReceipt(
      requestId: request.id,
      channel: channel,
      deliveredAt: clock(),
    );
  }
}

McpToolCallResult _jsonResult(Map<String, dynamic> data) {
  return McpToolCallResult(
    content: [McpContentItem(type: 'text', text: jsonEncode(data))],
  );
}

void main() {
  const engine = WatchoutEngine();

  group('WatchoutModels JSON & time helpers', () {
    test('parses watchout_today JSON with anchors, rules, items, caps, lessons', () {
      final snapshot = WatchoutTodaySnapshot.fromJson({
        'date': '2026-12-13',
        'weekday': 'sun',
        'today': '2026-12-13',
        'wake_at': '09:00',
        'anchors': {
          'W': {'time': '09:00', 'source': 'wake'},
          'N': {'time': '13:00', 'source': 'schedule'},
          'B': {'time': '23:30', 'source': 'fixed'},
        },
        'mode': {
          'current': 'quiet',
          'until': '2026-12-13T15:00:00+08:00',
          'note': '开会中',
        },
        'outline_loaded': true,
        'outline_items': [
          {
            'id': 'morning_stretch',
            'title': '晨间拉伸',
            'tier': 'B',
            'time': '09:15',
            'window_end': '10:00',
            'due_state': 'due',
            'category': 'routine',
            'absence_check': null,
            'sub_items': ['肩绕环 10 次'],
            'notes': '轻柔活动',
          },
        ],
        'rules': [
          {
            'id': 'sedentary_timer',
            'kind': 'timer',
            'title': '久坐起身',
            'every': '40m',
            'tier': 'C',
          },
        ],
        'items': [
          {
            'id': 'wo_abc123',
            'title': '确认寄件单号',
            'tier': 'A',
            'status': 'pending',
            'due_at': '2026-12-13T14:00:00+08:00',
            'due_state': 'upcoming',
            'trigger_event': '到前台时',
          },
        ],
        'caps': {
          'daily_proactive': 10,
          'day_calls': 2,
          'night_calls': 3,
        },
        'active_lessons': [
          {
            'id': 'ls_shop01',
            'trigger': '打开购物App',
            'advice': '打开购物App核对收货地址',
            'app_packages': ['com.example.shop'],
            'cooldown_minutes': 720,
            'time': 'W+30m',
            'resolved_time': '09:30',
            'days': ['sun'],
            'applies_today': true,
          },
        ],
      });

      expect(snapshot.date, '2026-12-13');
      expect(snapshot.anchors['W']?.time, '09:00');
      expect(snapshot.mode.current, WatchoutDisturbMode.quiet);
      expect(snapshot.outlineItems.single.subItems, ['肩绕环 10 次']);
      expect(snapshot.rules.single.intervalMinutes, 40);
      expect(snapshot.items.single.triggerEvent, '到前台时');
      expect(snapshot.caps.dailyProactive, 10);
      expect(snapshot.caps.dayCalls, 2);
      expect(snapshot.caps.nightCalls, 3);
      expect(snapshot.activeLessons.single.appPackages, ['com.example.shop']);
      expect(snapshot.activeLessons.single.resolvedTime, '09:30');
    });

    test('default WatchoutLocalState uses outing placeMode & dailyCallCap 3', () {
      final state = WatchoutLocalState.initial();
      expect(state.enabled, isTrue);
      expect(state.placeMode, WatchoutPlaceMode.outing);
      expect(state.packageTriggerEnabled, isTrue);
      expect(state.dailyCallCap, 3);
    });
  });

  group('04:00 cross-midnight diary day boundary', () {
    test('01:30 belongs to previous diary day and 04:05 resets daily counters', () {
      const snapPrev = WatchoutTodaySnapshot(
        date: '2026-12-12',
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'late_lights_out',
            title: '夜间按时关灯休息',
            tier: WatchoutTier.b,
            time: '01:00',
            dueState: 'upcoming',
          ),
        ],
      );

      // 2026-12-13 01:30 -> still diary day 2026-12-12, 01:00 item is due!
      final at0130 = DateTime(2026, 12, 13, 1, 30);
      final state0130 = WatchoutLocalState.initial().copyWith(
        diaryDate: '2026-12-12',
        callsUsedToday: 2,
        nightCallsUsedToday: 2,
        proactiveCountToday: 5,
        sedentaryAnchorMs: DateTime(2026, 12, 12, 22, 0).millisecondsSinceEpoch,
        lessonLastTriggeredAtMs: const {'ls_shop01': 123456},
      );

      final res0130 = engine.evaluate(
        state: state0130,
        snapshot: snapPrev,
        now: at0130,
      );
      expect(res0130.diaryDate, '2026-12-12');
      expect(res0130.requests, hasLength(1));
      expect(res0130.requests.single.itemId, 'late_lights_out');
      expect(res0130.nextState.callsUsedToday, 2);
      expect(res0130.nextState.proactiveCountToday, 6);

      // 03:59 -> still 2026-12-12
      expect(watchoutDiaryDateOf(DateTime(2026, 12, 13, 3, 59)), '2026-12-12');

      // 2026-12-13 04:05 -> rolls over to 2026-12-13 and resets daily counters,
      // while keeping cross-day lessonLastTriggeredAtMs & user preferences.
      const snapNext = WatchoutTodaySnapshot(
        date: '2026-12-13',
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'morning_stretch',
            title: '晨间拉伸',
            tier: WatchoutTier.b,
            time: '08:30',
            dueState: 'upcoming',
          ),
        ],
      );
      final res0405 = engine.evaluate(
        state: res0130.nextState,
        snapshot: snapNext,
        now: DateTime(2026, 12, 13, 4, 5),
      );
      expect(res0405.diaryDate, '2026-12-13');
      expect(res0405.requests, isEmpty);
      expect(res0405.nextState.callsUsedToday, 0);
      expect(res0405.nextState.dayCallsUsedToday, 0);
      expect(res0405.nextState.nightCallsUsedToday, 0);
      expect(res0405.nextState.proactiveCountToday, 0);
      expect(res0405.nextState.itemDeliveries, isEmpty);
      expect(res0405.nextState.sedentaryAnchorMs, isNull);
      expect(res0405.nextState.lessonLastTriggeredAtMs['ls_shop01'], 123456);
    });
  });

  group('Tier A / B / C escalation & call caps', () {
    test('Tier A escalates 1 -> 2 (+18m) -> call (+18m) and respects daily/day/night caps', () {
      var now = DateTime(2026, 12, 13, 14, 0); // Daytime (< 22:30)
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        caps: WatchoutCapsSnapshot(
          dailyProactive: 12,
          dayCalls: 1,
          nightCalls: 4,
        ),
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'a1',
            title: '下午重要待办确认',
            tier: WatchoutTier.a,
            time: '14:00',
            dueState: 'due',
          ),
        ],
      );

      // 1st attempt at 14:00
      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: now,
      );
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isFalse);
      expect(res.requests.single.allowQuickActions, isTrue);

      // 17m later -> too early
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: now.add(const Duration(minutes: 17)),
      );
      expect(res.requests, isEmpty);

      // 18m later -> 2nd attempt (still text/voice, not call)
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: now);
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isFalse);

      // Another 18m later -> 3rd attempt escalates to call!
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: now);
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isTrue);
      expect(res.requests.single.callBriefPurpose, isNotEmpty);
      expect(res.nextState.callsUsedToday, 1);
      expect(res.nextState.dayCallsUsedToday, 1);

      // No 4th attempt after call escalation
      now = now.add(const Duration(minutes: 25));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: now);
      expect(res.requests, isEmpty);

      // Second daytime Tier A item hits day_calls=1 cap -> downgrades to normal nudge
      const snap2 = WatchoutTodaySnapshot(
        date: '2026-12-13',
        caps: WatchoutCapsSnapshot(
          dailyProactive: 12,
          dayCalls: 1,
          nightCalls: 4,
        ),
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'a2',
            title: '傍晚重要打卡',
            tier: WatchoutTier.a,
            time: '15:00',
            dueState: 'due',
          ),
        ],
      );
      now = DateTime(2026, 12, 13, 15, 0);
      res = engine.evaluate(state: res.nextState, snapshot: snap2, now: now);
      expect(res.requests, hasLength(1));
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: snap2, now: now);
      expect(res.requests, hasLength(1));
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: snap2, now: now);
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isFalse);
      expect(res.nextState.callsUsedToday, 1);

      // At night (22:40), night_calls=4 allows calls up to dailyCallCap=3!
      final nightState = res.nextState.copyWith(dailyCallCap: 2);
      const nightSnap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        caps: WatchoutCapsSnapshot(
          dailyProactive: 12,
          dayCalls: 1,
          nightCalls: 4,
        ),
        items: [
          WatchoutTempItemSnapshot(
            id: 'wo_night_a',
            title: '睡前整理背包',
            tier: WatchoutTier.a,
            status: 'pending',
            dueState: 'due',
          ),
        ],
      );
      now = DateTime(2026, 12, 13, 22, 40);
      res = engine.evaluate(state: nightState, snapshot: nightSnap, now: now);
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: nightSnap, now: now);
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: nightSnap, now: now);
      expect(res.requests.single.escalateToCall, isTrue);
      expect(res.nextState.callsUsedToday, 2);
      expect(res.nextState.nightCallsUsedToday, 1);

      // Next night item exceeds dailyCallCap=2 -> downgraded to normal reminder
      const nightSnap2 = WatchoutTodaySnapshot(
        date: '2026-12-13',
        caps: WatchoutCapsSnapshot(
          dailyProactive: 12,
          dayCalls: 1,
          nightCalls: 4,
        ),
        items: [
          WatchoutTempItemSnapshot(
            id: 'wo_night_a2',
            title: '关闭阳台窗户',
            tier: WatchoutTier.a,
            status: 'pending',
            dueState: 'due',
          ),
        ],
      );
      now = now.add(const Duration(minutes: 5));
      res = engine.evaluate(state: res.nextState, snapshot: nightSnap2, now: now);
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: nightSnap2, now: now);
      now = now.add(const Duration(minutes: 18));
      res = engine.evaluate(state: res.nextState, snapshot: nightSnap2, now: now);
      expect(res.requests.single.escalateToCall, isFalse);
      expect(res.nextState.callsUsedToday, 2);
    });

    test('Tier B reminds at most 2 times (20m gap) and never escalates to call', () {
      var now = DateTime(2026, 12, 13, 10, 0);
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'b_stretch',
            title: '晨间拉伸',
            tier: WatchoutTier.b,
            time: '10:00',
            dueState: 'due',
          ),
        ],
      );

      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: now,
      );
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isFalse);

      // 19m -> silent
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: now.add(const Duration(minutes: 19)),
      );
      expect(res.requests, isEmpty);

      // 20m -> 2nd nudge
      now = now.add(const Duration(minutes: 20));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: now);
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isFalse);

      // Another 30m -> silent forever today
      now = now.add(const Duration(minutes: 30));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: now);
      expect(res.requests, isEmpty);
    });

    test('Tier C fires once and scheduled periodic lessons respect applies_today & resolved_time', () {
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'c_water',
            title: '下午补水',
            tier: WatchoutTier.c,
            time: '15:00',
            dueState: 'due',
          ),
        ],
        activeLessons: [
          WatchoutLessonSnapshot(
            id: 'ls_checkin',
            trigger: '每日早间签到',
            advice: '记得点一下签到领积分',
            time: '09:20',
            resolvedTime: '09:20',
            appliesToday: true,
          ),
          WatchoutLessonSnapshot(
            id: 'ls_weekday_only',
            trigger: '工作日午间通知',
            advice: '检查工作日日程',
            time: '12:00',
            resolvedTime: '12:00',
            appliesToday: false,
          ),
        ],
      );

      var now = DateTime(2026, 12, 13, 15, 5);
      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: now,
      );
      expect(res.requests, hasLength(2));
      final outlineReq =
          res.requests.firstWhere((r) => r.itemId == 'c_water');
      expect(outlineReq.allowQuickActions, isTrue);
      final lessonReq =
          res.requests.firstWhere((r) => r.title == '每日早间签到');
      expect(lessonReq.allowQuickActions, isFalse);
      expect(lessonReq.itemId, isNull);

      // Re-evaluating again produces 0 nudges
      now = now.add(const Duration(minutes: 30));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: now);
      expect(res.requests, isEmpty);
    });
  });

  group('Absence check, sedentary timer & package whitelist triggers', () {
    test('dietary absence_check skips when meal recorded and nudges when missing', () {
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'lunch_record',
            title: '午饭记录',
            tier: WatchoutTier.b,
            time: '12:00',
            windowEnd: '13:30',
            category: 'meal',
            absenceCheck: 'food_lunch',
            dueState: 'due',
          ),
        ],
      );

      final now = DateTime(2026, 12, 13, 12, 30);
      // Recorded lunch -> satisfied, no reminder
      final satisfied = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: now,
        recordedMeals: const {'lunch'},
      );
      expect(satisfied.requests, isEmpty);

      // Food day payload parsing ignores voided entries
      final parsedMeals = parseRecordedMealsFromFoodDay({
        'entries': [
          {
            'data': {'meal': 'breakfast', 'voided': false},
          },
          {
            'data': {'meal': 'lunch', 'voided': true},
          },
        ],
      });
      expect(parsedMeals, {'breakfast'});

      // Missing lunch -> triggers reminder
      final missed = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: now,
        recordedMeals: parsedMeals,
      );
      expect(missed.requests, hasLength(1));
      expect(missed.requests.single.itemId, 'lunch_record');
    });

    test('sedentary 40m timer initializes in awake window, fires every 40m, and skips outside window', () {
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        rules: [
          WatchoutRuleSnapshot(
            id: 'sedentary_rule',
            kind: 'timer',
            title: '久坐起身',
            intervalMinutes: 40,
            every: '40m',
            tier: WatchoutTier.c,
          ),
        ],
      );

      // 08:00 (before 08:30) -> does not initialize or fire
      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: DateTime(2026, 12, 13, 8, 0),
      );
      expect(res.requests, isEmpty);
      expect(res.nextState.sedentaryAnchorMs, isNull);

      // 09:00 -> initializes anchor, no nudge yet
      final t0 = DateTime(2026, 12, 13, 9, 0);
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: t0);
      expect(res.requests, isEmpty);
      expect(res.nextState.sedentaryAnchorMs, t0.millisecondsSinceEpoch);

      // 09:39 -> not yet
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: t0.add(const Duration(minutes: 39)),
      );
      expect(res.requests, isEmpty);

      // 09:40 -> fires 1 Tier C nudge and advances anchor
      final t1 = t0.add(const Duration(minutes: 40));
      res = engine.evaluate(state: res.nextState, snapshot: snap, now: t1);
      expect(res.requests, hasLength(1));
      expect(res.requests.single.tier, WatchoutTier.c);
      expect(res.requests.single.allowQuickActions, isFalse);
      expect(res.nextState.sedentaryAnchorMs, t1.millisecondsSinceEpoch);
    });

    test('package whitelist triggers once and enforces 12h cooldown', () {
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        activeLessons: [
          WatchoutLessonSnapshot(
            id: 'ls_shop01',
            trigger: '打开购物App',
            advice: '打开购物App核对收货地址',
            appPackages: ['com.example.shop'],
            cooldownMinutes: 720,
          ),
        ],
      );

      final t0 = DateTime(2026, 12, 13, 10, 0);
      final hit0 = [
        WatchoutForegroundPackageHit(
          packageName: 'com.example.shop',
          resumedAtMs: t0.millisecondsSinceEpoch,
        ),
      ];

      // 1st hit -> fires
      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: t0,
        recentPackageHits: hit0,
      );
      expect(res.requests, hasLength(1));
      expect(res.requests.single.spokenText, '打开购物App核对收货地址');
      expect(res.requests.single.allowQuickActions, isFalse);

      // 11h59m later -> blocked by 720m cooldown
      final tBefore = t0.add(const Duration(hours: 11, minutes: 59));
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: tBefore,
        recentPackageHits: [
          WatchoutForegroundPackageHit(
            packageName: 'com.example.shop',
            resumedAtMs: tBefore.millisecondsSinceEpoch,
          ),
        ],
      );
      expect(res.requests, isEmpty);

      // 12h00m later -> triggers again
      final tAfter = t0.add(const Duration(hours: 12));
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: tAfter,
        recentPackageHits: [
          WatchoutForegroundPackageHit(
            packageName: 'com.example.shop',
            resumedAtMs: tAfter.millisecondsSinceEpoch,
          ),
        ],
      );
      expect(res.requests, hasLength(1));
    });
  });

  group('Quiet / Sleep modes & quiet recovery summary merge', () {
    test('quiet suppresses and queues A/B items, then merges remaining items on expiry', () {
      final quietUntil = DateTime(2026, 12, 13, 14, 30);
      final quietSnap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        mode: WatchoutModeSnapshot(
          current: WatchoutDisturbMode.quiet,
          untilIso: quietUntil.toIso8601String(),
        ),
        outlineItems: const [
          WatchoutOutlineItemSnapshot(
            id: 'item_a',
            title: '签署行程确认单',
            tier: WatchoutTier.a,
            time: '14:05',
            dueState: 'upcoming',
          ),
          WatchoutOutlineItemSnapshot(
            id: 'item_b',
            title: '午饭记录',
            tier: WatchoutTier.b,
            time: '14:10',
            dueState: 'upcoming',
          ),
          WatchoutOutlineItemSnapshot(
            id: 'item_c',
            title: '站起来伸展',
            tier: WatchoutTier.c,
            time: '14:12',
            dueState: 'upcoming',
          ),
        ],
        items: const [
          WatchoutTempItemSnapshot(
            id: 'wo_temp_b',
            title: '回复快递驿站短信',
            tier: WatchoutTier.b,
            status: 'pending',
            dueState: 'due',
          ),
        ],
      );

      // During quiet at 14:15: 0 requests, A/B items queued (C excluded)
      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: quietSnap,
        now: DateTime(2026, 12, 13, 14, 15),
      );
      expect(res.requests, isEmpty);
      expect(
        res.nextState.queuedDuringQuiet.map((e) => e.id).toList(),
        containsAll(['item_a', 'item_b', 'wo_temp_b']),
      );
      expect(
        res.nextState.queuedDuringQuiet.any((e) => e.id == 'item_c'),
        isFalse,
      );

      // Re-evaluating during quiet does not duplicate queued items
      res = engine.evaluate(
        state: res.nextState,
        snapshot: quietSnap,
        now: DateTime(2026, 12, 13, 14, 20),
      );
      expect(res.nextState.queuedDuringQuiet, hasLength(3));

      // Mark item_b done before quiet ends
      final afterDoneSnap = quietSnap.copyWith(
        outlineItems: quietSnap.outlineItems
            .map((e) => e.id == 'item_b'
                ? e.copyWith(status: 'done', dueState: 'done')
                : e)
            .toList(),
      );

      // At 14:35 quiet `until` (14:30) expired -> auto-recovers to normal and emits 1 merged summary!
      res = engine.evaluate(
        state: res.nextState,
        snapshot: afterDoneSnap,
        now: DateTime(2026, 12, 13, 14, 35),
      );
      expect(res.effectiveDisturbMode, WatchoutDisturbMode.normal);
      expect(res.nextState.queuedDuringQuiet, isEmpty);
      expect(res.requests, hasLength(1));
      expect(res.requests.single.escalateToCall, isFalse);
      expect(res.requests.single.spokenText, contains('2 件事'));
      expect(res.requests.single.spokenText, contains('签署行程确认单'));
      expect(res.requests.single.spokenText, contains('回复快递驿站短信'));
      expect(res.requests.single.spokenText, isNot(contains('午饭记录')));
    });

    test('sleep mode suppresses everything without queuing', () {
      const sleepSnap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        mode: WatchoutModeSnapshot(current: WatchoutDisturbMode.sleep),
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'item_a',
            title: '重要确认',
            tier: WatchoutTier.a,
            time: '23:30',
            dueState: 'due',
          ),
        ],
      );

      final res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: sleepSnap,
        now: DateTime(2026, 12, 13, 23, 35),
      );
      expect(res.requests, isEmpty);
      expect(res.nextState.queuedDuringQuiet, isEmpty);
    });
  });

  group('WatchoutStore atomic persistence & corruption fallback', () {
    test('writes atomically via .tmp + rename, shares across instances, and recovers from corruption', () async {
      final tempDir = await Directory.systemTemp.createTemp('watchout_store_');
      addTearDown(() => tempDir.delete(recursive: true));

      final writerStore = WatchoutStore(directory: tempDir);
      final readerStore = WatchoutStore(directory: tempDir);

      // Missing file falls back to defaults
      final empty = await readerStore.read('u1');
      expect(empty.enabled, isTrue);
      expect(empty.placeMode, WatchoutPlaceMode.outing);

      // Atomic write + cross-instance read
      final saved = empty.copyWith(
        placeMode: WatchoutPlaceMode.home,
        dailyCallCap: 5,
        diaryDate: '2026-12-13',
        callsUsedToday: 2,
      );
      await writerStore.write('u1', saved);

      final files = await tempDir.list().toList();
      expect(files.where((f) => f.path.endsWith('.tmp')), isEmpty);

      final loaded = await readerStore.read('u1');
      expect(loaded.placeMode, WatchoutPlaceMode.home);
      expect(loaded.dailyCallCap, 5);
      expect(loaded.callsUsedToday, 2);

      // Corrupted JSON falls back cleanly without throwing
      final stateFile = writerStore.resolveStateFile('u1')!;
      await stateFile.writeAsString('{corrupted json');
      final fallback = await readerStore.read('u1');
      expect(fallback.enabled, isTrue);
      expect(fallback.placeMode, WatchoutPlaceMode.outing);
    });
  });

  group('WatchoutCompanionService end-to-end', () {
    test('tick syncs MCP, skips food_day when lunch recorded, escalates A-tier with set_call_brief before deliver, and handles actions & voice hook', () async {
      final tempDir = await Directory.systemTemp.createTemp('watchout_svc_');
      addTearDown(() => tempDir.delete(recursive: true));

      var now = DateTime(2026, 12, 13, 12, 10);
      final events = <String>[];
      final mcp = _FakeMcpService();
      final platform = _FakePlatformPort();
      final delivery = _FakeDeliveryPort(
        clock: () => now,
        eventOrder: events,
      );
      final store = WatchoutStore(directory: tempDir);

      var itemADone = false;

      mcp.handlers['watchout_today'] = (_) => _jsonResult({
            'date': '2026-12-13',
            'weekday': 'sun',
            'mode': {'current': 'normal'},
            'outline_loaded': true,
            'outline_items': [
              {
                'id': 'lunch_check',
                'title': '午饭记录',
                'tier': 'B',
                'time': '12:00',
                'window_end': '13:30',
                'category': 'meal',
                'absence_check': 'food_lunch',
                'status': 'pending',
                'due_state': 'due',
              },
              {
                'id': 'a_important',
                'title': '重要外出确认',
                'tier': 'A',
                'time': '12:00',
                'status': itemADone ? 'done' : 'pending',
                'due_state': itemADone ? 'done' : 'due',
              },
            ],
            'rules': [
              {
                'id': 'sedentary_rule',
                'kind': 'timer',
                'title': '久坐起身',
                'every': '40m',
                'tier': 'C',
              },
            ],
            'items': const [],
            'active_lessons': [
              {
                'id': 'ls_shop01',
                'trigger': '打开购物App',
                'advice': '打开购物App核对收货地址',
                'app_packages': ['com.example.shop'],
                'cooldown_minutes': 720,
                'applies_today': true,
              },
            ],
          });

      mcp.handlers['food_day'] = (_) => _jsonResult({
            'date': '2026-12-13',
            'entries': const [
              {
                'data': {'meal': 'lunch', 'voided': false},
              },
            ],
          });

      mcp.handlers['watchout_lesson'] = (args) {
        events.add('mcp:${args?['action']}');
        return _jsonResult({'recorded': true});
      };

      mcp.handlers['watchout_item'] = (args) {
        if (args?['action'] == 'done' && args?['id'] == 'a_important') {
          itemADone = true;
        }
        return _jsonResult({
          'recorded': true,
          if (args?['action'] == 'snooze')
            'item': {
              'id': args?['id'],
              'snooze_until': now.add(const Duration(minutes: 20)).toIso8601String(),
            },
        });
      };

      final service = WatchoutCompanionService(
        mcpService: mcp,
        platformPort: platform,
        deliveryPort: delivery,
        store: store,
        now: () => now,
        activeUserId: 'test_user',
      );

      // Tick 1 at 12:10: lunch_check skipped (recorded!), a_important attempt 1 delivered,
      // sedentary anchor initialized at 12:10.
      await service.tick('test_user');
      expect(delivery.deliveries, hasLength(1));
      expect(delivery.deliveries.single.request.itemId, 'a_important');
      expect(delivery.deliveries.single.request.escalateToCall, isFalse);

      // Tick 2 at 12:28 (+18m): a_important attempt 2
      now = now.add(const Duration(minutes: 18));
      await service.tick('test_user');
      expect(delivery.deliveries, hasLength(2));
      expect(delivery.deliveries.last.request.escalateToCall, isFalse);

      // Tick 3 at 12:46 (+18m): a_important attempt 3 -> call escalation!
      // Verify set_call_brief is called BEFORE deliveryPort.deliver!
      now = now.add(const Duration(minutes: 18));
      await service.tick('test_user');
      expect(delivery.deliveries, hasLength(3));
      expect(delivery.deliveries.last.request.escalateToCall, isTrue);
      final briefIdx = events.indexOf('mcp:set_call_brief');
      final deliverIdx = events.indexOf('deliver:2026-12-13:a_important:3');
      expect(briefIdx, greaterThanOrEqualTo(0));
      expect(deliverIdx, greaterThan(briefIdx));

      // Verify set_call_brief arguments
      final briefCall = mcp.calls.lastWhere((c) => c.tool == 'watchout_lesson');
      expect(briefCall.arguments?['action'], 'set_call_brief');
      expect(briefCall.arguments?['target_frontend'], 'here_i_am_app');
      expect(briefCall.arguments?['ttl_minutes'], 10);

      // Verify runtime voice hook resets sedentary anchor and sets forceSyncNextTick
      now = now.add(const Duration(minutes: 2)); // 12:48 (38m after 12:10)
      await WatchoutRuntimeHooks.notifyVoiceInteraction(
        userUtterance: '我刚站起来走了一会儿',
        assistantReply: '好呀，那计时重新开始',
      );
      final afterVoice = await store.read('test_user');
      expect(afterVoice.sedentaryAnchorMs, now.millisecondsSinceEpoch);
      expect(afterVoice.forceSyncNextTick, isTrue);

      // 5 minutes later (12:53): 43m since 12:10, ONLY 5m since voice reset -> sedentary does NOT fire!
      // Also test offline fallback (MCP throws, tick doesn't crash!).
      mcp.throwOnCall = true;
      now = now.add(const Duration(minutes: 5));
      await service.tick('test_user');
      expect(delivery.deliveries, hasLength(3));

      // 35 minutes later (13:28, 40m after voice reset 12:48): sedentary fires offline!
      now = now.add(const Duration(minutes: 35));
      await service.tick('test_user');
      expect(delivery.deliveries, hasLength(4));
      expect(delivery.deliveries.last.request.title, '久坐起身');

      // Test notification action: snooze20m & done
      mcp.throwOnCall = false;
      await service.handleNotificationAction(
        const WatchoutNotificationActionEvent(
          itemId: 'a_important',
          action: WatchoutNotificationActionKind.done,
        ),
        userId: 'test_user',
      );
      final doneCall = mcp.calls.lastWhere((c) => c.tool == 'watchout_item');
      expect(doneCall.arguments, {'action': 'done', 'id': 'a_important'});

      final snapshot = await service.loadSnapshot();
      expect(snapshot.callsUsedToday, 1);
      expect(snapshot.dailyCallCap, 3);
      expect(snapshot.placeMode, WatchoutPlaceMode.outing);
      expect(snapshot.recentLogs, hasLength(4));
      expect(
        snapshot.outlineRows
            .firstWhere((r) => r.id == 'a_important')
            .dueState,
        'done',
      );

      // Test settings controller methods
      await service.setPlaceMode(WatchoutPlaceMode.home);
      await service.setDailyCallCap(4);
      await service.setPackageTriggerEnabled(false);
      await service.setDisturbMode(
        WatchoutDisturbMode.quiet,
        durationMinutes: 30,
      );
      await service.openUsageAccessSettings();
      expect(platform.openSettingsCalled, isTrue);

      final updatedSnapshot = await service.loadSnapshot();
      expect(updatedSnapshot.placeMode, WatchoutPlaceMode.home);
      expect(updatedSnapshot.dailyCallCap, 4);
      expect(updatedSnapshot.packageTriggerEnabled, isFalse);
      expect(updatedSnapshot.disturbMode, WatchoutDisturbMode.quiet);

      // Snooze notification action writes snooze 20m to MCP and local state
      await service.handleNotificationAction(
        const WatchoutNotificationActionEvent(
          itemId: 'lunch_check',
          action: WatchoutNotificationActionKind.snooze20m,
        ),
        userId: 'test_user',
      );
      final snoozeCall = mcp.calls.lastWhere((c) => c.tool == 'watchout_item');
      expect(snoozeCall.arguments, {
        'action': 'snooze',
        'id': 'lunch_check',
        'minutes': 20,
      });
    });

    test('tick re-entrancy lock skips overlapping concurrent runs', () async {
      final tempDir = await Directory.systemTemp.createTemp('watchout_lock_');
      addTearDown(() => tempDir.delete(recursive: true));

      final mcp = _FakeMcpService();
      final started = Completer<void>();
      final gate = Completer<void>();
      var fetchCount = 0;

      mcp.handlers['watchout_today'] = (_) async {
        fetchCount++;
        if (!started.isCompleted) started.complete();
        await gate.future;
        return _jsonResult({
          'date': '2026-12-13',
          'mode': {'current': 'normal'},
          'outline_items': const [],
          'items': const [],
        });
      };

      final service = WatchoutCompanionService(
        mcpService: mcp,
        store: WatchoutStore(directory: tempDir),
        now: () => DateTime(2026, 12, 13, 10, 0),
        activeUserId: 'u1',
      );

      final first = service.tick('u1');
      await started.future;
      final second = service.tick('u1');
      await second;
      gate.complete();
      await first;

      // The first tick also fetches the native-schedule horizon once. The
      // overlapping second tick must not add another eight requests.
      expect(fetchCount, watchoutNativeScheduleHorizonDays);
    });

    test('enforces daily_proactive cap, recentLogs cap 30, packageTriggerEnabled false, and snooze20m wake', () async {
      // daily_proactive cap = 2 limits outbound nudges in one evaluation
      const cappedSnap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        caps: WatchoutCapsSnapshot(
          dailyProactive: 2,
          dayCalls: 1,
          nightCalls: 4,
        ),
        outlineItems: [
          WatchoutOutlineItemSnapshot(
            id: 'i1',
            title: '事项一',
            tier: WatchoutTier.a,
            time: '09:00',
            dueState: 'due',
          ),
          WatchoutOutlineItemSnapshot(
            id: 'i2',
            title: '事项二',
            tier: WatchoutTier.b,
            time: '09:00',
            dueState: 'due',
          ),
          WatchoutOutlineItemSnapshot(
            id: 'i3',
            title: '事项三',
            tier: WatchoutTier.c,
            time: '09:00',
            dueState: 'due',
          ),
        ],
      );
      final cappedRes = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: cappedSnap,
        now: DateTime(2026, 12, 13, 9, 5),
      );
      expect(cappedRes.requests, hasLength(2));
      expect(cappedRes.requests.map((r) => r.itemId), ['i1', 'i2']);
      expect(cappedRes.nextState.proactiveCountToday, 2);

      // packageTriggerEnabled=false suppresses package hits
      const pkgSnap = WatchoutTodaySnapshot(
        date: '2026-12-13',
        activeLessons: [
          WatchoutLessonSnapshot(
            id: 'ls_shop01',
            trigger: '打开购物App',
            advice: '核对收货地址',
            appPackages: ['com.example.shop'],
          ),
        ],
      );
      final now = DateTime(2026, 12, 13, 11, 0);
      final pkgDisabledRes = engine.evaluate(
        state: WatchoutLocalState.initial().copyWith(
          packageTriggerEnabled: false,
        ),
        snapshot: pkgSnap,
        now: now,
        recentPackageHits: [
          WatchoutForegroundPackageHit(
            packageName: 'com.example.shop',
            resumedAtMs: now.millisecondsSinceEpoch,
          ),
        ],
      );
      expect(pkgDisabledRes.requests, isEmpty);

      // recentLogs caps at 30 entries (most recent first)
      var logState = WatchoutLocalState.initial();
      for (var i = 0; i < 35; i++) {
        logState = logState.appendLog(
          WatchoutLogEntry(
            id: 'log_$i',
            atIso: '2026-12-13T10:${(i % 60).toString().padLeft(2, '0')}:00',
            title: '记录 $i',
            tier: 'C',
            channel: 'silentNotification',
          ),
        );
      }
      expect(logState.recentLogs, hasLength(30));
      expect(logState.recentLogs.first.id, 'log_34');
      expect(logState.recentLogs.last.id, 'log_5');

      // Service: unrecorded meal triggers, package hit queries UsageStats, snooze20m suppresses for 20m then wakes
      final tempDir = await Directory.systemTemp.createTemp('watchout_snooze_');
      addTearDown(() => tempDir.delete(recursive: true));

      var svcNow = DateTime(2026, 12, 13, 12, 10);
      final mcp = _FakeMcpService();
      final platform = _FakePlatformPort()
        ..recentHits = [
          WatchoutForegroundPackageHit(
            packageName: 'com.example.shop',
            resumedAtMs: svcNow.millisecondsSinceEpoch,
          ),
        ];
      final delivery = _FakeDeliveryPort(clock: () => svcNow);
      var remoteSnoozeUntilIso = '';

      mcp.handlers['watchout_today'] = (_) => _jsonResult({
            'date': '2026-12-13',
            'mode': {'current': 'normal'},
            'outline_items': [
              {
                'id': 'lunch_check',
                'title': '午饭记录',
                'tier': 'B',
                'time': '12:00',
                'window_end': '13:30',
                'absence_check': 'food_lunch',
                'status': remoteSnoozeUntilIso.isNotEmpty ? 'snoozed' : 'pending',
                if (remoteSnoozeUntilIso.isNotEmpty)
                  'snooze_until': remoteSnoozeUntilIso,
                'due_state':
                    remoteSnoozeUntilIso.isNotEmpty ? 'snoozed' : 'due',
              },
            ],
            'active_lessons': const [
              {
                'id': 'ls_shop01',
                'trigger': '打开购物App',
                'advice': '打开购物App核对收货地址',
                'app_packages': ['com.example.shop'],
                'cooldown_minutes': 720,
                'applies_today': true,
              },
            ],
          });
      mcp.handlers['food_day'] = (_) => _jsonResult({
            'date': '2026-12-13',
            'entries': const [],
          });
      mcp.handlers['watchout_item'] = (args) {
        if (args?['action'] == 'snooze') {
          remoteSnoozeUntilIso =
              svcNow.add(const Duration(minutes: 20)).toIso8601String();
          return _jsonResult({
            'recorded': true,
            'item': {'id': args?['id'], 'snooze_until': remoteSnoozeUntilIso},
          });
        }
        return _jsonResult({'recorded': true});
      };

      final service = WatchoutCompanionService(
        mcpService: mcp,
        platformPort: platform,
        deliveryPort: delivery,
        store: WatchoutStore(directory: tempDir),
        now: () => svcNow,
        activeUserId: 'u_snooze',
      );

      await service.tick('u_snooze');
      expect(platform.queriedWhitelists.single, {'com.example.shop'});
      expect(delivery.deliveries, hasLength(2));
      expect(
        delivery.deliveries.map((d) => d.request.title),
        containsAll(['午饭记录', '打开购物App']),
      );

      // Snooze lunch_check for 20m -> silent at +10m, wakes and nudges at +20m
      await service.handleNotificationAction(
        const WatchoutNotificationActionEvent(
          itemId: 'lunch_check',
          action: WatchoutNotificationActionKind.snooze20m,
        ),
        userId: 'u_snooze',
      );
      svcNow = svcNow.add(const Duration(minutes: 10));
      await service.tick('u_snooze');
      expect(delivery.deliveries, hasLength(2));

      svcNow = svcNow.add(const Duration(minutes: 10));
      await service.tick('u_snooze');
      expect(delivery.deliveries, hasLength(3));
      expect(delivery.deliveries.last.request.itemId, 'lunch_check');

      // markItemDone & syncNow
      await service.markItemDone('lunch_check');
      await service.syncNow();
      final doneCalls = mcp.calls
          .where((c) => c.tool == 'watchout_item' && c.arguments?['action'] == 'done');
      expect(doneCalls, isNotEmpty);
    });
  });

  group('Watchout M2.5 models, package burst merge & lesson CRUD', () {
    test('WatchoutLesson parses category/enabled, categoryLabel, friendly app labels & activeWorkout', () {
      final snapshot = WatchoutTodaySnapshot.fromJson({
        'date': '2026-12-15',
        'mode': {'current': 'normal'},
        'active_workout': {
          'session_id': 'wk_01',
          'title': '下肢康复与核心训练',
          'focus_note': '全程注意膝盖微屈，不憋气',
          'progress_summary': '已完成热身，进入第2组臀桥',
          'next_prompt': '做完告诉我，我们换侧卧抬腿',
          'total_steps': 6,
          'completed_steps': 2,
          'current_step_index': 2,
          'current_set': 2,
        },
        'active_lessons': [
          {
            'id': 'ls_blk',
            'trigger': 'XX黄焖鸡',
            'advice': '太咸别再点',
            'category': 'food_blacklist',
            'app_packages': [
              'com.sankuai.meituan',
              'com.sankuai.meituan.takeoutnew',
              'me.ele',
            ],
            'enabled': true,
          },
          {
            'id': 'ls_wht',
            'trigger': 'YY轻食沙拉',
            'advice': '鸡胸肉很嫩可复购',
            'category': 'food_whitelist',
            'app_packages': ['com.wudaokou.hippo', 'com.yaya.zone', 'cn.samsclub.app'],
          },
          {
            'id': 'ls_exp',
            'trigger': '下雨天骑车',
            'advice': '提前放慢车速避开积水',
            'category': 'experience',
            'enabled': false,
          },
          {
            'id': 'ls_sched',
            'trigger': '每日早间签到',
            'advice': '领今日积分',
            'time': '09:20',
          },
          {
            'id': 'ls_ctx',
            'trigger': '逛淘宝',
            'advice': '核对收货地址',
            'app_packages': ['com.taobao.taobao', 'com.tmall.wireless', 'com.jingdong.app.mall', 'com.xunmeng.pinduoduo'],
          },
        ],
      });

      final workout = snapshot.activeWorkout;
      expect(workout, isNotNull);
      expect(workout!.sessionId, 'wk_01');
      expect(workout.title, '下肢康复与核心训练');
      expect(workout.focusNote, '全程注意膝盖微屈，不憋气');
      expect(workout.progressSummary, '已完成热身，进入第2组臀桥');
      expect(workout.nextPrompt, '做完告诉我，我们换侧卧抬腿');
      expect(workout.totalSteps, 6);
      expect(workout.completedSteps, 2);
      expect(workout.currentStepIndex, 2);
      expect(workout.currentSet, 2);
      expect(snapshot.toJson()['active_workout']['session_id'], 'wk_01');

      final lessons = snapshot.activeLessons;
      expect(lessons[0].category, 'food_blacklist');
      expect(lessons[0].categoryLabel, '外卖避雷');
      expect(lessons[0].friendlyAppLabels, ['美团', '饿了么']);
      expect(lessons[1].categoryLabel, '好吃复购');
      expect(lessons[1].friendlyAppLabels, ['盒马', '叮咚买菜', '山姆']);
      expect(lessons[2].categoryLabel, '生活经验');
      expect(lessons[2].enabled, isFalse);
      expect(lessons[3].category, 'reminder');
      expect(lessons[3].categoryLabel, '定时提醒');
      expect(lessons[4].categoryLabel, '情境提醒');
      expect(lessons[4].friendlyAppLabels, ['淘宝', '天猫', '京东', '拼多多']);

      expect(watchoutFriendlyAppLabel('com.dianping.v1'), '大众点评');
      expect(watchoutFriendlyAppLabel('com.eg.android.AlipayGphone'), '支付宝');
      expect(watchoutFriendlyAppLabel('com.tencent.mm'), '微信');
      expect(watchoutFriendlyAppLabel('com.ss.android.lark'), '飞书');
      expect(watchoutFriendlyAppLabel('com.xingin.xhs'), '小红书');
      expect(watchoutFriendlyAppLabel('com.unknown.pkg'), 'com.unknown.pkg');
      expect(lessons[0].toJson()['category'], 'food_blacklist');
      expect(lessons[2].toJson()['enabled'], isFalse);
    });

    test('package burst merge combines 2+ matched lessons into one C-tier decision and updates all cooldowns', () {
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-15',
        activeLessons: [
          WatchoutLesson(
            id: 'ls_1',
            trigger: 'XX黄焖鸡',
            advice: '太咸别再点',
            category: 'food_blacklist',
            appPackages: ['com.sankuai.meituan'],
          ),
          WatchoutLesson(
            id: 'ls_2',
            trigger: 'YY麻辣烫',
            advice: '上次太油了',
            category: 'food_blacklist',
            appPackages: ['com.sankuai.meituan'],
          ),
          WatchoutLesson(
            id: 'ls_3',
            trigger: '点外卖',
            advice: '记得选不需要餐具',
            category: 'reminder',
            appPackages: ['com.sankuai.meituan'],
          ),
          WatchoutLesson(
            id: 'ls_disabled',
            trigger: '停用测试',
            advice: '不应该触发',
            category: 'food_blacklist',
            appPackages: ['com.sankuai.meituan'],
            enabled: false,
          ),
        ],
      );

      final now = DateTime(2026, 12, 15, 12, 0);
      final hits = [
        WatchoutForegroundPackageHit(
          packageName: 'com.sankuai.meituan',
          resumedAtMs: now.millisecondsSinceEpoch,
        ),
      ];

      final res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: now,
        recentPackageHits: hits,
      );
      expect(res.requests, hasLength(1));
      final merged = res.requests.single;
      expect(merged.id, contains('lesson_pkg_batch:ls_1'));
      expect(merged.tier, WatchoutTier.c);
      expect(merged.allowQuickActions, isFalse);
      expect(merged.title, '随身提醒（3条）');
      expect(
        merged.spokenText,
        '【避雷】XX黄焖鸡：太咸别再点；【避雷】YY麻辣烫：上次太油了；点外卖：记得选不需要餐具',
      );
      expect(res.nextState.proactiveCountToday, 1);
      expect(res.nextState.lessonLastTriggeredAtMs['ls_1'], now.millisecondsSinceEpoch);
      expect(res.nextState.lessonLastTriggeredAtMs['ls_2'], now.millisecondsSinceEpoch);
      expect(res.nextState.lessonLastTriggeredAtMs['ls_3'], now.millisecondsSinceEpoch);
      expect(res.nextState.lessonLastTriggeredAtMs.containsKey('ls_disabled'), isFalse);

      // Re-evaluating 1 hour later is still blocked for all 3 lessons.
      final resWithinCooldown = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: now.add(const Duration(hours: 1)),
        recentPackageHits: [
          WatchoutForegroundPackageHit(
            packageName: 'com.sankuai.meituan',
            resumedAtMs: now.add(const Duration(hours: 1)).millisecondsSinceEpoch,
          ),
        ],
      );
      expect(resWithinCooldown.requests, isEmpty);

      // 4+ matched lessons truncate body to 3 items + ' 等4条'
      const snap4 = WatchoutTodaySnapshot(
        date: '2026-12-15',
        activeLessons: [
          WatchoutLesson(
            id: 'ls_a',
            trigger: 'A店',
            advice: '避雷A',
            category: 'food_blacklist',
            appPackages: ['me.ele'],
          ),
          WatchoutLesson(
            id: 'ls_b',
            trigger: 'B店',
            advice: '复购B',
            category: 'food_whitelist',
            appPackages: ['me.ele'],
          ),
          WatchoutLesson(
            id: 'ls_c',
            trigger: 'C项',
            advice: '经验C',
            category: 'experience',
            appPackages: ['me.ele'],
          ),
          WatchoutLesson(
            id: 'ls_d',
            trigger: 'D项',
            advice: '提醒D',
            category: 'reminder',
            appPackages: ['me.ele'],
          ),
        ],
      );
      final res4 = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap4,
        now: now,
        recentPackageHits: [
          WatchoutForegroundPackageHit(
            packageName: 'me.ele',
            resumedAtMs: now.millisecondsSinceEpoch,
          ),
        ],
      );
      expect(res4.requests, hasLength(1));
      expect(res4.requests.single.title, '随身提醒（4条）');
      expect(
        res4.requests.single.spokenText,
        '【避雷】A店：避雷A；【复购】B店：复购B；C项：经验C 等4条',
      );
      expect(res4.nextState.lessonLastTriggeredAtMs.keys, containsAll(['ls_a', 'ls_b', 'ls_c', 'ls_d']));
    });

    test('WatchoutCompanionService refreshFromMcp and lesson CRUD sync and fall back gracefully', () async {
      final tempDir = await Directory.systemTemp.createTemp('watchout_crud_');
      addTearDown(() => tempDir.delete(recursive: true));

      final mcp = _FakeMcpService();
      final now = DateTime(2026, 12, 15, 11, 0);
      final serverLessons = <Map<String, dynamic>>[
        {
          'id': 'ls_init_1',
          'trigger': '逛淘宝',
          'advice': '核对收货地址',
          'category': 'reminder',
          'app_packages': ['com.taobao.taobao'],
          'enabled': true,
        },
        {
          'id': 'ls_init_2',
          'trigger': '旧外卖避雷',
          'advice': '别点这家',
          'category': 'food_blacklist',
          'app_packages': ['com.sankuai.meituan'],
          'enabled': false,
        },
      ];

      mcp.handlers['watchout_today'] = (_) => _jsonResult({
            'date': '2026-12-15',
            'mode': {'current': 'normal'},
            'active_workout': {
              'session_id': 'wk_1',
              'title': '午间肩颈拉伸',
              'progress_summary': '第 1 / 3 个动作',
              'focus_note': '保持沉肩',
            },
            'active_lessons': serverLessons.where((e) => e['enabled'] == true).toList(),
          });

      var failList = false;
      mcp.handlers['watchout_lesson'] = (args) {
        final action = args?['action'];
        if (action == 'list') {
          if (failList) {
            return const McpToolCallResult(
              isError: true,
              content: [McpContentItem(type: 'text', text: 'legacy_error')],
            );
          }
          return _jsonResult({'action': 'list', 'lessons': serverLessons});
        }
        if (action == 'add') {
          final added = {
            'id': 'ls_new_1',
            'trigger': args?['trigger'],
            'advice': args?['advice'],
            'category': args?['category'] ?? 'reminder',
            'app_packages': const ['com.sankuai.meituan'],
            if (args?['time'] != null) 'time': args?['time'],
            'enabled': true,
          };
          serverLessons.add(added);
          return _jsonResult({'action': 'add', 'lesson': added});
        }
        if (action == 'update') {
          final id = args?['id'];
          final target = serverLessons.firstWhere((e) => e['id'] == id);
          target['enabled'] = args?['enabled'];
          return _jsonResult({'action': 'update', 'lesson': target});
        }
        if (action == 'delete') {
          final id = args?['id'];
          serverLessons.removeWhere((e) => e['id'] == id);
          return _jsonResult({'action': 'delete', 'recorded': true});
        }
        return _jsonResult({'recorded': true});
      };

      final service = WatchoutCompanionService(
        mcpService: mcp,
        store: WatchoutStore(directory: tempDir),
        now: () => now,
        activeUserId: 'u_crud',
      );
      var notifications = 0;
      service.addListener(() => notifications++);

      // Initial refresh loads activeWorkout + all lessons (including disabled)
      await service.refreshFromMcp();
      expect(notifications, 1);
      expect(service.lessons, hasLength(2));
      expect(service.lessons.any((l) => !l.enabled), isTrue);
      final dash = await service.loadSnapshot();
      expect(dash.activeWorkout?.title, '午间肩颈拉伸');
      expect(dash.lessons, hasLength(2));

      // addLesson passes category, non-empty app_names, non-empty time, and refreshes
      final addOk = await service.addLesson(
        trigger: 'XX黄焖鸡',
        advice: '太咸别再点',
        category: 'food_blacklist',
        appNames: const ['美团'],
        time: '11:30',
      );
      expect(addOk, isTrue);
      final addCall = mcp.calls.firstWhere(
        (c) => c.tool == 'watchout_lesson' && c.arguments?['action'] == 'add',
      );
      expect(addCall.arguments, {
        'action': 'add',
        'trigger': 'XX黄焖鸡',
        'advice': '太咸别再点',
        'category': 'food_blacklist',
        'app_names': ['美团'],
        'time': '11:30',
      });
      expect(service.lessons, hasLength(3));

      // setLessonEnabled updates and refreshes
      final toggleOk = await service.setLessonEnabled('ls_new_1', false);
      expect(toggleOk, isTrue);
      expect(service.lessons.firstWhere((l) => l.id == 'ls_new_1').enabled, isFalse);

      // deleteLesson deletes and refreshes
      final deleteOk = await service.deleteLesson('ls_new_1');
      expect(deleteOk, isTrue);
      expect(service.lessons, hasLength(2));

      // Legacy/offline watchout_lesson(list) failure falls back to activeLessons
      failList = true;
      await service.refreshFromMcp();
      expect(service.lessons, hasLength(1));
      expect(service.lessons.single.id, 'ls_init_1');

      // Offline mutations return false without crashing
      mcp.throwOnCall = true;
      expect(
        await service.addLesson(trigger: 't', advice: 'a'),
        isFalse,
      );
      expect(await service.setLessonEnabled('ls_init_1', false), isFalse);
      expect(await service.deleteLesson('ls_init_1'), isFalse);
    });
  });

  group('Watchout M2.6 models & event-linked pre-departure packing reminders', () {
    test('parses lesson lead times, ptSummary, activeOverrides, weightSummary & round-trips JSON', () {
      final snapshot = WatchoutTodaySnapshot.fromJson({
        'date': '2026-12-20',
        'mode': {'current': 'normal'},
        'pt_summary': {
          'configured': true,
          'package_name': '康复私教 16 节',
          'total_sessions': 16,
          'completed_sessions': 5,
          'remaining_sessions': 11,
          'cost_per_session_cny': 350.5,
          'cycle_note': '每周 1-2 次',
          'next_suggested_type': '肩颈与核心稳定',
          'latest_session_focus': '胸椎伸展与下斜方激活',
          'latest_session_date': '2026-12-18',
        },
        'active_overrides': [
          {
            'id': 'ov_intern',
            'title': '工作日实习无法训练',
            'start_date': '2026-12-01',
            'end_date': '2027-01-31',
            'days': ['mon', 'tue', 'wed', 'thu', 'fri'],
          },
        ],
        'weight_summary': {
          'today_kg': 54.2,
          'latest_kg': 54.2,
          'latest_date': '2026-12-20',
          'delta_vs_prev_kg': -0.3,
          'avg_7d_kg': 54.5,
        },
        'active_lessons': [
          {
            'id': 'ls_swim',
            'trigger': '游泳装包检查',
            'advice': '带好泳衣、泳镜、防水耳机和护手霜',
            'category': 'reminder',
            'linked_event': '游泳',
            'lead_minutes': [60, 30, 10],
            'resolved_lead_times': [
              {'lead_minutes': 60, 'time': '18:00'},
              {'lead_minutes': 30, 'time': '18:30'},
              {'lead_minutes': 10, 'time': '18:50'},
            ],
            'matched_event_title': '晚间游泳课',
            'matched_event_time': '19:00',
            'applies_today': true,
            'enabled': true,
          },
        ],
      });

      final pt = snapshot.ptSummary!;
      expect(pt.packageName, '康复私教 16 节');
      expect(pt.totalSessions, 16);
      expect(pt.completedSessions, 5);
      expect(pt.remainingSessions, 11);
      expect(pt.costPerSessionCny, 350.5);
      expect(pt.cycleNote, '每周 1-2 次');
      expect(pt.nextSuggestedType, '肩颈与核心稳定');
      expect(pt.latestSessionFocus, '胸椎伸展与下斜方激活');
      expect(pt.latestSessionDate, '2026-12-18');

      expect(snapshot.activeOverrides, hasLength(1));
      expect(snapshot.activeOverrides.single.id, 'ov_intern');
      expect(snapshot.activeOverrides.single.title, '工作日实习无法训练');
      expect(snapshot.activeOverrides.single.startDate, '2026-12-01');
      expect(snapshot.activeOverrides.single.endDate, '2027-01-31');
      expect(
        snapshot.activeOverrides.single.days,
        ['mon', 'tue', 'wed', 'thu', 'fri'],
      );

      final weight = snapshot.weightSummary!;
      expect(weight.todayKg, 54.2);
      expect(weight.latestKg, 54.2);
      expect(weight.latestDate, '2026-12-20');
      expect(weight.deltaVsPrevKg, -0.3);
      expect(weight.avg7dKg, 54.5);

      final lesson = snapshot.activeLessons.single;
      expect(lesson.linkedEvent, '游泳');
      expect(lesson.categoryLabel, '行前清单（游泳）');
      expect(lesson.leadMinutes, [60, 30, 10]);
      expect(lesson.resolvedLeadTimes, hasLength(3));
      expect(lesson.resolvedLeadTimes.first.leadMinutes, 60);
      expect(lesson.resolvedLeadTimes.first.time, '18:00');
      expect(lesson.matchedEventTitle, '晚间游泳课');
      expect(lesson.matchedEventTime, '19:00');

      // JSON round-trip preserves M2.6 fields
      final roundTrip = WatchoutTodaySnapshot.fromJson(snapshot.toJson());
      expect(roundTrip.ptSummary?.completedSessions, 5);
      expect(roundTrip.activeOverrides.single.id, 'ov_intern');
      expect(roundTrip.weightSummary?.avg7dKg, 54.5);
      expect(roundTrip.activeLessons.single.resolvedLeadTimes.last.time, '18:50');

      // Unconfigured pt_summary and empty weight_summary parse to null
      final emptySnap = WatchoutTodaySnapshot.fromJson({
        'date': '2026-12-20',
        'pt_summary': {'configured': false},
        'weight_summary': <String, dynamic>{},
      });
      expect(emptySnap.ptSummary, isNull);
      expect(emptySnap.weightSummary, isNull);
      expect(emptySnap.activeOverrides, isEmpty);
    });

    test('fires T-60m, T-30m, T-10m once each and skips past/done/overdue checkpoints', () {
      const snap = WatchoutTodaySnapshot(
        date: '2026-12-20',
        activeLessons: [
          WatchoutLessonSnapshot(
            id: 'ls_swim',
            trigger: '游泳装包检查',
            advice: '带好泳衣、泳镜、防水耳机和护手霜',
            time: '18:00',
            resolvedTime: '18:00',
            linkedEvent: '游泳',
            leadMinutes: [60, 30, 10],
            resolvedLeadTimes: [
              WatchoutResolvedLeadTime(leadMinutes: 60, time: '18:00'),
              WatchoutResolvedLeadTime(leadMinutes: 30, time: '18:30'),
              WatchoutResolvedLeadTime(leadMinutes: 10, time: '18:50'),
            ],
            matchedEventTitle: '游泳',
            matchedEventTime: '19:00',
            appliesToday: true,
            enabled: true,
          ),
        ],
      );

      // Before T-60m -> silent
      var res = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: DateTime(2026, 12, 20, 17, 59),
      );
      expect(res.requests, isEmpty);

      // At T-60m (18:00) -> fires once (and does not double-fire from 5b!)
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 0),
      );
      expect(res.requests, hasLength(1));
      expect(res.requests.single.id, '2026-12-20:lesson_lead:ls_swim:60');
      expect(res.requests.single.itemId, 'lesson_pack:ls_swim');
      expect(res.requests.single.tier, WatchoutTier.c);
      expect(res.requests.single.allowQuickActions, isTrue);
      expect(
        res.requests.single.spokenText,
        '距离19:00游泳还有60分钟：带好泳衣、泳镜、防水耳机和护手霜',
      );

      // Repeat at 18:10 -> silent
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 10),
      );
      expect(res.requests, isEmpty);

      // At T-30m (18:30) -> fires once
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 30),
      );
      expect(res.requests, hasLength(1));
      expect(res.requests.single.id, '2026-12-20:lesson_lead:ls_swim:30');
      expect(res.requests.single.spokenText, contains('还有30分钟'));

      // At T-10m (18:50) -> fires once
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 50),
      );
      expect(res.requests, hasLength(1));
      expect(res.requests.single.id, '2026-12-20:lesson_lead:ls_swim:10');
      expect(res.requests.single.spokenText, contains('还有10分钟'));

      // Repeat at 18:55 -> silent
      res = engine.evaluate(
        state: res.nextState,
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 55),
      );
      expect(res.requests, isEmpty);

      // Marking lesson_pack:ls_swim acknowledged suppresses remaining checkpoints
      final ackState = WatchoutLocalState.initial().copyWith(
        itemDeliveries: const {
          'lesson_pack:ls_swim': WatchoutItemDeliveryState(acknowledged: true),
        },
      );
      final ackRes = engine.evaluate(
        state: ackState,
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 30),
      );
      expect(ackRes.requests, isEmpty);

      // Opening app after swimming started (19:05) skips all past checkpoints
      final afterEventRes = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: DateTime(2026, 12, 20, 19, 5),
      );
      expect(afterEventRes.requests, isEmpty);
      expect(
        afterEventRes.nextState.scheduledLessonsTriggeredToday,
        containsAll([
          'lesson_lead:ls_swim:60',
          'lesson_lead:ls_swim:30',
          'lesson_lead:ls_swim:10',
        ]),
      );

      // Opening app at 18:35 skips stale T-60m (>25m overdue) and fires only T-30m
      final midLateRes = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 35),
      );
      expect(midLateRes.requests, hasLength(1));
      expect(midLateRes.requests.single.id, '2026-12-20:lesson_lead:ls_swim:30');
      expect(
        midLateRes.nextState.scheduledLessonsTriggeredToday,
        containsAll(['lesson_lead:ls_swim:60', 'lesson_lead:ls_swim:30']),
      );

      // Opening app at 18:52 fires only closest T-10m and marks T-60m/T-30m skipped
      final burstLateRes = engine.evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snap,
        now: DateTime(2026, 12, 20, 18, 52),
      );
      expect(burstLateRes.requests, hasLength(1));
      expect(burstLateRes.requests.single.id, '2026-12-20:lesson_lead:ls_swim:10');
      expect(
        burstLateRes.nextState.scheduledLessonsTriggeredToday,
        containsAll([
          'lesson_lead:ls_swim:60',
          'lesson_lead:ls_swim:30',
          'lesson_lead:ls_swim:10',
        ]),
      );

      // Snooze on lesson_pack:ls_swim suppresses until snooze expires
      final snoozeNow = DateTime(2026, 12, 20, 18, 30);
      final snoozedState = WatchoutLocalState.initial().copyWith(
        itemDeliveries: {
          'lesson_pack:ls_swim': WatchoutItemDeliveryState(
            localSnoozeUntilMs:
                snoozeNow.add(const Duration(minutes: 10)).millisecondsSinceEpoch,
          ),
        },
      );
      final snoozedRes = engine.evaluate(
        state: snoozedState,
        snapshot: snap,
        now: snoozeNow,
      );
      expect(snoozedRes.requests, isEmpty);
    });
  });
}
