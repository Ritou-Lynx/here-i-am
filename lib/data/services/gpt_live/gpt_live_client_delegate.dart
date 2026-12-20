import 'dart:async';
import 'dart:convert';

import 'package:dart_agent_core/dart_agent_core.dart';
import 'package:flutter/foundation.dart';
import 'package:memex/agent/built_in_tools/coros_mcp_tool.dart';
import 'package:memex/agent/built_in_tools/i_mcp_action_tool.dart';
import 'package:memex/agent/built_in_tools/i_mcp_query_tool.dart';
import 'package:memex/domain/models/agent_definitions.dart';
import 'package:memex/domain/models/llm_config.dart';
import 'package:memex/utils/logger.dart';
import 'package:memex/utils/time_context.dart';
import 'package:memex/utils/user_storage.dart';

import 'gpt_live_protocol.dart';

typedef GptLiveLlmResources = ({LLMClient client, ModelConfig modelConfig});
typedef GptLiveLlmResourcesLoader = Future<GptLiveLlmResources> Function();
typedef GptLiveDelegationRunner = Future<String> Function({
  required List<GptLiveTurn> recentTurns,
  String? requestText,
  required DateTime now,
  bool Function()? isCancelled,
});

/// Handles OpenAI GPT-Live client delegation (`delegation: {type: "client"}`)
/// locally on the phone using the App's configured companion chat LLM and
/// read-only personal data tools (`i_query` + `coros_query`).
class GptLiveClientDelegate {
  GptLiveClientDelegate({
    GptLiveLlmResourcesLoader? loadLlmResources,
    List<Tool> Function()? toolsBuilder,
    GptLiveDelegationRunner? runner,
    this.maxToolSteps = 4,
    this.timeout = const Duration(seconds: 25),
    this.maxTranscriptTurns = 12,
  }) : _loadLlmResources = loadLlmResources ?? _defaultLoadLlmResources,
       _toolsBuilder = toolsBuilder ?? _defaultTools,
       _runner = runner;

  static final _log = getLogger('GptLiveClientDelegate');

  /// Safe fallback when LLM config is missing, times out, or fails at runtime.
  static const fallbackReply = '后台查不到这个信息，直接自然地跟用户说暂时查不到，不要编造。';

  final GptLiveLlmResourcesLoader _loadLlmResources;
  final List<Tool> Function() _toolsBuilder;
  final GptLiveDelegationRunner? _runner;
  final int maxToolSteps;
  final Duration timeout;
  final int maxTranscriptTurns;

  static Future<GptLiveLlmResources> _defaultLoadLlmResources() {
    return UserStorage.getAgentLLMResources(
      AgentDefinitions.companionAgent,
      defaultClientKey: LLMConfig.defaultClientKey,
    );
  }

  static List<Tool> _defaultTools() => [
        buildIMcpQueryTool(),
        buildIMcpActionTool(),
        buildCorosMcpTool(),
      ];

  /// Executes a single client-delegation lookup and returns concise plain
  /// Chinese text suitable for `session.commentary.append`.
  ///
  /// Never throws unhandled exceptions so a failing backend lookup cannot
  /// disrupt an active voice call. Returns empty string if cancelled.
  Future<String> handle({
    required List<GptLiveTurn> recentTurns,
    String? requestText,
    DateTime? now,
    bool Function()? isCancelled,
  }) async {
    if (isCancelled?.call() ?? false) return '';
    final effectiveNow = now ?? DateTime.now();

    try {
      final runner = _runner;
      final raw = runner != null
          ? await runner(
              recentTurns: recentTurns,
              requestText: requestText,
              now: effectiveNow,
              isCancelled: isCancelled,
            ).timeout(timeout)
          : await _runWithLlm(
              recentTurns: recentTurns,
              requestText: requestText,
              now: effectiveNow,
              isCancelled: isCancelled,
            ).timeout(timeout);

      if (isCancelled?.call() ?? false) return '';
      return sanitizeSpokenReply(raw) ?? fallbackReply;
    } on TimeoutException {
      _log.warning('client delegation timed out after ${timeout.inSeconds}s');
      return (isCancelled?.call() ?? false) ? '' : fallbackReply;
    } catch (e, st) {
      _log.warning('client delegation failed: $e\n$st');
      return (isCancelled?.call() ?? false) ? '' : fallbackReply;
    }
  }

