import 'package:dart_agent_core/dart_agent_core.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/agent/built_in_tools/i_mcp_action_tool.dart';
import 'package:memex/agent/built_in_tools/i_mcp_query_tool.dart';
import 'package:memex/agent/mcp/mcp_protocol.dart';
import 'package:memex/data/services/i_mcp_service.dart';

void main() {
  group('buildIMcpQueryTool', () {
    test('includes watchout_today and updated expense_day description', () {
      final tool = buildIMcpQueryTool(
        service: _FakeIMcpQueryService(connected: false),
      );

      expect(tool.name, 'i_query');
      expect(tool.parameterMode, ToolParameterMode.object);
      expect(iMcpReadTools, contains('watchout_today'));
      expect(iMcpReadTools, contains('weight_trend'));
      expect(
        ((tool.parameters['properties'] as Map)['tool'] as Map)['enum'],
        containsAll(['watchout_today', 'weight_trend']),
      );
      expect(
        tool.description,
        contains(
          '- watchout_today：今日主线注意事项、一日大纲进度、待跟进事项与情境教训；可选参数 date、include_completed、include_weekly、include_plan',
        ),
      );
      expect(tool.description, contains('pt_summary'));
      expect(tool.description, contains('active_overrides'));
      expect(tool.description, contains('weight_summary'));
      expect(tool.description, contains('weight_trend'));
      expect(
        tool.description,
        contains('记录在 i MCP 共同账本中的某日花销与合计'),
      );
    });

    test('forwards weight_trend arguments unchanged', () async {
      final fake = _FakeIMcpQueryService(
        connected: true,
        resultText: '近7日均值 54.5kg',
      );
      final args = <String, dynamic>{'days': 7};

      final output = await buildIMcpQueryTool(service: fake).executable!({
        'tool': 'weight_trend',
        'arguments': args,
      });

      expect(output, '近7日均值 54.5kg');
      expect(fake.calls, ['weight_trend']);
      expect(fake.lastArguments, args);
    });

    test('forwards watchout_today arguments unchanged', () async {
      final fake = _FakeIMcpQueryService(
        connected: true,
        resultText: '今日主线：带钥匙、锁车',
      );
      final args = <String, dynamic>{
        'date': '2026-12-12',
        'include_completed': true,
      };

      final output = await buildIMcpQueryTool(service: fake).executable!({
        'tool': 'watchout_today',
        'arguments': args,
      });

      expect(output, '今日主线：带钥匙、锁车');
      expect(fake.calls, ['watchout_today']);
      expect(fake.lastArguments, args);
    });

    test('rejects write tool names such as expense_log', () async {
      final fake = _FakeIMcpQueryService(connected: true);

      for (final writeTool in ['expense_log', 'watchout_item', 'i_chat_turn']) {
        final output = await buildIMcpQueryTool(service: fake).executable!({
          'tool': writeTool,
          'arguments': {'action': 'add'},
        });
        expect(output, 'i MCP 拒绝调用：不允许的只读工具名');
      }

      expect(fake.calls, isEmpty);
    });
  });

  group('buildIMcpActionTool', () {
    test('exposes exact 9-tool controlled write allowlist without chat/memory tools', () {
      final tool = buildIMcpActionTool(
        service: _FakeIMcpQueryService(connected: false),
      );

      expect(tool.name, 'i_action');
      expect(tool.parameterMode, ToolParameterMode.object);
      expect(
        iMcpWriteTools,
        equals(<String>{
          'food_log',
          'expense_log',
          'notes_append',
          'life_todo',
          'life_profile',
          'watchout_item',
          'watchout_lesson',
          'watchout_plan',
          'weight_log',
        }),
      );
      expect(iMcpWriteTools, isNot(contains('i_chat_turn')));
      expect(iMcpWriteTools, isNot(contains('i_remember')));
      expect(tool.parameters['required'], equals(['tool', 'arguments']));

      final toolEnum =
          ((tool.parameters['properties'] as Map)['tool'] as Map)['enum']
              as List;
      expect(toolEnum.toSet(), equals(iMcpWriteTools));
      for (final allowed in iMcpWriteTools) {
        expect(tool.description, contains(allowed));
      }
      expect(tool.description, contains('undo_last'));
      // watchout_lesson add requires trigger + advice. The description must
      // document them so the model stops guessing content/text/title and
      // looping on invalid_request until max turns (silent no-reply bug).
      expect(tool.description, contains('trigger'));
      expect(tool.description, contains('advice'));
      expect(tool.description, contains('linked_event'));
      expect(tool.description, contains('lead_minutes'));
      expect(tool.description, contains('swap_today'));
      expect(tool.description, contains('add_override'));
      expect(tool.description, contains('pt_log'));
      expect(tool.description, contains('weight_kg'));
    });

    test('calls all 9 allowlisted write tools and forwards arguments', () async {
      final samplePayloads = <String, Map<String, dynamic>>{
        'food_log': {'action': 'log', 'items': '牛肉面', 'meal': 'lunch'},
        'expense_log': {'action': 'log', 'amount': 28.5, 'item': '牛肉面'},
        'notes_append': {'action': 'append', 'text': '下午散步半小时'},
        'life_todo': {'action': 'done', 'id': 'todo-1'},
        'life_profile': {'action': 'set', 'key': 'allergies', 'value': '无'},
        'watchout_item': {'action': 'add', 'title': '锁车确认'},
        'watchout_lesson': {
          'action': 'add',
          'trigger': '网购下单',
          'advice': '核对收货地址',
          'linked_event': '游泳',
          'lead_minutes': [60, 30, 10],
        },
        'watchout_plan': {
          'action': 'swap_today',
          'remove_title': '游泳',
          'add_title': '居家拉伸',
        },
        'weight_log': {'action': 'log', 'weight_kg': 54.2},
      };

      expect(samplePayloads.keys.toSet(), equals(iMcpWriteTools));

      for (final entry in samplePayloads.entries) {
        final fake = _FakeIMcpQueryService(
          connected: true,
          resultText: 'done:${entry.key}',
        );
        final output = await buildIMcpActionTool(service: fake).executable!({
          'tool': entry.key,
          'arguments': entry.value,
        });

        expect(output, 'done:${entry.key}');
        expect(fake.calls, [entry.key]);
        expect(fake.lastArguments, equals(entry.value));
      }
    });

    test('rejects i_chat_turn, i_remember, and read-only tools', () async {
      final fake = _FakeIMcpQueryService(connected: true);
      final disallowed = [
        'i_chat_turn',
        'i_remember',
        'watchout_today',
        'notes_recent',
        'expense_day',
        '',
      ];

      for (final name in disallowed) {
        final output = await buildIMcpActionTool(service: fake).executable!({
          'tool': name,
          'arguments': <String, dynamic>{'text': 'blocked'},
        });
        expect(output, 'i MCP 拒绝调用：不允许的写入工具名');
      }

      final nonStringTool = await buildIMcpActionTool(service: fake).executable!({
        'tool': 123,
        'arguments': <String, dynamic>{},
      });
      expect(nonStringTool, 'i MCP 拒绝调用：不允许的写入工具名');
      expect(fake.calls, isEmpty);
    });

    test('rejects missing or non-Map arguments', () async {
      final fake = _FakeIMcpQueryService(connected: true);

      for (final invalidArgs in <Object?>[null, 'not-a-map', ['a'], 42, true]) {
        final input = <String, dynamic>{'tool': 'watchout_item'};
        if (invalidArgs != null) {
          input['arguments'] = invalidArgs;
        }
        final output = await buildIMcpActionTool(service: fake).executable!(
          input,
        );
        expect(output, 'i MCP 拒绝调用：arguments 必须是对象');
      }

      expect(fake.calls, isEmpty);
    });

    test('returns connection prompt when service is not connected', () async {
      final fake = _FakeIMcpQueryService(connected: false);

      final output = await buildIMcpActionTool(service: fake).executable!({
        'tool': 'food_log',
        'arguments': {'items': '苹果'},
      });

      expect(output, '还没连接 i MCP，请到设置里连接');
      expect(fake.calls, isEmpty);
    });

    test('returns reauthorization guidance on insufficient_scope tool error result', () async {
      final fake = _FakeIMcpQueryService(
        connected: true,
        isErrorResult: true,
        resultText: 'Error: insufficient_scope (requires i.write)',
      );

      final output = await buildIMcpActionTool(service: fake).executable!({
        'tool': 'expense_log',
        'arguments': {'amount': 15, 'item': '咖啡'},
      });

      expect(
        output,
        'i MCP 当前仍是旧的只读授权，请到设置 → i MCP 连接页断开并重新授权以开启读写权限',
      );

      final cnScopeFake = _FakeIMcpQueryService(
        connected: true,
        isErrorResult: true,
        resultText: '写回需要重新授权，请断开并重连。',
      );
      final cnOutput = await buildIMcpActionTool(service: cnScopeFake).executable!({
        'tool': 'notes_append',
        'arguments': {'action': 'append', 'text': '走在路上加一段日记'},
      });
      expect(
        cnOutput,
        'i MCP 当前仍是旧的只读授权，请到设置 → i MCP 连接页断开并重新授权以开启读写权限',
      );
    });

    test('returns reauthorization guidance on thrown insufficient_scope or 403 errors', () async {
      final req = RequestOptions(path: 'https://example.test/mcp');
      final errors = <Object>[
        StateError('OAuth error: insufficient_scope'),
        Exception('HTTP 403 Forbidden'),
        Exception('Missing required scope: i.write'),
        DioException(
          requestOptions: req,
          response: Response(requestOptions: req, statusCode: 403),
          type: DioExceptionType.badResponse,
        ),
      ];

      for (final err in errors) {
        final fake = _FakeIMcpQueryService(connected: true, error: err);
        final output = await buildIMcpActionTool(service: fake).executable!({
          'tool': 'notes_append',
          'arguments': {'action': 'append', 'text': '测试'},
        });
        expect(
          output,
          'i MCP 当前仍是旧的只读授权，请到设置 → i MCP 连接页断开并重新授权以开启读写权限',
        );
      }
    });

    test('preserves normal text containing word scope and non-scope errors', () async {
      final okFake = _FakeIMcpQueryService(
        connected: true,
        resultText: '已追加日记：明确了 M1 project scope',
      );
      final okOutput = await buildIMcpActionTool(service: okFake).executable!({
        'tool': 'notes_append',
        'arguments': {'action': 'append', 'text': '明确了 M1 project scope'},
      });
      expect(okOutput, '已追加日记：明确了 M1 project scope');

      final validationFake = _FakeIMcpQueryService(
        connected: true,
        isErrorResult: true,
        resultText: '参数错误：amount 必须大于 0',
      );
      final validationOutput =
          await buildIMcpActionTool(service: validationFake).executable!({
        'tool': 'expense_log',
        'arguments': {'amount': 0},
      });
      expect(validationOutput, '参数错误：amount 必须大于 0');

      final networkFake = _FakeIMcpQueryService(
        connected: true,
        error: StateError('socket closed'),
      );
      final networkOutput =
          await buildIMcpActionTool(service: networkFake).executable!({
        'tool': 'life_todo',
        'arguments': {'action': 'list'},
      });
      expect(networkOutput, contains('i MCP 写入失败'));
      expect(networkOutput, contains('socket closed'));
    });

    test('truncates results over 20000 characters', () async {
      final fake = _FakeIMcpQueryService(
        connected: true,
        resultText: 'a' * 20005,
      );

      final output = await buildIMcpActionTool(service: fake).executable!({
        'tool': 'notes_append',
        'arguments': {'action': 'list_today'},
      }) as String;

      expect(output.startsWith('a' * 20000), isTrue);
      expect(output, endsWith('[结果超过 20000 字，已截断]'));
      expect(output.length, 20000 + '\n\n[结果超过 20000 字，已截断]'.length);
    });
  });
}

class _FakeIMcpQueryService implements IMcpQueryService {
  _FakeIMcpQueryService({
    required bool connected,
    this.resultText = 'ok',
    this.isErrorResult = false,
    this.error,
  }) : _connected = connected;

  final bool _connected;
  final String resultText;
  final bool isErrorResult;
  final Object? error;
  final List<String> calls = [];
  Map<String, dynamic>? lastArguments;

  @override
  bool get isConnected => _connected;

  @override
  String? get lastError => null;

  @override
  Future<void> ensureConnected() async {}

  @override
  Future<McpToolCallResult> callTool(
    String name, {
    Map<String, dynamic>? arguments,
  }) async {
    calls.add(name);
    lastArguments = arguments;
    if (error != null) throw error!;
    return McpToolCallResult(
      isError: isErrorResult,
      content: [McpContentItem(type: 'text', text: resultText)],
    );
  }
}
