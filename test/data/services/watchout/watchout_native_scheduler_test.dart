import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:memex/agent/mcp/mcp_protocol.dart';
import 'package:memex/data/services/i_mcp_service.dart';
import 'package:memex/data/services/watchout/watchout_companion_service.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/data/services/watchout/watchout_delivery_router.dart';
import 'package:memex/data/services/watchout/watchout_engine.dart';
import 'package:memex/data/services/watchout/watchout_models.dart';
import 'package:memex/data/services/watchout/watchout_native_scheduler.dart';
import 'package:memex/data/services/watchout/watchout_store.dart';

class _FakeNativePort implements WatchoutNativeNotificationPort {
  final scheduled = <WatchoutNativeNotificationPlan>[];
  final cancelled = <String>[];
  final failKeys = <String>{};

  @override
  Future<bool> schedule(
    WatchoutNativeNotificationPlan plan, {
    required String? characterId,
  }) async {
    if (failKeys.contains(plan.key)) return false;
    scheduled.add(plan);
    return true;
  }

  @override
  Future<void> cancel(String planKey) async {
    cancelled.add(planKey);
  }
}

class _FakeMcpService implements IMcpQueryService {
  final Map<String, FutureOr<McpToolCallResult> Function(Map<String, dynamic>?)>
      handlers = {};

  @override
  bool get isConnected => true;

  @override
  String? get lastError => null;

  @override
  Future<void> ensureConnected() async {}

  @override
  Future<McpToolCallResult> callTool(
    String name, {
    Map<String, dynamic>? arguments,
  }) async {
    final handler = handlers[name];
    if (handler == null) {
      return const McpToolCallResult(
        content: [McpContentItem(type: 'text', text: '{}')],
      );
    }
    return await handler(arguments);
  }
}

McpToolCallResult _jsonResult(Map<String, dynamic> value) {
  return McpToolCallResult(
    content: [McpContentItem(type: 'text', text: jsonEncode(value))],
  );
}

WatchoutOutlineItemSnapshot _item({
  required String id,
  required String title,
  required String time,
  bool critical = true,
  String? absenceCheck,
  String status = 'pending',
  String? snoozeUntil,
}) {
  return WatchoutOutlineItemSnapshot(
    id: id,
    title: title,
    tier: WatchoutTier.a,
    time: time,
    critical: critical,
    absenceCheck: absenceCheck,
    status: status,
    dueState: status,
    snoozeUntilIso: snoozeUntil,
  );
}

WatchoutTodaySnapshot _snapshot(
  String date,
  List<WatchoutOutlineItemSnapshot> items,
) {
  return WatchoutTodaySnapshot(date: date, outlineItems: items);
}