  Future<String?> _runWithLlm({
    required List<GptLiveTurn> recentTurns,
    String? requestText,
    required DateTime now,
    bool Function()? isCancelled,
  }) async {
    final resources = await _loadLlmResources();
    if (isCancelled?.call() ?? false) return null;

    final tools = _toolsBuilder();
    final toolByName = <String, Tool>{
      for (final tool in tools) tool.name: tool,
    };

    final messages = <LLMMessage>[
      SystemMessage(buildSystemPrompt(now: now)),
      UserMessage.text(
        buildUserPrompt(
          recentTurns: recentTurns,
          requestText: requestText,
          maxTurns: maxTranscriptTurns,
        ),
      ),
    ];

    final effectiveMaxSteps = maxToolSteps < 0 ? 0 : maxToolSteps;
    for (var step = 0; step <= effectiveMaxSteps; step++) {
      if (isCancelled?.call() ?? false) return null;

      final allowTools = tools.isNotEmpty && step < effectiveMaxSteps;
      final response = await resources.client.generate(
        List<LLMMessage>.unmodifiable(messages),
        tools: tools.isEmpty ? null : tools,
        toolChoice: tools.isEmpty
            ? null
            : ToolChoice(
                mode: allowTools ? ToolChoiceMode.auto : ToolChoiceMode.none,
              ),
        modelConfig: resources.modelConfig,
      );
      if (isCancelled?.call() ?? false) return null;

      if (!allowTools || response.functionCalls.isEmpty) {
        return response.textOutput;
      }

      messages.add(response);
      final results = <FunctionExecutionResult>[];
      for (final call in response.functionCalls) {
        if (isCancelled?.call() ?? false) return null;
        results.add(await _executeToolCall(call, toolByName));
      }
      messages.add(FunctionExecutionResultMessage(results: results));
    }

    return null;
  }

  Future<FunctionExecutionResult> _executeToolCall(
    FunctionCall call,
    Map<String, Tool> toolByName,
  ) async {
    final tool = toolByName[call.name];
    if (tool == null || tool.executable == null) {
      return FunctionExecutionResult(
        id: call.id,
        name: call.name,
        isError: true,
        arguments: call.arguments,
        content: [TextPart('工具 ${call.name} 不可用')],
      );
    }

    Map<String, dynamic> decodedArgs;
    try {
      decodedArgs = _decodeArguments(call.arguments);
    } catch (e) {
      return FunctionExecutionResult(
        id: call.id,
        name: call.name,
        isError: true,
        arguments: call.arguments,
        content: [TextPart('工具参数解析失败：$e')],
      );
    }

    try {
      final rawResult = await _invokeTool(tool, decodedArgs);
      final text = _stringifyToolResult(rawResult);
      return FunctionExecutionResult(
        id: call.id,
        name: call.name,
        isError: false,
        arguments: call.arguments,
        content: [TextPart(text)],
      );
    } catch (e) {
      _log.warning('tool ${call.name} failed: $e');
      return FunctionExecutionResult(
        id: call.id,
        name: call.name,
        isError: true,
        arguments: call.arguments,
        content: [TextPart('工具调用失败：$e')],
      );
    }
  }

