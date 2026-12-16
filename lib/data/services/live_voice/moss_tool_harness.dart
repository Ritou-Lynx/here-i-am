import 'dart:async';
import 'dart:convert';

import 'package:dart_agent_core/dart_agent_core.dart';
import 'package:memex/agent/built_in_tools/coros_mcp_tool.dart';
import 'package:memex/agent/built_in_tools/i_mcp_action_tool.dart';
import 'package:memex/agent/built_in_tools/i_mcp_query_tool.dart';
import 'package:memex/utils/logger.dart';

import 'moss_live_protocol.dart';

typedef MossEventSender = void Function(String action, String payload);

/// MOSS Live 1.1 前台原生工具装配与执行状态机：
/// - 向 `session.update` 暴露 `i_query`、`i_action`、`coros_query` 与本地真秒表 `call_timer`
/// - 按 `call_id` 去重，防 `response.function_call_arguments.done` 与 `response.done` 重复执行
/// - 严格执行 `conversation.item.create` -> 等待 `conversation.item.created` -> `response.create(call_ids)` 两步握手
/// - 支持 `response.function_call.cancel_requested` 丢弃迟到结果，并在 `dispose()` 时取消全部计时器
class MossToolHarness {
  MossToolHarness({
    required MossEventSender sendEvent,
    List<Tool>? externalTools,
    DateTime Function()? now,
    this.maxTimers = 3,
  })  : _sendEvent = sendEvent,
        _externalTools = externalTools ??
            [
              buildIMcpQueryTool(),
              buildIMcpActionTool(),
              buildCorosMcpTool(),
            ],
        _now = now ?? DateTime.now;

  static const _maxOutputChars = 20000;
  static const _truncationNotice = '\n\n[结果超过 20000 字，已截断]';
  static final _log = getLogger('MossToolHarness');

  final MossEventSender _sendEvent;
  final List<Tool> _externalTools;
  final DateTime Function() _now;
  final int maxTimers;

  late final Map<String, Tool> _toolsByName = {
    for (final tool in _externalTools)
      if (tool.name != 'call_timer') tool.name: tool,
  };

  final Set<String> _seenCallIds = <String>{};
  final Set<String> _cancelledCallIds = <String>{};
  final Set<String> _pendingItemCreatedCallIds = <String>{};
  final Map<String, _ActiveMossTimer> _timers = <String, _ActiveMossTimer>{};
  String? _activeWorkoutAnchor;
  bool _disposed = false;

  /// 当前由 `watchout_today` / `watchout_item` 同步的进行中训练单锚点（供测试与秒表到点注入）。
  String? get activeWorkoutAnchor => _activeWorkoutAnchor;

  /// 当前是否有正在运行的 `call_timer` 真秒表（防止静音看门狗在静默拉伸读秒期间误挂断）。
  bool get hasActiveWork =>
      !_disposed && _timers.values.any((t) => t.timer.isActive);

  /// 构建传给 MOSS `session.update.session.tools` 的工具清单。
  List<Map<String, dynamic>> get toolDefinitions => [
        for (final tool in _externalTools)
          if (tool.name != 'call_timer') _buildExternalDefinition(tool),
        _callTimerDefinition,
      ];

  static Map<String, dynamic> _buildExternalDefinition(Tool tool) {
    final mode = _modeForTool(tool.name);
    return {
      'type': 'function',
      'name': tool.name,
      'description': tool.description,
      'parameters': tool.parameters,
      'execution_mode': mode.executionMode,
      'read_only': mode.readOnly,
    };
  }

  static ({String executionMode, bool readOnly}) _modeForTool(String name) {
    return switch (name) {
      'i_action' => (executionMode: 'async_effect', readOnly: false),
      _ => (executionMode: 'async_query', readOnly: true),
    };
  }

