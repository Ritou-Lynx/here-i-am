import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/agent/mcp/mcp_protocol.dart';
import 'package:memex/data/services/i_mcp_service.dart';
import 'package:memex/data/services/weight_mcp_service.dart';
import 'package:memex/ui/companion/widgets/companion_health_panel.dart';
import 'package:memex/ui/companion/widgets/weight_trend_card.dart';
import 'package:memex/utils/user_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await UserStorage.initL10n();
  });

  testWidgets('empty state renders and logging 53.4 kg updates UI and cache',
      (tester) async {
    final fakeMcp = _FakeWeightMcpService(
      connected: true,
      today: '2026-10-15',
      initialEntries: [],
    );
    final service = WeightMcpService(mcpService: fakeMcp);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: WeightTrendCard(service: service),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('每日体重'), findsOneWidget);
    expect(find.text('今日待记'), findsOneWidget);
    expect(find.text('尚未记录'), findsOneWidget);
    expect(find.text('也可以直接对林埃说“帮我记一下今天体重”'), findsOneWidget);

    await tester.tap(find.byKey(const Key('weight_card_add_btn')));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const Key('weight_input_field')),
      '53.4',
    );
    await tester.tap(find.byKey(const Key('weight_timing_chip_evening')));
    await tester.pump();
    await tester.enterText(
      find.byKey(const Key('weight_note_field')),
      '晚饭前',
    );
    await tester.tap(find.byKey(const Key('weight_save_btn')));
    await tester.pumpAndSettle();

    expect(fakeMcp.lastLoggedArgs?['action'], 'log');
    expect(fakeMcp.lastLoggedArgs?['weight_kg'], 53.4);
    expect(fakeMcp.lastLoggedArgs?['timing'], 'evening');
    expect(fakeMcp.lastLoggedArgs?['note'], '晚饭前');

    expect(find.text('53.4'), findsOneWidget);
    expect(find.text('今日已记'), findsOneWidget);
    expect(find.textContaining('晚间'), findsOneWidget);

    final prefs = await SharedPreferences.getInstance();
    final cachedRaw = prefs.getString(WeightMcpService.cacheKey);
    expect(cachedRaw, isNotNull);
    final cachedJson = jsonDecode(cachedRaw!) as Map<String, dynamic>;
    expect(
      (cachedJson['latest_entry'] as Map<String, dynamic>)['weight_kg'],
      53.4,
    );
  });

  testWidgets(
      'renders trend metrics, sparkline, update_latest, and void_latest',
      (tester) async {
    final fakeMcp = _FakeWeightMcpService(
      connected: true,
      today: '2026-10-15',
      initialEntries: [
        const WeightEntry(
          id: 'w1',
          date: '2026-10-13',
          weightKg: 53.0,
          timing: 'morning',
        ),
        const WeightEntry(
          id: 'w2',
          date: '2026-10-14',
          weightKg: 52.7,
          timing: 'morning',
        ),
        const WeightEntry(
          id: 'w3',
          date: '2026-10-15',
          weightKg: 52.4,
          timing: 'morning',
          note: '晨起',
        ),
      ],
    );
    final service = WeightMcpService(mcpService: fakeMcp);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: WeightTrendCard(service: service),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('今日已记'), findsOneWidget);
    expect(find.text('52.4'), findsOneWidget);
    expect(find.text('较上次 -0.3 kg'), findsOneWidget);
    expect(find.text('7日均 52.7 kg'), findsOneWidget);
    expect(find.text('最低 52.4 kg'), findsOneWidget);
    expect(find.text('最高 53.0 kg'), findsOneWidget);
    expect(find.byType(CustomPaint), findsWidgets);

    // Edit latest -> update_latest
    await tester.tap(find.byKey(const Key('weight_card_edit_latest_btn')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('weight_input_field')),
      '52.2',
    );
    await tester.enterText(
      find.byKey(const Key('weight_note_field')),
      '更正称重',
    );
    await tester.tap(find.byKey(const Key('weight_save_btn')));
    await tester.pumpAndSettle();

    expect(fakeMcp.lastLoggedArgs?['action'], 'update_latest');
    expect(fakeMcp.lastLoggedArgs?['weight_kg'], 52.2);
    expect(fakeMcp.lastLoggedArgs?['note'], '更正称重');
    expect(find.text('52.2'), findsOneWidget);
    expect(find.text('较上次 -0.5 kg'), findsOneWidget);

    // Void latest -> void_latest
    await tester.tap(find.byKey(const Key('weight_card_void_latest_btn')));
    await tester.pumpAndSettle();

    expect(fakeMcp.lastLoggedArgs?['action'], 'void_latest');
    expect(find.text('52.7'), findsOneWidget);
    expect(find.text('今日待记'), findsOneWidget);
    expect(find.text('较上次 -0.3 kg'), findsOneWidget);
  });

  testWidgets('loads cached weight trend instantly when MCP is offline',
      (tester) async {
    const cachedSnapshot = WeightTrendSnapshot(
      today: '2026-10-15',
      todayEntry: null,
      latestEntry: WeightEntry(
        id: 'w_cached',
        date: '2026-10-14',
        weightKg: 51.8,
        timing: 'morning',
      ),
      deltaVsPrevKg: 0.2,
      avg7dKg: 51.6,
      minPeriodKg: 51.4,
      maxPeriodKg: 52.0,
      dailySeries: [
        WeightEntry(
          id: 'w_c1',
          date: '2026-10-13',
          weightKg: 51.6,
          timing: 'morning',
        ),
        WeightEntry(
          id: 'w_cached',
          date: '2026-10-14',
          weightKg: 51.8,
          timing: 'morning',
        ),
      ],
      entries: [
        WeightEntry(
          id: 'w_cached',
          date: '2026-10-14',
          weightKg: 51.8,
          timing: 'morning',
        ),
      ],
    );

    SharedPreferences.setMockInitialValues({
      WeightMcpService.cacheKey: jsonEncode(cachedSnapshot.toJson()),
    });

    final offlineMcp = _FakeWeightMcpService(
      connected: false,
      lastError: '暂时连不上 i MCP（家里电脑可能离线），稍后再试',
    );
    final service = WeightMcpService(mcpService: offlineMcp);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: WeightTrendCard(service: service),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('51.8'), findsOneWidget);
    expect(find.text('今日待记'), findsOneWidget);
    expect(find.text('较上次 +0.2 kg'), findsOneWidget);
    expect(find.text('7日均 51.6 kg'), findsOneWidget);
  });

  testWidgets('displays Chinese error message when write scope is missing',
      (tester) async {
    final fakeMcp = _FakeWeightMcpService(
      connected: true,
      today: '2026-10-15',
      writeError: 'insufficient_scope: requires i.write',
    );
    final service = WeightMcpService(mcpService: fakeMcp);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: WeightTrendCard(service: service),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('weight_card_add_btn')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('weight_input_field')),
      '52.5',
    );
    await tester.tap(find.byKey(const Key('weight_save_btn')));
    await tester.pumpAndSettle();

    expect(find.textContaining('缺少写入权限'), findsOneWidget);
  });

  testWidgets('CompanionHealthPanel mounts WeightTrendCard at the top',
      (tester) async {
    final fakeMcp = _FakeWeightMcpService(
      connected: true,
      today: '2026-10-15',
      initialEntries: [
        const WeightEntry(
          id: 'w1',
          date: '2026-10-15',
          weightKg: 52.4,
          timing: 'morning',
        ),
      ],
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: CompanionHealthPanel(
            weightService: WeightMcpService(mcpService: fakeMcp),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(WeightTrendCard), findsOneWidget);
    expect(find.text('每日体重'), findsOneWidget);
    expect(find.text('52.4'), findsOneWidget);
  });
}