void main() {
  final friday = DateTime(2026, 12, 25, 10);
  final dinner = _item(
    id: 'dinner_check',
    title: '晚饭',
    time: '17:00',
    absenceCheck: 'food_dinner',
  );
  final stretch = _item(
    id: 'bedtime_stretch',
    title: '睡前拉伸',
    time: '23:10',
  );

  group('WatchoutNativeScheduler critical planning', () {
    test('rest-day dinner schedules 17:00, 17:10 and 17:20 call only', () {
      final scheduler = WatchoutNativeScheduler(
        port: _FakeNativePort(),
      );
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-25', const []),
          _snapshot('2026-12-26', [dinner]),
          _snapshot('2026-12-27', [dinner]),
        ],
        now: friday,
      );

      expect(plans, hasLength(6));
      final saturday = plans.where((p) => p.date == '2026-12-26').toList();
      expect(saturday[0].fireAt, DateTime(2026, 12, 26, 17));
      expect(saturday[1].fireAt, DateTime(2026, 12, 26, 17, 10));
      expect(saturday[2].fireAt, DateTime(2026, 12, 26, 17, 20));
      expect(saturday[0].isCall, isFalse);
      expect(saturday[1].isCall, isFalse);
      expect(saturday[2].isCall, isTrue);
      expect(saturday[0].body, contains('外卖'));
      expect(plans.every((p) => p.date != '2026-12-25'), isTrue);
    });

    test('23:10 stretch stays on that evening and escalates at 23:30', () {
      final scheduler = WatchoutNativeScheduler(port: _FakeNativePort());
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-28', [stretch])
        ],
        now: DateTime(2026, 12, 28, 8),
      );

      expect(plans[0].fireAt, DateTime(2026, 12, 28, 23, 10));
      expect(plans[1].fireAt, DateTime(2026, 12, 28, 23, 20));
      expect(plans[2].fireAt, DateTime(2026, 12, 28, 23, 30));
      expect(plans[2].isCall, isTrue);
    });

    test('post-midnight diary item resolves to the following local day', () {
      final scheduler = WatchoutNativeScheduler(port: _FakeNativePort());
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-28', [
            _item(id: 'sleep', title: '睡觉', time: '00:30'),
          ]),
        ],
        now: DateTime(2026, 12, 28, 8),
      );
      expect(plans.first.fireAt, DateTime(2026, 12, 29, 0, 30));
    });

    test('ordinary and completed items are not natively scheduled', () {
      final scheduler = WatchoutNativeScheduler(port: _FakeNativePort());
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [
            _item(
              id: 'ordinary',
              title: '普通事项',
              time: '18:00',
              critical: false,
            ),
            _item(
              id: 'done_dinner',
              title: '晚饭',
              time: '17:00',
              status: 'done',
            ),
          ]),
        ],
        now: friday,
      );
      expect(plans, isEmpty);
    });

    test('recorded dinner suppresses that diary date only', () {
      final scheduler = WatchoutNativeScheduler(port: _FakeNativePort());
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner]),
          _snapshot('2026-12-27', [dinner]),
        ],
        now: DateTime(2026, 12, 26, 8),
        recordedMeals: {'dinner'},
      );
      expect(plans, hasLength(3));
      expect(plans.every((p) => p.date == '2026-12-27'), isTrue);
    });

    test('future snooze moves the whole native series', () {
      final scheduler = WatchoutNativeScheduler(port: _FakeNativePort());
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-28', [
            _item(
              id: 'bedtime_stretch',
              title: '睡前拉伸',
              time: '23:10',
              snoozeUntil: '2026-12-28T23:30:00.000',
            ),
          ]),
        ],
        now: DateTime(2026, 12, 28, 23, 12),
      );
      expect(plans[0].fireAt, DateTime(2026, 12, 28, 23, 30));
      expect(plans[1].fireAt, DateTime(2026, 12, 28, 23, 40));
      expect(plans[2].fireAt, DateTime(2026, 12, 28, 23, 50));
    });
  });

  group('WatchoutNativeScheduler reconciliation and actions', () {
    test('sync cancels stale plans and does not reschedule identical ones',
        () async {
      final port = _FakeNativePort();
      final scheduler = WatchoutNativeScheduler(port: port);
      final snapshots = [
        _snapshot('2026-12-26', [dinner])
      ];
      final first = await scheduler.sync(
        snapshots: snapshots,
        previousPlans: const [],
        now: friday,
        characterId: 'lin-ai',
      );
      expect(first.scheduledCount, 3);
      expect(first.failedCount, 0);

      final second = await scheduler.sync(
        snapshots: snapshots,
        previousPlans: first.plans,
        now: friday,
        characterId: 'lin-ai',
      );
      expect(second.scheduledCount, 0);
      expect(port.scheduled, hasLength(3));

      final third = await scheduler.sync(
        snapshots: [
          _snapshot('2026-12-26', [
            _item(
              id: 'dinner_check',
              title: '晚饭',
              time: '17:00',
              status: 'done',
            ),
          ]),
        ],
        previousPlans: second.plans,
        now: friday,
        characterId: 'lin-ai',
      );
      expect(third.plans, isEmpty);
      expect(port.cancelled, hasLength(3));
    });

    test('a failed OS schedule is reported and not retained as delivered',
        () async {
      final port = _FakeNativePort();
      final scheduler = WatchoutNativeScheduler(port: port);
      final firstPlans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner])
        ],
        now: friday,
      );
      port.failKeys.add(firstPlans.first.key);
      final result = await scheduler.sync(
        snapshots: [
          _snapshot('2026-12-26', [dinner])
        ],
        previousPlans: const [],
        now: friday,
        characterId: 'lin-ai',
      );
      expect(result.failedCount, 1);
      expect(result.plans, hasLength(2));
    });

    test('done cancels only the matching diary date and item', () async {
      final port = _FakeNativePort();
      final scheduler = WatchoutNativeScheduler(port: port);
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner, stretch]),
          _snapshot('2026-12-27', [dinner]),
        ],
        now: friday,
      );
      final retained = await scheduler.cancelItem(
        plans: plans,
        date: '2026-12-26',
        itemId: 'dinner_check',
      );
      expect(retained, hasLength(6));
      expect(port.cancelled, hasLength(3));
      expect(
        retained.any(
          (p) => p.date == '2026-12-26' && p.itemId == 'bedtime_stretch',
        ),
        isTrue,
      );
      expect(
        retained.any(
          (p) => p.date == '2026-12-27' && p.itemId == 'dinner_check',
        ),
        isTrue,
      );
    });

    test('snooze cancels old alarms and registers a new three-step series',
        () async {
      final port = _FakeNativePort();
      final scheduler = WatchoutNativeScheduler(port: port);
      final plans = scheduler.buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner])
        ],
        now: friday,
      );
      final result = await scheduler.snoozeItem(
        plans: plans,
        date: '2026-12-26',
        itemId: 'dinner_check',
        until: DateTime(2026, 12, 26, 17, 30),
        characterId: 'lin-ai',
      );
      expect(port.cancelled, hasLength(3));
      expect(port.scheduled, hasLength(3));
      expect(result[0].fireAt, DateTime(2026, 12, 26, 17, 30));
      expect(result[1].fireAt, DateTime(2026, 12, 26, 17, 40));
      expect(result[2].fireAt, DateTime(2026, 12, 26, 17, 50));
      expect(result[2].isCall, isTrue);
    });
  });

  group('Native payloads and engine handoff', () {
    test('quick action payload retains item and diary date', () {
      final plans = WatchoutNativeScheduler(
        port: _FakeNativePort(),
      ).buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner])
        ],
        now: friday,
      );
      final payload = watchoutNativePayload(
        plans.first,
        characterId: 'lin-ai',
      );
      final event = WatchoutDeliveryRouter.tryParseNotificationResponse(
        actionId: WatchoutDeliveryRouter.actionDoneId,
        payload: payload,
      );
      expect(event, isNotNull);
      expect(event!.itemId, 'dinner_check');
      expect(event.date, '2026-12-26');
      expect(event.action, WatchoutNotificationActionKind.done);
      expect(watchoutNativeCharacterId(payload), 'lin-ai');
    });

    test('call payload round-trips Lin’ai identity and item opening', () {
      final plans = WatchoutNativeScheduler(
        port: _FakeNativePort(),
      ).buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner])
        ],
        now: friday,
      );
      final payload = watchoutNativePayload(
        plans.last,
        characterId: 'lin-ai',
      );
      final call = parseWatchoutNativeCallPayload(payload);
      expect(call, isNotNull);
      expect(call!.characterId, 'lin-ai');
      expect(call.itemId, 'dinner_check');
      expect(call.opening, contains('晚饭'));
    });

    test('engine does not duplicate a native-owned critical item', () {
      final now = DateTime(2026, 12, 26, 17, 1);
      final snapshot = _snapshot('2026-12-26', [dinner]).copyWith(
        outlineItems: [
          _item(
            id: 'dinner_check',
            title: '晚饭',
            time: '17:00',
            absenceCheck: 'food_dinner',
          ).copyWith(status: 'pending', dueState: 'due'),
        ],
      );
      final result = const WatchoutEngine().evaluate(
        state: WatchoutLocalState.initial().copyWith(
          nativeScheduleSyncedAtIso: '2026-12-26T08:00:00.000',
        ),
        snapshot: snapshot,
        now: now,
      );
      expect(result.requests, isEmpty);
    });

    test('legacy lunch absence check is honored by the engine', () {
      final now = DateTime(2026, 12, 26, 12, 31);
      final snapshot = _snapshot('2026-12-26', [
        _item(
          id: 'lunch_check',
          title: '吃午饭',
          time: '12:30',
          absenceCheck: 'lunch',
        ).copyWith(dueState: 'due'),
      ]);
      final result = const WatchoutEngine().evaluate(
        state: WatchoutLocalState.initial(),
        snapshot: snapshot,
        now: now,
        recordedMeals: {'lunch'},
      );
      expect(result.requests, isEmpty);
    });

    test('native plans survive local-state JSON round-trip', () {
      final plans = WatchoutNativeScheduler(
        port: _FakeNativePort(),
      ).buildPlans(
        snapshots: [
          _snapshot('2026-12-26', [dinner])
        ],
        now: friday,
      );
      final state = WatchoutLocalState.initial().copyWith(
        nativePlans: plans,
        nativeScheduleSyncedAtIso: '2026-12-25T10:00:00.000',
        nativeScheduleOutlineVersion: 'daily-2026-12-27|v1',
      );
      final restored = WatchoutLocalState.fromJson(state.toJson());
      expect(restored.nativePlans, hasLength(3));
      expect(restored.nativePlans.first.fireAt, plans.first.fireAt);
      expect(restored.nativeScheduleOutlineVersion, 'daily-2026-12-27|v1');
      expect(restored.lastSnapshot, isNull);
    });
  });

  group('WatchoutCompanionService native integration', () {
    test(
        'fetches the horizon, skips workday meals, and cancels from a quick action',
        () async {
      final tempDir = await Directory.systemTemp.createTemp('watchout_native_');
      addTearDown(() => tempDir.delete(recursive: true));
      final mcp = _FakeMcpService();
      mcp.handlers['watchout_today'] = (arguments) {
        final date = arguments?['date']?.toString() ?? '2026-12-28';
        final weekday = DateTime.parse(date).weekday;
        final isRestDay =
            weekday == DateTime.saturday || weekday == DateTime.sunday;
        final items = <Map<String, dynamic>>[
          {
            'id': 'bedtime_stretch',
            'title': '睡前拉伸',
            'tier': 'A',
            'time': '23:10',
            'critical': true,
            'status': 'pending',
            'due_state': 'upcoming',
          },
          if (isRestDay) ...[
            {
              'id': 'lunch_check',
              'title': '午饭',
              'tier': 'A',
              'time': '12:30',
              'absence_check': 'food_lunch',
              'critical': true,
              'status': 'pending',
              'due_state': 'upcoming',
            },
            {
              'id': 'dinner_check',
              'title': '晚饭',
              'tier': 'A',
              'time': '17:00',
              'absence_check': 'food_dinner',
              'critical': true,
              'status': 'pending',
              'due_state': 'upcoming',
            },
          ],
        ];
        return _jsonResult({
          'date': date,
          'mode': {'current': 'normal'},
          'outline_schema': 'watchout.daily_outline.v1',
          'outline_updated_at': '2026-12-28T08:00:00+08:00',
          'outline_items': items,
          'rules': const [],
          'items': const [],
        });
      };
      final port = _FakeNativePort();
      final store = WatchoutStore(directory: tempDir);
      final service = WatchoutCompanionService(
        mcpService: mcp,
        store: store,
        nativeNotificationPort: port,
        now: () => DateTime(2026, 12, 28, 8),
        activeUserId: 'u1',
        resolveIdentity: (_) async => const WatchoutCompanionIdentity(
          characterId: 'lin-ai',
          characterName: '林埃',
        ),
        registerHooks: false,
      );

      await service.tick('u1');
      var state = await store.read('u1');
      expect(state.nativeScheduleSyncedAtIso, isNotNull);
      expect(
        state.nativePlans.any(
          (plan) =>
              plan.date == '2026-12-28' &&
              (plan.itemId == 'lunch_check' || plan.itemId == 'dinner_check'),
        ),
        isFalse,
      );
      final saturdayDinner = state.nativePlans
          .where(
            (plan) =>
                plan.date == '2027-01-02' && plan.itemId == 'dinner_check',
          )
          .toList();
      expect(saturdayDinner, hasLength(3));
      expect(saturdayDinner.first.fireAt, DateTime(2027, 1, 2, 17));
      expect(
        state.nativePlans.any(
          (plan) => plan.date == '2027-01-02' && plan.itemId == 'lunch_check',
        ),
        isTrue,
      );

      await service.handleNotificationAction(
        const WatchoutNotificationActionEvent(
          itemId: 'dinner_check',
          action: WatchoutNotificationActionKind.done,
          date: '2027-01-02',
        ),
        userId: 'u1',
      );
      state = await store.read('u1');
      expect(port.cancelled, hasLength(3));
      expect(
        state.nativePlans.any(
          (plan) => plan.date == '2027-01-02' && plan.itemId == 'dinner_check',
        ),
        isFalse,
      );
      expect(
        state.nativePlans.any(
          (plan) => plan.date == '2027-01-02' && plan.itemId == 'lunch_check',
        ),
        isTrue,
      );
    });
  });
}