  static const Map<String, dynamic> _callTimerDefinition = {
    'type': 'function',
    'name': 'call_timer',
    'description': '通话内手机端本地真实秒表/倒计时器，用于读秒拉伸、平板支撑、呼吸训练或定时提醒。'
        '调用 start 会立即返回，并在后台开始真实计时；计时结束时系统会自动触发你用自然口吻提醒用户。'
        '严禁自己嘴上盲数秒数代替本工具。',
    'parameters': {
      'type': 'object',
      'properties': {
        'action': {
          'type': 'string',
          'enum': ['start', 'cancel', 'status'],
          'description': '操作类型：start 启动计时；cancel 取消计时；status 查询当前运行中的计时器。',
        },
        'seconds': {
          'type': 'integer',
          'minimum': 1,
          'maximum': 1800,
          'description': '倒计时秒数（1 到 1800），action 为 start 时必填。',
        },
        'label': {
          'type': 'string',
          'description': '计时标签，如“左腿腘绳肌拉伸第1组”或“侧平板支撑”。',
        },
        'cue': {
          'type': 'string',
          'description': '到点时希望提醒的话术要点，如“提醒用户慢慢放下换右腿”。',
        },
      },
      'required': ['action'],
    },
    'execution_mode': 'sync',
    'read_only': false,
  };

  /// 处理来自 MOSS WebSocket 的工具调用与回执事件。
  /// 返回 true 表示该事件已由工具层消费。
  bool handleEvent(MossLiveServerEvent event) {
    if (_disposed) return false;

    if (event.isFunctionCallCancelRequested) {
      final callId = event.callId;
      if (callId != null && callId.isNotEmpty) {
        _cancelledCallIds.add(callId);
        _pendingItemCreatedCallIds.remove(callId);
        _log.info('MOSS 请求取消工具调用 $callId');
      }
      return true;
    }

    if (event.isFunctionCallOutputCreated) {
      final callId = event.createdItemCallId!;
      if (_cancelledCallIds.contains(callId)) return true;
      if (_pendingItemCreatedCallIds.remove(callId)) {
        _sendEvent(
          'response.create',
          MossLiveProtocol.responseCreateCallIds([callId]),
        );
      }
      return true;
    }

    if (event.isFunctionCallArgumentsDone || event.isResponseDone) {
      for (final call in event.functionCalls) {
        _dispatchCall(call);
      }
      return event.isFunctionCallArgumentsDone || event.functionCalls.isNotEmpty;
    }

    return false;
  }

  void _dispatchCall(MossFunctionCall call) {
    if (!_seenCallIds.add(call.callId)) return;
    if (_cancelledCallIds.contains(call.callId)) return;

    if (call.name == 'call_timer') {
      final output = _executeCallTimer(call.argumentsJson);
      if (_disposed || _cancelledCallIds.contains(call.callId)) return;
      _submitOutput(call.callId, output);
      return;
    }

    unawaited(_executeAsyncTool(call));
  }

  Future<void> _executeAsyncTool(MossFunctionCall call) async {
    final tool = _toolsByName[call.name];
    if (tool == null || tool.executable == null) {
      if (_disposed || _cancelledCallIds.contains(call.callId)) return;
      _submitOutput(
        call.callId,
        jsonEncode({'ok': false, 'error': '工具 ${call.name} 不可用'}),
      );
      return;
    }

    Map<String, dynamic> decodedArgs;
    try {
      decodedArgs = _decodeArguments(call.argumentsJson);
    } catch (e) {
      if (_disposed || _cancelledCallIds.contains(call.callId)) return;
      _submitOutput(
        call.callId,
        jsonEncode({'ok': false, 'error': '工具参数解析失败：$e'}),
      );
      return;
    }

    String output;
    try {
      final raw = await _invokeTool(tool, decodedArgs);
      output = _clipOutput(_stringifyToolResult(raw));
    } catch (e) {
      _log.warning('MOSS 工具 ${call.name} (${call.callId}) 执行失败：$e');
      output = jsonEncode({'ok': false, 'error': '工具调用失败：$e'});
    }

    if (_disposed || _cancelledCallIds.contains(call.callId)) {
      _log.info('MOSS 工具 ${call.name} (${call.callId}) 已取消，丢弃结果');
      return;
    }
    _maybeUpdateWorkoutAnchor(call.name, decodedArgs, output);
    _submitOutput(call.callId, output);
  }