class _FakeWeightMcpService implements IMcpQueryService {
  _FakeWeightMcpService({
    required this.connected,
    this.today = '2026-10-15',
    List<WeightEntry> initialEntries = const [],
    this.lastError,
    this.writeError,
  }) : _entries = List<WeightEntry>.from(initialEntries);

  bool connected;
  final String today;
  final List<WeightEntry> _entries;
  @override
  String? lastError;
  final String? writeError;
  Map<String, dynamic>? lastLoggedArgs;

  @override
  bool get isConnected => connected;

  @override
  Future<void> ensureConnected() async {}

  @override
  Future<McpToolCallResult> callTool(
    String name, {
    Map<String, dynamic>? arguments,
  }) async {
    if (!connected) {
      throw IMcpException(lastError ?? '还没连接 i MCP，请到设置里连接');
    }

    if (name == 'weight_trend') {
      return _jsonResult(_buildSnapshotPayload());
    }

    if (name == 'weight_log') {
      lastLoggedArgs = Map<String, dynamic>.from(arguments ?? const {});
      if (writeError != null) {
        return McpToolCallResult(
          isError: true,
          content: [McpContentItem(type: 'text', text: writeError)],
        );
      }

      final action = arguments?['action']?.toString();
      if (action == 'log') {
        final weightKg = (arguments?['weight_kg'] as num).toDouble();
        final timing = arguments?['timing']?.toString() ?? 'morning';
        final note = arguments?['note']?.toString();
        final date = arguments?['date']?.toString() ?? today;
        _entries.add(
          WeightEntry(
            id: 'w_${_entries.length + 1}',
            date: date,
            weightKg: weightKg,
            timing: timing,
            note: note,
            recordedAt: '${date}T08:00:00Z',
          ),
        );
      } else if (action == 'update_latest' && _entries.isNotEmpty) {
        final prev = _entries.last;
        _entries[_entries.length - 1] = WeightEntry(
          id: prev.id,
          date: prev.date,
          weightKg: (arguments?['weight_kg'] as num).toDouble(),
          timing: prev.timing,
          bodyFatPct: prev.bodyFatPct,
          note: arguments?['note']?.toString() ?? prev.note,
          recordedAt: prev.recordedAt,
        );
      } else if (action == 'void_latest' && _entries.isNotEmpty) {
        _entries.removeLast();
      }
      return _jsonResult({'ok': true});
    }

    throw UnimplementedError('Unexpected tool: $name');
  }

