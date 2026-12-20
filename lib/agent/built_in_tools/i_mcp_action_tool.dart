import 'package:dart_agent_core/dart_agent_core.dart';
import 'package:dio/dio.dart';
import 'package:memex/data/services/i_mcp_service.dart';

const iMcpWriteTools = <String>{
  'food_log',
  'expense_log',
  'notes_append',
  'life_todo',
  'life_profile',
  'watchout_item',
  'watchout_lesson',
  'watchout_plan',
  'weight_log',
};

const _notConnectedMessage = '还没连接 i MCP，请到设置里连接';
const _reauthorizeWriteScopeMessage =
    'i MCP 当前仍是旧的只读授权，请到设置 → i MCP 连接页断开并重新授权以开启读写权限';
const _maxResultLength = 20000;
const _truncationNotice = '\n\n[结果超过 20000 字，已截断]';

bool _containsScopeRejectionHint(String text) {
  final lower = text.toLowerCase();
  return lower.contains('insufficient_scope') ||
      lower.contains('403') ||
      lower.contains('scope') ||
      text.contains('写回需要重新授权') ||
      text.contains('重新授权');
}

bool _isInsufficientScopeError(Object error) {
  if (error case DioException(:final response)) {
    if (response?.statusCode == 403) return true;
    final dataText = response?.data?.toString() ?? '';
    if (_containsScopeRejectionHint(dataText)) return true;
    final wwwAuth = response?.headers.value('www-authenticate') ?? '';
    if (_containsScopeRejectionHint(wwwAuth)) return true;
  }
  return _containsScopeRejectionHint(error.toString());
}

/// Controlled write gateway from the companion agent to the i MCP frontend.
Tool buildIMcpActionTool({IMcpQueryService? service}) {
  final actionService = service ?? IMcpService.instance;
  return Tool(
    name: 'i_action',
    description: '''向用户已授权的 i MCP 执行受控生活记录、待办提醒或修改/撤销操作。仅在用户明确表达记录、打卡、修改或撤回意图时调用，不要猜测虚构参数。

可用写入工具：
- food_log：记录、修改（update/update_latest）或作废删除（void/void_latest）饮食。
- expense_log：记录、修改（update/update_latest）或作废删除（void/void_latest）花销。
- notes_append：飞书日记管理（严格限定在「日记/日报」目录内）——往今日日记追加段落（append；次日早上补记昨晚/前一天发生的事仍写入今日日记并传 event_date 为昨天 YYYY-MM-DD）、跨端撤回最近追加的最后一段（undo_last，共享账本支持撤回任意前端写入的记录）、删除日记内指定的其他段落/小节/短语（delete_content，传 target_text 或 block_id）、将整篇日记移入飞书回收站（delete_doc），或查看今日追加记录（list_today）。
- life_todo：查看、新增（add）、修改（edit）、完成（done）、放弃（drop）、重开（reopen）或撤回上一步（undo_last）日摘要待办。
- life_profile：维护长期档案（get/set/pin/remove）。
- watchout_item：记录今日起床锚点（wake）、一日大纲打卡/推迟/重开/跳过（done/snooze/reopen/skip）、记录每日追踪指标数值或累加次数（log_metric）、手动升降训练阶段档位（set_stage）、临时待跟进事项新增/修改/删除/撤回上一步（add/update/delete/undo_last）、安静模式切换（set_mode），以及动态训练单状态机——workout_start（开练前将确认的当次训练单落盘，含 title/focus_note/workout_steps/outline_item_id）、workout_advance（每做完一组推进指针，全部完成自动打卡关联大纲项）、workout_adjust（中途换退阶动作或加动作）、workout_undo、workout_end。
- watchout_lesson：情境教训与避雷/复购经验的新增/修改/删除/撤回（add/update/delete/undo_last）与通话简报设置。add 必须同时传 trigger（触发情境，如"点这家外卖""逛淘宝"）和 advice（教训/建议正文，如"奶油不腻下次还能点"）两个字段，缺任一都会报 invalid_request；正文一律放 advice，不要用 content/text/title/lesson_text 等字段名。可选 category（reminder 情境/定时提醒、food_blacklist 外卖餐饮避雷黑榜、food_whitelist 好吃复购红榜、experience 生活经验）、app_names（直接传 ["淘宝"]、["美团","饿了么"] 等中文名即可自动绑定 Android 包名）、time+days（设每日/工作日定时提醒）、linked_event + lead_minutes（如关联 "游泳" 在开始前 [60, 30, 10] 分钟提醒装包清点泳衣泳镜防水耳机护手霜等装备，当日不游自动不响）。update/delete 传 id，撤回用 undo_last。
- watchout_plan：三层灵活调整康复训练底稿与日程 + 16 节康复私教课台账：① 修订长期康复计划 plan.md（update_plan/undo_plan）或基础大纲节点与锚点（upsert_outline_item/remove_outline_item/update_anchors）；② 新增/管理带起止日期的短期阶段性排期覆盖（add_override/remove_override，如“近两月工作日 10:00-21:00 实习无法训练”、“近一月周三周五晚 20:30-22:30 兼职排课”到期自动失效）；③ 当日临时换项（swap_today，如“今天不想去游泳换成居家拉伸”或“明早 8:30 加一次游泳”）；④ 记录康复私教课过程与感受（pt_log / pt_update_latest / pt_list，自动统计 N/16 节进度并生成 diary_markdown）。
- weight_log：记录今日体重（action: "log"，传 weight_kg）、修改上一笔（update_latest）、删除/撤回上一笔（void_latest / undo_last）。

若用户说记错了、改一下或撤回刚才那条，优先使用对应工具的修改/作废/undo_last 动作，不要重复新增。''',
    parameters: {
      'type': 'object',
      'properties': {
        'tool': {
          'type': 'string',
          'enum': iMcpWriteTools.toList(),
          'description': '要调用的受控写入 i MCP 工具名。',
        },
        'arguments': {
          'type': 'object',
          'description': '传给对应 i MCP 写入工具的参数对象。',
        },
      },
      'required': ['tool', 'arguments'],
    },
    parameterMode: ToolParameterMode.object,
    executable: (Map<String, dynamic> input) async {
      final tool = input['tool'];
      if (tool is! String || !iMcpWriteTools.contains(tool)) {
        return 'i MCP 拒绝调用：不允许的写入工具名';
      }
      final rawArguments = input['arguments'];
      if (rawArguments is! Map) {
        return 'i MCP 拒绝调用：arguments 必须是对象';
      }
      final arguments = Map<String, dynamic>.from(rawArguments);

      try {
        await actionService.ensureConnected();
        if (!actionService.isConnected) return _notConnectedMessage;
        final result = await actionService.callTool(
          tool,
          arguments: arguments,
        );
        final text = result.text;
        if (result.isError && _containsScopeRejectionHint(text)) {
          return _reauthorizeWriteScopeMessage;
        }
        if (text.length <= _maxResultLength) return text;
        return '${text.substring(0, _maxResultLength)}$_truncationNotice';
      } catch (error) {
        if (_isInsufficientScopeError(error)) {
          return _reauthorizeWriteScopeMessage;
        }
        return 'i MCP 写入失败：$error';
      }
    },
  );
}
