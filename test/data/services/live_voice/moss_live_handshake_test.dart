import 'dart:async';
import 'dart:convert';

import 'package:dart_agent_core/dart_agent_core.dart';
// ignore: depend_on_referenced_packages
import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/gpt_live/gpt_live_idle_watch.dart';
import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/live_voice/live_voice_persona.dart';
import 'package:memex/data/services/live_voice/moss_live_protocol.dart';
import 'package:memex/data/services/live_voice/moss_live_voice.dart';
import 'package:memex/data/services/live_voice/moss_tool_harness.dart';

void main() {
  const male = '6cc93520-3207-4f7a-bca9-2d560b9c306b';
  const female = '6c3152b1-1d4f-4e49-ade3-09f447712fec';
  const persona = MossPersona(
    name: '测试',
    aliases: [],
    prompt: '身份',
    instructions: '规则',
  );
  late MossLiveHandshake handshake;
  late List<Map<String, dynamic>> messages;
  late List<String> errors;
  late int ready;

  void start(MossLiveVoice voice, {bool mic = true}) {
    messages = [];
    errors = [];
    ready = 0;
    handshake = MossLiveHandshake(
      voice: voice,
      persona: persona,
      micEnabled: mic,
      send: (action, payload) {
        final message = jsonDecode(payload) as Map<String, dynamic>;
        expect(message['action'], action);
        messages.add(message);
      },
      onReady: () => ready++,
      onError: errors.add,
    );
  }

  void receive(String action, [Map<String, dynamic> data = const {}]) {
    final raw = jsonEncode({'action': action, 'data': data});
    handshake.handle(MossLiveProtocol.parse(raw)!);
  }

  test('沐沐通话按官方顺序确认 ID、配置人设、开麦，乱序或重复回执不能跳步', () {
    start(MossLiveVoice.mumu);
    receive('voice_changed', {'name': male});
    expect(messages, isEmpty);
    receive('session_attached');
    receive('session_attached');
    receive('session.updated');
    expect(messages.single, {'action': 'change_voice', 'voice_name': male});
    expect(ready, 0);
    receive('voice_changed', {'name': male});
    receive('voice_changed', {'name': male});
    expect(messages.length, 2);
    expect(messages.last, MossLiveProtocol.sessionUpdate(persona));
    expect(ready, 0);
    receive('session.updated', {'error': ''});
    receive('session.updated');
    expect(messages.length, 4);
    expect(messages[2]['action'], 'media.mode');
    expect(messages.last, {'action': 'mic_state', 'enabled': true});
    expect(ready, 1);
    expect(errors, isEmpty);
  });

  test('暖暖自检使用官方 ID，始终关麦', () {
    start(MossLiveVoice.nuannuan, mic: false);
    receive('session_attached');
    expect(messages.single, {'action': 'change_voice', 'voice_name': female});
    receive('voice_changed', {'name': female});
    receive('session.updated');
    expect(messages.last, {'action': 'mic_state', 'enabled': false});
    expect(ready, 1);
    expect(errors, isEmpty);
  });

  test('自定义 ID 修剪首尾空格，拨号和自检都只在独立事件中发送并核对回执', () {
    const id = '00000000-0000-4000-8000-0000000000ab';
    final voice = MossLiveVoice.resolve(MossVoiceOption.custom, '  $id\n')!;
    expect(voice.option, MossVoiceOption.custom);
    expect(voice.id, id);
    for (final mic in [false, true]) {
      start(mic ? MossLiveVoice.parse(voice.id) : voice, mic: mic);
      receive('session_attached');
      expect(messages.single, {'action': 'change_voice', 'voice_name': id});
      receive('voice_changed', {'name': id});
      expect(messages.last, MossLiveProtocol.sessionUpdate(persona));
      receive('session.updated');
      expect(messages.last, {'action': 'mic_state', 'enabled': mic});
      expect(ready, 1);
      expect(errors, isEmpty);
    }
  });

  test('自定义 ID 收到预设音色回执时自检失败，不接受默认音色替代', () {
    start(MossLiveVoice.parse('custom-Example'), mic: false);
    receive('session_attached');
    expect(messages.single['voice_name'], 'custom-Example');
    receive('voice_changed', {'name': male});
    receive('session.updated');
    expect(errors.single, contains('自定义音色'));
    expect(ready, 0);
  });

  test('无偏好或损坏的偏好沿用模型默认，不发 change_voice', () {
    expect(MossLiveVoice.parse(null), MossLiveVoice.serverDefault);
    expect(MossLiveVoice.parse('invalid id'), MossLiveVoice.serverDefault);
    start(MossLiveVoice.serverDefault);
    receive('session_attached');
    expect(messages.single, MossLiveProtocol.sessionUpdate(persona));
    receive('session.updated');
    expect(ready, 1);
  });

  for (final name in [null, female]) {
    test('音色确认缺失或不符时停止握手（$name）', () {
      start(MossLiveVoice.mumu);
      receive('session_attached');
      receive('voice_changed', {'name': name});
      receive('voice_changed', {'name': male});
      receive('session.updated');
      expect(errors.single, contains('沐沐'));
      expect(messages, hasLength(1));
      expect(ready, 0);
    });
  }

  test('拒绝音色时提示失败步骤，迟到的会话回执不能触发开麦', () {
    start(MossLiveVoice.mumu);
    receive('session_attached');
    receive('error', {
      'error': {'code': 'invalid_public_request'},
    });
    receive('session.updated');
    expect(errors.single, contains('change_voice'));
    expect(errors.single, contains('invalid_public_request'));
    expect(messages, hasLength(1));
    expect(ready, 0);
  });

  test('音色已确认但会话配置被拒绝时不能报告成功', () {
    start(MossLiveVoice.mumu);
    receive('session_attached');
    receive('voice_changed', {'name': male});
    receive('session.updated', {'error': 'invalid persona'});
    expect(errors.single, contains('invalid persona'));
    expect(messages, hasLength(2));
    expect(ready, 0);
  });

  test('session.update 带 tools 时输出完整 execution_mode 与 read_only，不带时不输出 tools 字段', () {
    final withoutTools = MossLiveProtocol.sessionUpdate(persona);
    expect((withoutTools['session'] as Map).containsKey('tools'), isFalse);

    final harness = MossToolHarness(sendEvent: (_, __) {});
    addTearDown(harness.dispose);
    final defs = harness.toolDefinitions;
    expect(defs.map((t) => t['name']), [
      'i_query',
      'i_action',
      'coros_query',
      'call_timer',
    ]);

    final byName = {for (final d in defs) d['name'] as String: d};
    expect(byName['i_query']!['type'], 'function');
    expect(byName['i_query']!['execution_mode'], 'async_query');
    expect(byName['i_query']!['read_only'], isTrue);

    expect(byName['i_action']!['execution_mode'], 'async_effect');
    expect(byName['i_action']!['read_only'], isFalse);

    expect(byName['coros_query']!['execution_mode'], 'async_query');
    expect(byName['coros_query']!['read_only'], isTrue);

    expect(byName['call_timer']!['execution_mode'], 'sync');
    expect(byName['call_timer']!['read_only'], isFalse);

    final withTools = MossLiveProtocol.sessionUpdate(persona, tools: defs);
    final session = withTools['session'] as Map<String, dynamic>;
    expect(session['tools'], defs);

    final sent = <Map<String, dynamic>>[];
    final hs = MossLiveHandshake(
      voice: MossLiveVoice.serverDefault,
      persona: persona,
      micEnabled: true,
      tools: defs,
      send: (action, payload) =>
          sent.add(jsonDecode(payload) as Map<String, dynamic>),
      onReady: () {},
      onError: (_) {},
    );
    hs.handle(MossLiveProtocol.parse(jsonEncode({'action': 'session_attached'}))!);
    expect(sent.single['action'], 'session.update');
    expect((sent.single['session'] as Map)['tools'], defs);
  });

  test('工具调用按 call_id 去重执行，并严格等待 conversation.item.created 后才发 response.create', () async {
    final sent = <Map<String, dynamic>>[];
    var queryCalls = 0;
    Map<String, dynamic>? seenQueryInput;
    String? seenCorosTool;
    Map<String, dynamic>? seenCorosArgs;

    final queryTool = Tool(
      name: 'i_query',
      description: 'query',
      parameters: const {
        'type': 'object',
        'properties': {
          'tool': {'type': 'string'},
          'arguments': {'type': 'object'},
        },
        'required': ['tool'],
      },
      parameterMode: ToolParameterMode.object,
      executable: (Map<String, dynamic> input) async {
        queryCalls++;
        seenQueryInput = input;
        return '{"records":["散步30分钟"]}';
      },
    );
    final corosTool = Tool(
      name: 'coros_query',
      description: 'coros',
      parameters: const {
        'type': 'object',
        'properties': {
          'tool': {'type': 'string'},
          'arguments': {'type': 'object'},
        },
        'required': ['tool'],
      },
      executable: (String tool, Map<String, dynamic>? arguments) async {
        seenCorosTool = tool;
        seenCorosArgs = arguments;
        return '睡眠得分 86';
      },
    );

    final harness = MossToolHarness(
      sendEvent: (action, payload) {
        final decoded = jsonDecode(payload) as Map<String, dynamic>;
        expect(decoded['action'], action);
        sent.add(decoded);
      },
      externalTools: [queryTool, corosTool],
    );
    addTearDown(harness.dispose);

    // 1. 收到 function_call_arguments.done 与重复的 response.done（同 call_id）
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.function_call_arguments.done',
      'data': {
        'call_id': 'call_1',
        'name': 'i_query',
        'arguments': jsonEncode({
          'tool': 'watchout_today',
          'arguments': {'include_plan': true},
        }),
        'execution_mode': 'async_query',
      },
    }))!);
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.done',
      'data': {
        'response': {
          'output': [
            {
              'type': 'function_call',
              'call_id': 'call_1',
              'name': 'i_query',
              'arguments': '{"tool":"watchout_today"}',
            },
          ],
        },
      },
    }))!);

    await pumpEventQueue();
    expect(queryCalls, 1);
    expect(seenQueryInput, {
      'tool': 'watchout_today',
      'arguments': {'include_plan': true},
    });
    expect(sent, hasLength(1));
    expect(sent.single, {
      'action': 'conversation.item.create',
      'item': {
        'type': 'function_call_output',
        'call_id': 'call_1',
        'output': '{"records":["散步30分钟"]}',
      },
    });

    // 无关的 conversation.item.created（非 function_call_output 或不同 call_id）绝不能提前触发 response.create
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'conversation.item.created',
      'data': {
        'item': {'type': 'message', 'call_id': 'call_1'},
      },
    }))!);
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'conversation.item.created',
      'data': {
        'item': {'type': 'function_call_output', 'call_id': 'other_call'},
      },
    }))!);
    expect(sent, hasLength(1));

    // 匹配 call_id 的 conversation.item.created 到来后立即发 response.create(call_ids)
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'conversation.item.created',
      'data': {
        'item': {'type': 'function_call_output', 'call_id': 'call_1'},
      },
    }))!);
    // 重复的 created 不能重复触发
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'conversation.item.created',
      'data': {
        'item': {'type': 'function_call_output', 'call_id': 'call_1'},
      },
    }))!);

    expect(sent, hasLength(2));
    expect(sent.last, {
      'action': 'response.create',
      'response': {
        'call_ids': ['call_1'],
      },
    });

    // 2. 验证 function 传参模式的 coros_query（通过 response.done 兜底派发）
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.done',
      'data': {
        'response': {
          'output': [
            {
              'type': 'function_call',
              'call_id': 'call_coros',
              'name': 'coros_query',
              'arguments': jsonEncode({
                'tool': 'querySleepData',
                'arguments': {'days': 1},
              }),
            },
          ],
        },
      },
    }))!);
    await pumpEventQueue();
    expect(seenCorosTool, 'querySleepData');
    expect(seenCorosArgs, {'days': 1});
    expect(sent.last['action'], 'conversation.item.create');
    expect((sent.last['item'] as Map)['output'], '睡眠得分 86');
  });

  test('收到 cancel_requested 后丢弃迟到工具结果，且已回写未确认的也不再续答', () async {
    final sent = <Map<String, dynamic>>[];
    final completer1 = Completer<String>();
    final completer2 = Completer<String>();

    final slowTool = Tool(
      name: 'i_query',
      description: 'slow',
      parameters: const {
        'type': 'object',
        'properties': {
          'tool': {'type': 'string'},
        },
      },
      parameterMode: ToolParameterMode.object,
      executable: (Map<String, dynamic> input) {
        final which = input['tool'];
        return which == 'first' ? completer1.future : completer2.future;
      },
    );

    final harness = MossToolHarness(
      sendEvent: (_, payload) =>
          sent.add(jsonDecode(payload) as Map<String, dynamic>),
      externalTools: [slowTool],
    );
    addTearDown(harness.dispose);

    // 情况 A：执行期间被取消，迟到结果被丢弃
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.function_call_arguments.done',
      'data': {
        'call_id': 'c_cancel_1',
        'name': 'i_query',
        'arguments': '{"tool":"first"}',
      },
    }))!);
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.function_call.cancel_requested',
      'data': {'call_id': 'c_cancel_1'},
    }))!);
    completer1.complete('迟到结果');
    await pumpEventQueue();
    expect(sent, isEmpty);

    // 情况 B：已发 conversation.item.create，但在 conversation.item.created 前被取消
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.function_call_arguments.done',
      'data': {
        'call_id': 'c_cancel_2',
        'name': 'i_query',
        'arguments': '{"tool":"second"}',
      },
    }))!);
    completer2.complete('已执行结果');
    await pumpEventQueue();
    expect(sent, hasLength(1));
    expect(sent.single['action'], 'conversation.item.create');

    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'response.function_call.cancel_requested',
      'data': {'call_id': 'c_cancel_2'},
    }))!);
    harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
      'action': 'conversation.item.created',
      'data': {
        'item': {'type': 'function_call_output', 'call_id': 'c_cancel_2'},
      },
    }))!);
    expect(sent, hasLength(1));
  });

  test('call_timer 启动立即同步返回，满秒自动发 response.create；cancel 或 dispose 后不再触发', () {
    fakeAsync((async) {
      final sent = <Map<String, dynamic>>[];
      final startTime = DateTime(2026, 12, 13, 21, 0, 0);
      final harness = MossToolHarness(
        sendEvent: (_, payload) =>
            sent.add(jsonDecode(payload) as Map<String, dynamic>),
        externalTools: const [],
        now: async.getClock(startTime).now,
      );

      // 1. 启动 30 秒秒表：立即同步发送 conversation.item.create
      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'response.function_call_arguments.done',
        'data': {
          'call_id': 't1',
          'name': 'call_timer',
          'arguments': jsonEncode({
            'action': 'start',
            'seconds': 30,
            'label': '左腿腘绳肌拉伸第1组',
            'cue': '提醒用户慢慢放下换右腿',
          }),
        },
      }))!);

      expect(sent, hasLength(1));
      expect(sent.single['action'], 'conversation.item.create');
      final output = jsonDecode(
        (sent.single['item'] as Map)['output'] as String,
      ) as Map<String, dynamic>;
      expect(output['ok'], isTrue);
      expect(output['status'], 'running');
      expect(output['seconds'], 30);
      expect(output['label'], '左腿腘绳肌拉伸第1组');
      expect(output['note'], contains('真秒表已在手机后台启动'));

      // 完成两步握手
      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'conversation.item.created',
        'data': {
          'item': {'type': 'function_call_output', 'call_id': 't1'},
        },
      }))!);
      expect(sent, hasLength(2));
      expect(sent[1], {
        'action': 'response.create',
        'response': {
          'call_ids': ['t1'],
        },
      });

      // 29 秒时查询 status 且尚未到点触发
      async.elapse(const Duration(seconds: 29));
      expect(sent, hasLength(2));

      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'response.function_call_arguments.done',
        'data': {
          'call_id': 't1_status',
          'name': 'call_timer',
          'arguments': '{"action":"status"}',
        },
      }))!);
      final statusOutput = jsonDecode(
        (sent.last['item'] as Map)['output'] as String,
      ) as Map<String, dynamic>;
      expect(statusOutput['status'], 'running');
      expect((statusOutput['timers'] as List).single['remaining_seconds'], 1);

      // 再过 1 秒（精确满 30 秒）：自动发出 response.create(instructions, interrupt: false)
      async.elapse(const Duration(seconds: 1));
      final reminder = sent.last;
      expect(reminder['action'], 'response.create');
      expect((reminder['event_id'] as String).isNotEmpty, isTrue);
      final resp = reminder['response'] as Map<String, dynamic>;
      expect(resp['interrupt'], isFalse);
      expect(resp['instructions'], contains('左腿腘绳肌拉伸第1组'));
      expect(resp['instructions'], contains('30秒'));
      expect(resp['instructions'], contains('提醒用户慢慢放下换右腿'));

      // 2. 启动 20 秒秒表，10 秒后 cancel，再到 20 秒不触发
      sent.clear();
      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'response.function_call_arguments.done',
        'data': {
          'call_id': 't2',
          'name': 'call_timer',
          'arguments': jsonEncode({
            'action': 'start',
            'seconds': 20,
            'label': '侧平板支撑',
          }),
        },
      }))!);
      async.elapse(const Duration(seconds: 10));
      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'response.function_call_arguments.done',
        'data': {
          'call_id': 't2_cancel',
          'name': 'call_timer',
          'arguments': jsonEncode({
            'action': 'cancel',
            'label': '侧平板支撑',
          }),
        },
      }))!);
      final cancelOutput = jsonDecode(
        (sent.last['item'] as Map)['output'] as String,
      ) as Map<String, dynamic>;
      expect(cancelOutput['ok'], isTrue);
      expect(cancelOutput['status'], 'cancelled');
      sent.clear();
      async.elapse(const Duration(seconds: 20));
      expect(sent, isEmpty);

      // 3. 启动 15 秒秒表，挂断 dispose() 后到点不再触发
      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'response.function_call_arguments.done',
        'data': {
          'call_id': 't3',
          'name': 'call_timer',
          'arguments': jsonEncode({
            'action': 'start',
            'seconds': 15,
            'label': '呼吸训练',
          }),
        },
      }))!);
      sent.clear();
      harness.dispose();
      async.elapse(const Duration(seconds: 20));
      expect(sent, isEmpty);
    });
  });

  test('call_timer 同名覆盖、最多 3 个上限覆盖最早计时及异常参数校验', () {
    fakeAsync((async) {
      final sent = <Map<String, dynamic>>[];
      final harness = MossToolHarness(
        sendEvent: (_, payload) =>
            sent.add(jsonDecode(payload) as Map<String, dynamic>),
        externalTools: const [],
      );

      void startTimer(String callId, String label, int seconds) {
        harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
          'action': 'response.function_call_arguments.done',
          'data': {
            'call_id': callId,
            'name': 'call_timer',
            'arguments': jsonEncode({
              'action': 'start',
              'seconds': seconds,
              'label': label,
            }),
          },
        }))!);
      }

      // 同名覆盖：先 10 秒再覆盖为 25 秒，10 秒时不触发，25 秒才触发
      startTimer('ow1', '同组拉伸', 10);
      startTimer('ow2', '同组拉伸', 25);
      sent.clear();
      async.elapse(const Duration(seconds: 15));
      expect(sent, isEmpty);
      async.elapse(const Duration(seconds: 10));
      expect(sent, hasLength(1));
      expect((sent.single['response'] as Map)['instructions'], contains('25秒'));

      // 上限 3 个：连续开 A(10s)、B(12s)、C(14s)、D(16s)，A 被覆盖掉，仅 B/C/D 到点触发
      sent.clear();
      startTimer('m1', 'A', 10);
      startTimer('m2', 'B', 12);
      startTimer('m3', 'C', 14);
      startTimer('m4', 'D', 16);
      sent.clear();
      async.elapse(const Duration(seconds: 20));
      expect(sent, hasLength(3));
      final labels = sent
          .map((e) => (e['response'] as Map)['instructions'] as String)
          .toList();
      expect(labels.any((s) => s.contains('「A」')), isFalse);
      expect(labels[0], contains('「B」'));
      expect(labels[1], contains('「C」'));
      expect(labels[2], contains('「D」'));

      // 非法 seconds / action 返回 ok: false
      sent.clear();
      startTimer('bad_sec', '无效', 0);
      final badSecOut = jsonDecode(
        (sent.last['item'] as Map)['output'] as String,
      ) as Map<String, dynamic>;
      expect(badSecOut['ok'], isFalse);

      harness.dispose();
    });
  });

  test('MOSS 人设开启个人工具时写入直调工具与秒表说明，且绝不含「交给后台」', () {
    final moss = LiveVoicePersona.moss(LiveVoiceIdentity(
      name: '林埃',
      persona: '温柔恋人',
      now: DateTime(2026, 12, 13, 21, 30),
      canUsePersonalTools: true,
    ));
    expect(moss.instructions, contains('i_query'));
    expect(moss.instructions, contains('coros_query'));
    expect(moss.instructions, contains('i_action'));
    expect(moss.instructions, contains('call_timer'));
    expect(moss.instructions, contains('include_plan: true'));
    expect(moss.instructions, isNot(contains('交给后台')));

    final longPrompt = 'a' * 5000;
    final cue = jsonDecode(
      MossLiveProtocol.responseCreateInstructions(instructions: longPrompt),
    ) as Map<String, dynamic>;
    expect(cue['action'], 'response.create');
    expect((cue['response'] as Map)['interrupt'], isFalse);
    expect(((cue['response'] as Map)['instructions'] as String).length, 4000);
  });

  test('call_timer 绑定 watchout 训练单锚点，并在 completed / active_workout=null / dispose 时清除', () {
    fakeAsync((async) {
      final sent = <Map<String, dynamic>>[];
      late String nextQueryOutput;
      late String nextActionOutput;

      final queryTool = Tool(
        name: 'i_query',
        description: 'query',
        parameters: const {
          'type': 'object',
          'properties': {
            'tool': {'type': 'string'},
            'arguments': {'type': 'object'},
          },
          'required': ['tool'],
        },
        parameterMode: ToolParameterMode.object,
        executable: (Map<String, dynamic> _) async => nextQueryOutput,
      );
      final actionTool = Tool(
        name: 'i_action',
        description: 'action',
        parameters: const {
          'type': 'object',
          'properties': {
            'tool': {'type': 'string'},
            'arguments': {'type': 'object'},
          },
          'required': ['tool', 'arguments'],
        },
        parameterMode: ToolParameterMode.object,
        executable: (Map<String, dynamic> _) async => nextActionOutput,
      );

      final harness = MossToolHarness(
        sendEvent: (_, payload) =>
            sent.add(jsonDecode(payload) as Map<String, dynamic>),
        externalTools: [queryTool, actionTool],
      );
      expect(harness.activeWorkoutAnchor, isNull);

      void dispatchTool(String callId, String name, Map<String, dynamic> args) {
        harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
          'action': 'response.function_call_arguments.done',
          'data': {
            'call_id': callId,
            'name': name,
            'arguments': jsonEncode(args),
          },
        }))!);
      }

      // 1. workout_start 激活锚点，并随 call_timer 到点注入 instructions
      nextActionOutput = jsonEncode({
        'ok': true,
        'workout': {
          'status': 'active',
          'title': '腰背康复',
          'progress_summary': '第1/3项 第1/2组',
          'next_prompt': '猫牛式 30秒',
        },
      });
      dispatchTool('a1', 'i_action', {
        'tool': 'watchout_item',
        'arguments': {'action': 'workout_start'},
      });
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, '腰背康复｜第1/3项 第1/2组（猫牛式 30秒）');

      sent.clear();
      dispatchTool('t1', 'call_timer', {
        'action': 'start',
        'seconds': 30,
        'label': '猫牛式',
      });
      sent.clear();
      async.elapse(const Duration(seconds: 30));
      expect(sent, hasLength(1));
      final firstCue =
          (sent.single['response'] as Map)['instructions'] as String;
      expect(firstCue, contains('【当前训练单锚点：腰背康复｜第1/3项 第1/2组（猫牛式 30秒）】'));
      expect(firstCue, contains('workout_advance'));

      // 2. workout_advance 更新锚点（无 next_prompt 时不加空括号）
      nextActionOutput = jsonEncode({
        'ok': true,
        'workout': {
          'status': 'active',
          'title': '腰背康复',
          'progress_summary': '第1/3项 第2/2组',
          'next_prompt': '',
        },
      });
      dispatchTool('a2', 'i_action', {
        'tool': 'watchout_item',
        'arguments': {'action': 'workout_advance'},
      });
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, '腰背康复｜第1/3项 第2/2组');

      // 3. workout.status == 'completed' 清空锚点
      nextActionOutput = jsonEncode({
        'ok': true,
        'workout': {
          'status': 'completed',
          'title': '腰背康复',
        },
      });
      dispatchTool('a3', 'i_action', {
        'tool': 'watchout_item',
        'arguments': {'action': 'workout_advance'},
      });
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, isNull);

      // 4. watchout_today 返回 active_workout 时恢复锚点，并注入秒表到点指令
      nextQueryOutput = jsonEncode({
        'active_workout': {
          'status': 'active',
          'title': '拉伸训练',
          'progress_summary': '第2/2项',
          'next_prompt': '右腿拉伸',
        },
      });
      dispatchTool('q1', 'i_query', {
        'tool': 'watchout_today',
        'arguments': {'include_plan': true},
      });
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, '拉伸训练｜第2/2项（右腿拉伸）');

      // 非 JSON 返回不影响现有锚点
      nextQueryOutput = '还没连接 i MCP，请到设置里连接';
      dispatchTool('q_non_json', 'i_query', {
        'tool': 'watchout_today',
      });
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, '拉伸训练｜第2/2项（右腿拉伸）');

      dispatchTool('t2', 'call_timer', {
        'action': 'start',
        'seconds': 10,
        'label': '右腿拉伸',
      });
      sent.clear();
      async.elapse(const Duration(seconds: 10));
      expect(sent, hasLength(1));
      expect(
        (sent.single['response'] as Map)['instructions'],
        contains('【当前训练单锚点：拉伸训练｜第2/2项（右腿拉伸）】'),
      );

      // 5. watchout_today 返回 active_workout: null 清空锚点
      nextQueryOutput = jsonEncode({'active_workout': null});
      dispatchTool('q2', 'i_query', {
        'tool': 'watchout_today',
      });
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, isNull);

      // 6. 恢复后 dispose() 也会清空锚点
      nextQueryOutput = jsonEncode({
        'active_workout': {
          'status': 'active',
          'title': '核心稳定',
          'progress_summary': '第1/2项',
        },
      });
      dispatchTool('q3', 'i_query', {'tool': 'watchout_today'});
      async.flushMicrotasks();
      expect(harness.activeWorkoutAnchor, '核心稳定｜第1/2项');

      harness.dispose();
      expect(harness.activeWorkoutAnchor, isNull);
    });
  });

  test('通话接通后（micEnabled=true）收到非致命 error 交给通话层不掐断，自检（micEnabled=false）仍拦截',
      () {
    // 1. 真实通话 micEnabled=true：握手 ready 后 error 返回 false（由 _onMoss 按致命性分级处理，不直接触发握手失败）
    final liveErrors = <String>[];
    final liveHandshake = MossLiveHandshake(
      voice: MossLiveVoice.serverDefault,
      persona: persona,
      micEnabled: true,
      send: (_, __) {},
      onReady: () {},
      onError: liveErrors.add,
    );
    liveHandshake.handle(
      MossLiveProtocol.parse(jsonEncode({
        'action': 'session_attached',
        'data': {'session_id': 's1'},
      }))!,
    );
    liveHandshake.handle(
      MossLiveProtocol.parse(jsonEncode({'action': 'session.updated'}))!,
    );
    final consumed = liveHandshake.handle(
      MossLiveProtocol.parse(jsonEncode({
        'action': 'error',
        'data': {
          'error': {
            'code': 'response_already_in_progress',
            'message': 'A response is already active',
          },
        },
      }))!,
    );
    expect(consumed, isFalse);
    expect(liveErrors, isEmpty);
    expect(
      MossLiveServerEvent.isFatalMidCallError('response_already_in_progress'),
      isFalse,
    );
    expect(
      MossLiveServerEvent.isFatalMidCallError('insufficient_quota balance 0'),
      isTrue,
    );

    // 2. 自检 micEnabled=false：ready 后静默观察期内的 error 仍由握手层捕获失败
    final probeErrors = <String>[];
    final probeHandshake = MossLiveHandshake(
      voice: MossLiveVoice.serverDefault,
      persona: persona,
      micEnabled: false,
      send: (_, __) {},
      onReady: () {},
      onError: probeErrors.add,
    );
    probeHandshake.handle(
      MossLiveProtocol.parse(jsonEncode({'action': 'session_attached'}))!,
    );
    probeHandshake.handle(
      MossLiveProtocol.parse(jsonEncode({'action': 'session.updated'}))!,
    );
    final probeConsumed = probeHandshake.handle(
      MossLiveProtocol.parse(jsonEncode({
        'action': 'error',
        'data': {'error': 'invalid_public_request'},
      }))!,
    );
    expect(probeConsumed, isTrue);
    expect(probeErrors, hasLength(1));
  });

  test('MOSS 1.1 多形态转写解析、response.done 文本兜底与连续两轮同方发言不互相覆盖', () {
    // 1. 解析 audio_transcript.delta / done 与 response.done output 文本兜底
    final deltaEv = MossLiveProtocol.parse(jsonEncode({
      'action': 'response.audio_transcript.delta',
      'data': {'delta': '先侧身'},
    }))!;
    expect(deltaEv.outputTranscript, isTrue);
    expect(deltaEv.isTranscriptDelta, isTrue);
    expect(deltaEv.isTranscriptFinal, isFalse);
    expect(deltaEv.text, '先侧身');

    final doneEv = MossLiveProtocol.parse(jsonEncode({
      'action': 'response.audio_transcript.done',
      'data': {'transcript': '先侧身再手撑起床'},
    }))!;
    expect(doneEv.outputTranscript, isTrue);
    expect(doneEv.isTranscriptDelta, isFalse);
    expect(doneEv.isTranscriptFinal, isTrue);
    expect(doneEv.text, '先侧身再手撑起床');

    final respDoneEv = MossLiveProtocol.parse(jsonEncode({
      'action': 'response.done',
      'data': {
        'response': {
          'output': [
            {
              'type': 'message',
              'content': [
                {'type': 'audio', 'transcript': '工具查完啦，今天还有晚间核心没做。'},
              ],
            },
          ],
        },
      },
    }))!;
    expect(respDoneEv.isResponseDone, isTrue);
    expect(respDoneEv.responseFallbackText, '工具查完啦，今天还有晚间核心没做。');

    // 2. 验证话轮在 *.done 重置 forceNew 后，连续两段模型回复不会把第一段擦掉
    final transcript = GptLiveTranscript();
    transcript.addFlexible(
      fromUser: false,
      text: '好的，我先帮你查一下今天的大纲',
      replace: true,
      forceNew: true,
    );
    transcript.addFlexible(
      fromUser: false,
      text: '好的，我先帮你查一下今天的大纲。',
      replace: true,
      forceNew: false,
    );
    // 第一轮 output.transcript.done 封口后，工具返回触发第二轮模型发言（forceNew: true）
    transcript.addFlexible(
      fromUser: false,
      text: '查到了，早间激活还没打卡，我们现在开始第 1 组！',
      replace: true,
      forceNew: true,
    );
    expect(transcript.finished, hasLength(2));
    expect(transcript.finished[0].text.toString(), '好的，我先帮你查一下今天的大纲。');
    expect(
      transcript.finished[1].text.toString(),
      '查到了，早间激活还没打卡，我们现在开始第 1 组！',
    );
  });

  test('静音看门狗 recordActivity 与 MossToolHarness.hasActiveWork 防读秒误挂断', () {
    fakeAsync((async) {
      final harness = MossToolHarness(
        sendEvent: (_, __) {},
        externalTools: const [],
      );
      expect(harness.hasActiveWork, isFalse);
      harness.handleEvent(MossLiveProtocol.parse(jsonEncode({
        'action': 'response.function_call_arguments.done',
        'data': {
          'call_id': 'timer_active_1',
          'name': 'call_timer',
          'arguments': jsonEncode({
            'action': 'start',
            'seconds': 30,
            'label': '平板支撑',
          }),
        },
      }))!);
      expect(harness.hasActiveWork, isTrue);
      async.elapse(const Duration(seconds: 30));
      expect(harness.hasActiveWork, isFalse);

      final t0 = DateTime(2026, 12, 16, 22, 0);
      final watch = GptLiveIdleWatch(idleMinutes: 5, lastTranscriptAt: t0);
      // 第 4 分钟有语音/音频活动 → 第 5 分钟不会触发 prompt
      watch.recordActivity(t0.add(const Duration(minutes: 4)));
      expect(
        watch.evaluate(t0.add(const Duration(minutes: 5))),
        GptLiveIdleAction.none,
      );
      // 满 9 分钟触发 prompt 后，10 秒内收到用户人声活动（哪怕尚未出转写）立即解除挂断倒计时
      expect(
        watch.evaluate(t0.add(const Duration(minutes: 9))),
        GptLiveIdleAction.prompt,
      );
      watch.recordActivity(
        t0.add(const Duration(minutes: 9, seconds: 10)),
        fromUser: true,
      );
      expect(
        watch.evaluate(t0.add(const Duration(minutes: 9, seconds: 25))),
        GptLiveIdleAction.none,
      );
    });
  });
}