  void _maybeUpdateWorkoutAnchor(
    String toolName,
    Map<String, dynamic> decodedArgs,
    String result,
  ) {
    final subTool = decodedArgs['tool'];
    final isWatchoutToday =
        toolName == 'i_query' && subTool == 'watchout_today';
    final isWatchoutItem =
        toolName == 'i_action' && subTool == 'watchout_item';
    if (!isWatchoutToday && !isWatchoutItem) return;

    try {
      final decoded = jsonDecode(result);
      if (decoded is! Map) return;
      if (decoded.containsKey('workout')) {
        _activeWorkoutAnchor = _formatWorkoutAnchor(decoded['workout']);
      } else if (decoded.containsKey('active_workout')) {
        _activeWorkoutAnchor = _formatWorkoutAnchor(decoded['active_workout']);
      }
    } catch (_) {
      // 忽略非 JSON 返回
    }
  }

  static String? _formatWorkoutAnchor(Object? rawWorkout) {
    if (rawWorkout is! Map || rawWorkout['status'] != 'active') {
      return null;
    }
    final title = (rawWorkout['title'] is String &&
            (rawWorkout['title'] as String).trim().isNotEmpty)
        ? (rawWorkout['title'] as String).trim()
        : '当前训练';
    final progress = rawWorkout['progress_summary']?.toString().trim() ?? '';
    final nextPrompt = rawWorkout['next_prompt'] is String
        ? (rawWorkout['next_prompt'] as String).trim()
        : '';
    final suffix = nextPrompt.isNotEmpty ? '（$nextPrompt）' : '';
    return '$title｜$progress$suffix';
  }

  void _submitOutput(String callId, String output) {
    if (_disposed || _cancelledCallIds.contains(callId)) return;
    _pendingItemCreatedCallIds.add(callId);
    _sendEvent(
      'conversation.item.create',
      MossLiveProtocol.functionCallOutput(callId: callId, output: output),
    );
  }

  String _executeCallTimer(String argumentsJson) {
    if (_disposed) {
      return jsonEncode({'ok': false, 'error': '通话已结束'});
    }
    Map<String, dynamic> args;
    try {
      args = _decodeArguments(argumentsJson);
    } catch (e) {
      return jsonEncode({'ok': false, 'error': '参数解析失败：$e'});
    }

    final action = args['action'];
    if (action is! String || action.trim().isEmpty) {
      return jsonEncode({'ok': false, 'error': '缺少 action 参数'});
    }

    final rawLabel = args['label'] is String ? (args['label'] as String).trim() : '';
    final rawCue = args['cue'] is String ? (args['cue'] as String).trim() : '';
    final cue = rawCue.isEmpty ? null : rawCue;

    switch (action.trim()) {
      case 'start':
        final seconds = _parseSeconds(args['seconds']);
        if (seconds == null || seconds < 1 || seconds > 1800) {
          return jsonEncode({
            'ok': false,
            'error': 'seconds 必须是 1 到 1800 之间的整数',
          });
        }
        final label = rawLabel.isEmpty ? '计时' : rawLabel;
        _startTimer(label: label, seconds: seconds, cue: cue);
        return jsonEncode({
          'ok': true,
          'status': 'running',
          'seconds': seconds,
          'label': label,
          'note': '真秒表已在手机后台启动，你现在可以先简短提示动作姿态后安静等待；'
              '中途用户仍可随时说话打断或让你取消计时，计时满秒时系统会自动通知你开口提醒用户。',
        });

      case 'cancel':
        return _cancelTimer(rawLabel);

      case 'status':
        return _timerStatus(rawLabel);

      default:
        return jsonEncode({
          'ok': false,
          'error': '不支持的 action：$action，请使用 start、cancel 或 status',
        });
    }
  }

  static int? _parseSeconds(Object? raw) {
    if (raw is int) return raw;
    if (raw is num && raw.isFinite && raw == raw.roundToDouble()) {
      return raw.toInt();
    }
    return null;
  }