  static Map<String, dynamic> _decodeArguments(String raw) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return <String, dynamic>{};
    final decoded = jsonDecode(trimmed);
    if (decoded is Map) {
      return Map<String, dynamic>.from(decoded);
    }
    throw FormatException('Expected JSON object, got ${decoded.runtimeType}');
  }

  static Future<dynamic> _invokeTool(
    Tool tool,
    Map<String, dynamic> decodedArgs,
  ) async {
    final executable = tool.executable!;
    if (tool.parameterMode == ToolParameterMode.object) {
      return await executable(decodedArgs);
    }

    final properties = (tool.parameters['properties'] as Map? ?? const {})
        .cast<String, dynamic>();
    final positionalArgs = <dynamic>[];
    final namedArgs = <Symbol, dynamic>{};

    for (final key in properties.keys) {
      if (decodedArgs.containsKey(key)) {
        final casted = _castSchemaValue(decodedArgs[key], properties[key]);
        if (tool.namedParameters.contains(key)) {
          namedArgs[Symbol(key)] = casted;
        } else {
          positionalArgs.add(casted);
        }
      } else if (!tool.namedParameters.contains(key)) {
        positionalArgs.add(null);
      }
    }

    return await Function.apply(executable, positionalArgs, namedArgs);
  }

  static dynamic _castSchemaValue(dynamic value, dynamic schema) {
    if (value == null || schema is! Map) return value;
    final type = schema['type'];
    if (type == 'object' && value is Map) {
      return Map<String, dynamic>.from(value);
    }
    if (type == 'integer' && value is num) {
      return value.toInt();
    }
    if (type == 'number' && value is num) {
      return value.toDouble();
    }
    if (type == 'array' && value is List) {
      final items = schema['items'];
      if (items is Map) {
        final itemType = items['type'];
        if (itemType == 'string') {
          return value.map((e) => e.toString()).toList();
        }
        if (itemType == 'integer') {
          return value.map((e) => (e as num).toInt()).toList();
        }
        if (itemType == 'number') {
          return value.map((e) => (e as num).toDouble()).toList();
        }
        if (itemType == 'boolean') {
          return value.cast<bool>();
        }
      }
    }
    return value;
  }

  static String _stringifyToolResult(dynamic value) {
    if (value == null) return '';
    if (value is String) return value;
    if (value is AgentToolResult) {
      final parts = <UserContentPart>[
        if (value.content != null) value.content!,
        if (value.contents != null) ...value.contents!,
      ];
      return parts
          .whereType<TextPart>()
          .map((p) => p.text)
          .join('\n')
          .trim();
    }
    return value.toString();
  }

  @visibleForTesting
  static String buildSystemPrompt({required DateTime now}) {
    String two(int n) => n.toString().padLeft(2, '0');
    final dateStr = '${now.year}-${two(now.month)}-${two(now.day)}';
    final timeStr = '${two(now.hour)}:${two(now.minute)}';
    final weekday = cnWeekday(now.weekday);
    return '''你是语音通话的手机端后台个人数据与记录助手，执行结果会交给前台语音模型用自己的口吻转述给用户。

当前本地时间：$dateStr $timeStr 周$weekday。

可用工具：
- `i_query`：查询用户已授权的 i MCP 只读数据，包括飞书日记（notes_recent/notes_search/notes_read）、今日大纲与注意事项（watchout_today；含 pt_summary 私教课剩余节数、active_overrides 短期排期覆盖、weight_summary 今日体重；带练或调训练传 include_plan: true 读固定底稿 plan_markdown，并可读取 active_workout 进度）、体重趋势（weight_trend）、日摘要（life_digest）、学习（study_today/study_source/study_progress）、历史心率（heart_rate）、某日饮食（food_day）、某日记账（expense_day）。
- `i_action`：在用户明确表达记录、打卡、修改、撤回或删除意图（或触发主动归档/带练状态机场景）时，执行受控写入——飞书日记追加、跨端撤回、删除指定段落或将整篇日记移入飞书回收站（notes_append；今日尚无日记会自动新建“YYYY 年 M 月 D 日”文档，次日补记昨日事件传 event_date，undo_last 可跨端撤回，delete_content 删指定段落，delete_doc 删整篇日记）、一日大纲打卡/起床时间/指标/临时待跟进与动态训练单（watchout_item；含 workout_start/workout_advance/workout_adjust/workout_undo/workout_end）、康复底稿/短期排期覆盖/当日换项与16节私教课台账（watchout_plan；含 update_plan/upsert_outline_item/add_override/remove_override/swap_today/pt_log/pt_update_latest/pt_list）、情境教训与红黑榜（watchout_lesson；add 必填 trigger + advice，正文放 advice，可选 category、app_names、time+days、linked_event + lead_minutes）、体重记改撤（weight_log；log/update_latest/void_latest/undo_last）、饮食记录与改删（food_log）、花销记账与改删（expense_log）、日摘要待办（life_todo）、长期档案（life_profile）。
- `coros_query`：查询用户的高驰（COROS）手表健康与运动数据（睡眠、心率、HRV、压力、恢复度、训练负荷、运动记录等）。注意高驰睡眠按起床日期归属：昨晚的睡眠查今天（$dateStr），X 日晚上的睡眠查 X+1 日；若对应日期无数据，不要拿相邻日期替代。

回复要求：
- 用自然简洁的纯中文，先给结论，控制在 2 到 5 句，适合直接口语转述。
- 不要使用 Markdown、项目符号、编号列表、代码块或链接。
- 引用日记、饮食、记账或睡眠数据时说明具体日期或相对时间。
- 吃一堑长一智与装备前置提醒：用户随口吐槽外卖踩雷/好吃想复购、网购忘改地址或固定时间忘打卡时，主动调 watchout_lesson(action: "add", trigger: "<触发情境>", advice: "<教训正文>") 记下来并自然告知（trigger 和 advice 必填，正文放 advice）；用户说“去游泳要带很多东西提前提醒我”这类带装备日程时，传 linked_event: "游泳" + lead_minutes: [60, 30, 10]。
- 随口记体重 / 三层改计划 / 私教课双落档：用户记或改体重时调 weight_log 并反馈较上次变化；“今天不想去游泳/改练别的”调 watchout_plan(action: "swap_today")，“最近一个月周三晚上有课”等阶段安排调 watchout_plan(action: "add_override", start_date, end_date, ...)，改固定底稿调 update_plan / upsert_outline_item；用户复盘刚上完的私教课时，先调 watchout_plan(action: "pt_log", ...)，再把返回的 diary_markdown 调 notes_append(action: "append") 同步追加进今日飞书日记，并报出已上 X/16 节、剩 Y 节。
- 健身/康复带练防失忆：带练或微调训练时先查 watchout_today(include_plan: true) 读底稿和 active_workout；确认动作单后必须立即调 watchout_item(action: "workout_start", workout_steps: [...]) 落盘，每完成一组调 workout_advance、中途换动作调 workout_adjust，不要只靠上下文硬记组数。
- 写入类请求必须真的调用 `i_action` 并等返回成功后再确认已记好；如果工具未连接、需要去设置页重新授权读写权限、调用失败或没有记录，如实说明原因，严禁假装已写入或编造任何数字、日期与事实。''';
  }

  @visibleForTesting
  static String buildUserPrompt({
    required List<GptLiveTurn> recentTurns,
    String? requestText,
    int maxTurns = 12,
  }) {
    final nonEmpty = recentTurns
        .where((t) => t.text.toString().trim().isNotEmpty)
        .toList();
    final slice = nonEmpty.length <= maxTurns
        ? nonEmpty
        : nonEmpty.sublist(nonEmpty.length - maxTurns);

    final buf = StringBuffer();
    if (requestText != null && requestText.trim().isNotEmpty) {
      buf
        ..writeln('前台委托说明：')
        ..writeln(requestText.trim())
        ..writeln();
    }
    if (slice.isNotEmpty) {
      buf.writeln('最近通话转写（按时间先后）：');
      for (final turn in slice) {
        final speaker = turn.fromUser ? '用户' : '前台语音';
        buf.writeln('$speaker：${turn.text.toString().trim()}');
      }
      buf.writeln();
    }
    buf.write('请根据用户最新的问题调用所需只读工具查询，并给出 2 到 5 句简洁纯中文结论供前台口语转述。');
    return buf.toString();
  }

  @visibleForTesting
  static String? sanitizeSpokenReply(String? raw) {
    if (raw == null) return null;
    var text = raw
        .replaceAll(RegExp(r'<think>[\s\S]*?</think>', caseSensitive: false), '')
        .replaceAll(RegExp(r'<think>[\s\S]*$', caseSensitive: false), '')
        .replaceAll(RegExp(r'</?visible_reply>', caseSensitive: false), '');
    text = text
        .replaceAll(RegExp(r'\r\n?'), '\n')
        .replaceAll(RegExp(r'\n{2,}'), '\n')
        .trim();
    return text.isEmpty ? null : text;
  }
}