  Map<String, dynamic> _buildSnapshotPayload() {
    final sorted = List<WeightEntry>.from(_entries)
      ..sort((a, b) => a.date.compareTo(b.date));
    final latest = sorted.isNotEmpty ? sorted.last : null;
    final prev = sorted.length >= 2 ? sorted[sorted.length - 2] : null;
    final todayMatches = sorted.where((e) => e.date == today).toList();
    final todayEntry = todayMatches.isNotEmpty ? todayMatches.last : null;
    final delta = (latest != null && prev != null)
        ? double.parse((latest.weightKg - prev.weightKg).toStringAsFixed(2))
        : null;
    final avg7d = sorted.isNotEmpty
        ? sorted.map((e) => e.weightKg).reduce((a, b) => a + b) / sorted.length
        : null;
    final minKg = sorted.isNotEmpty
        ? sorted.map((e) => e.weightKg).reduce((a, b) => a < b ? a : b)
        : null;
    final maxKg = sorted.isNotEmpty
        ? sorted.map((e) => e.weightKg).reduce((a, b) => a > b ? a : b)
        : null;

    return {
      'today': today,
      'today_entry': todayEntry?.toJson(),
      'latest_entry': latest?.toJson(),
      'delta_vs_prev_kg': delta,
      'avg_7d_kg': avg7d,
      'avg_30d_kg': avg7d,
      'min_period_kg': minKg,
      'max_period_kg': maxKg,
      'daily_series': sorted.map((e) => e.toJson()).toList(),
      'entries': sorted.reversed.map((e) => e.toJson()).toList(),
    };
  }
}

McpToolCallResult _jsonResult(Map<String, dynamic> data) => McpToolCallResult(
      content: [McpContentItem(type: 'text', text: jsonEncode(data))],
    );