  void _startTimer({
    required String label,
    required int seconds,
    String? cue,
  }) {
    final existing = _timers.remove(label);
    existing?.timer.cancel();

    while (_timers.length >= maxTimers && _timers.isNotEmpty) {
      final oldestKey = _timers.keys.first;
      _timers.remove(oldestKey)?.timer.cancel();
      _log.info('MOSS 秒表达到上限($maxTimers)，已覆盖最早计时「$oldestKey」');
    }

    late final _ActiveMossTimer entry;
    entry = _ActiveMossTimer(
      label: label,
      seconds: seconds,
      cue: cue,
      endsAt: _now().add(Duration(seconds: seconds)),
      timer: Timer(Duration(seconds: seconds), () {
        if (_disposed) return;
        final current = _timers[label];
        if (!identical(current, entry)) return;
        _timers.remove(label);
        final reminder = cue ?? '可以放松或换边/进入下一步';
        final anchorSuffix =
            (_activeWorkoutAnchor != null && _activeWorkoutAnchor!.isNotEmpty)
                ? '【当前训练单锚点：$_activeWorkoutAnchor】请自然提醒用户这一组到点休息，若本组已完成请调 i_action(watchout_item: workout_advance) 推进到下一组/下一项。'
                : '';
        final instructions = '【系统秒表到点】「$label」（$seconds秒）计时刚刚结束。'
            '请用你自己的自然口吻简短提醒用户时间到了（$reminder），不要念系统标签。'
            '$anchorSuffix';
        _sendEvent(
          'response.create',
          MossLiveProtocol.responseCreateInstructions(
            instructions: instructions,
            interrupt: false,
          ),
        );
      }),
    );
    _timers[label] = entry;
  }

  String _cancelTimer(String rawLabel) {
    if (rawLabel.isNotEmpty) {
      final removed = _timers.remove(rawLabel);
      if (removed == null) {
        return jsonEncode({
          'ok': false,
          'status': 'not_found',
          'label': rawLabel,
          'active_labels': _timers.keys.toList(),
        });
      }
      removed.timer.cancel();
      return jsonEncode({
        'ok': true,
        'status': 'cancelled',
        'cancelled': [rawLabel],
        'remaining_count': _timers.length,
      });
    }

    if (_timers.isEmpty) {
      return jsonEncode({
        'ok': true,
        'status': 'no_active_timers',
        'cancelled': const <String>[],
      });
    }

    final cancelled = _timers.keys.toList();
    for (final entry in _timers.values) {
      entry.timer.cancel();
    }
    _timers.clear();
    return jsonEncode({
      'ok': true,
      'status': 'cancelled',
      'cancelled': cancelled,
      'remaining_count': 0,
    });
  }

  String _timerStatus(String rawLabel) {
    final now = _now();
    final active = [
      for (final entry in _timers.values)
        if (rawLabel.isEmpty || entry.label == rawLabel)
          {
            'label': entry.label,
            'seconds': entry.seconds,
            'remaining_seconds':
                entry.endsAt.difference(now).inSeconds.clamp(0, entry.seconds),
            if (entry.cue != null) 'cue': entry.cue,
          },
    ];
    return jsonEncode({
      'ok': true,
      'status': active.isEmpty ? 'idle' : 'running',
      'timers': active,
    });
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _activeWorkoutAnchor = null;
    for (final entry in _timers.values) {
      entry.timer.cancel();
    }
    _timers.clear();
    _pendingItemCreatedCallIds.clear();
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

  static String _clipOutput(String text) {
    if (text.length <= _maxOutputChars) return text;
    return '${text.substring(0, _maxOutputChars)}$_truncationNotice';
  }
}

class _ActiveMossTimer {
  const _ActiveMossTimer({
    required this.label,
    required this.seconds,
    required this.cue,
    required this.endsAt,
    required this.timer,
  });

  final String label;
  final int seconds;
  final String? cue;
  final DateTime endsAt;
  final Timer timer;
}
