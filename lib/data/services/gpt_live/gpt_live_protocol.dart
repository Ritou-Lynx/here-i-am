import 'dart:convert';

import 'package:http/http.dart' as http;

/// OpenAI GPT-Live 协议层：建会话请求、解析数据通道事件、把转写增量拼成轮次。
/// 不碰 WebRTC 和 UI，方便单测。
///
/// 接口：POST https://api.openai.com/v1/live/sessions，body
/// `{session: {...}, transport: {type: "webrtc", sdp: <offer>}}`，201 返回
/// `{session: {id}, transport: {type: "webrtc", sdp: <answer>}}`。
/// 事件走名为 `oai-events` 的数据通道。
class GptLiveProtocol {
  GptLiveProtocol._();

  static const endpoint = 'https://api.openai.com/v1/live/sessions';
  /// `gpt-live-1` 已宣布停用（2027-06-01），新会话用 1.1。接口形状不变。
  static const model = 'gpt-live-1.1';
  static const dataChannelLabel = 'oai-events';
  static const defaultVoice = 'marin';
  static const clientDelegationMode = 'client';
  static const delegateInstructions =
      '你是语音通话的后台助手，结果会被前台转述给用户；用中文；先给结论，控制在 3 到 5 句；不要列表、Markdown 和链接；需要最新信息时用联网搜索；查不到就直说，不编造。';

  /// 服务端上限：instructions 16384 token、input 128 条且合计 8192 token。
  /// 这里按字符保守截断（中文 1 字约 1 token 以上）。
  static const maxInstructionChars = 12000;
  static const maxHistoryMessages = 40;
  static const maxHistoryChars = 6000;
  static const maxCommentaryChars = 450;
  static const maxThinkingChars = 400;

  static Map<String, dynamic> buildSessionRequest({
    required String offerSdp,
    required String instructions,
    List<GptLiveHistoryMessage> history = const [],
    String voice = defaultVoice,
    String? delegateModel,
  }) {
    final delegation = _buildDelegationConfig(delegateModel);
    return {
      'session': {
        'model': model,
        'instructions': _clip(instructions, maxInstructionChars),
        'audio': {
          'output': {'voice': normalizeVoice(voice)},
        },
        if (delegation != null) 'delegation': delegation,
        if (history.isNotEmpty)
          'input': [
            for (final m in trimHistory(history))
              {
                'type': 'message',
                'role': m.role,
                'content': [
                  {
                    'type': m.role == 'assistant'
                        ? 'output_text'
                        : 'input_text',
                    'text': m.content,
                  },
                ],
              },
          ],
      },
      'transport': {'type': 'webrtc', 'sdp': offerSdp},
    };
  }

  /// API 内置声音（ChatGPT App 里的 ember、hanul 等不在其中）。
  static const builtInVoices = {
    'alloy',
    'ash',
    'ballad',
    'beacon',
    'bossa',
    'cedar',
    'cinder',
    'coral',
    'delta',
    'echo',
    'gleam',
    'marin',
    'meridian',
    'quartz',
    'ripple',
    'sage',
    'shida',
    'shimmer',
    'stone',
    'tempo',
    'verse',
    'vesper',
    'willow',
  };

  /// 填了不支持的声音名时退回默认，免得整通电话建不起来。
  static String normalizeVoice(String voice) {
    final v = voice.trim().toLowerCase();
    return builtInVoices.contains(v) ? v : defaultVoice;
  }

  /// 只留最近的、总字数在上限内的消息，保持时间正序。
  static List<GptLiveHistoryMessage> trimHistory(
    List<GptLiveHistoryMessage> history,
  ) {
    final kept = <GptLiveHistoryMessage>[];
    var chars = 0;
    for (final m in history.reversed) {
      final content = m.content.trim();
      if (content.isEmpty) continue;
      if (kept.length >= maxHistoryMessages) break;
      if (chars + content.length > maxHistoryChars) break;
      chars += content.length;
      kept.add(GptLiveHistoryMessage(m.role, content));
    }
    return kept.reversed.toList();
  }

  /// 建会话，返回 SDP answer 和会话 id；失败抛 [GptLiveException]。
  static Future<GptLiveSessionCreated> createSession({
    required String apiKey,
    required Map<String, dynamic> body,
    http.Client? client,
    Duration timeout = const Duration(seconds: 15),
  }) async {
    final c = client ?? http.Client();
    try {
      final resp = await c
          .post(
            Uri.parse(endpoint),
            headers: {
              'Authorization': 'Bearer $apiKey',
              'Content-Type': 'application/json',
            },
            body: jsonEncode(body),
          )
          .timeout(timeout);
      if (resp.statusCode != 200 && resp.statusCode != 201) {
        throw GptLiveException(
          'http_${resp.statusCode}',
          _errorMessage(resp.body),
        );
      }
      final json = jsonDecode(utf8.decode(resp.bodyBytes));
      final sdp = _dig(json, 'transport', 'sdp');
      final id = _dig(json, 'session', 'id');
      if (sdp is! String || sdp.isEmpty) {
        throw const GptLiveException('no_sdp', '服务端没有返回 SDP');
      }
      return GptLiveSessionCreated(
        id: id is String ? id : null,
        answerSdp: sdp,
      );
    } finally {
      if (client == null) c.close();
    }
  }

  static String closeEvent() => jsonEncode({'type': 'session.close'});

  static Map<String, dynamic>? _buildDelegationConfig(String? delegateModel) {
    if (delegateModel == null || delegateModel.isEmpty) return null;
    if (delegateModel == clientDelegationMode) {
      return const {'type': clientDelegationMode};
    }
    return {
      'type': 'responses',
      'responses': {
        'model': delegateModel,
        'instructions': delegateInstructions,
        'tools': [
          {'type': 'web_search'},
        ],
        'tool_choice': 'auto',
      },
    };
  }

  /// 让模型把一段话说出来（可意译）。用于“她先开口”或客户端委托返回结果：
  /// 官方建议建会话时放一条 developer 开场说明，session.started 之后再发一次 commentary；
  /// 客户端委托场景传入对应的 [delegationId]。内容上限 500 token，这里按字符截断。
  static String commentaryEvent(String content, {String? delegationId}) =>
      jsonEncode({
        'type': 'session.commentary.append',
        'delegation_id': delegationId,
        'content': _clip(content, maxCommentaryChars),
      });

  /// 给模型补充后台处理进度或静默思考上下文，不直接要求朗读。
  static String thinkingEvent(String content, {String? delegationId}) =>
      jsonEncode({
        'type': 'session.thinking.append',
        'delegation_id': delegationId,
        'content': _clip(content, maxThinkingChars),
      });

  /// 催睡来电：接通后让她先开口的那句提示（developer 消息和 commentary 共用）。
  static String nudgeGreeting(String reason) {
    final r = reason.trim();
    return '电话刚接通，是你主动打过来的催睡电话，请你先开口。'
        '${r.isEmpty ? '' : '起因：$r'}'
        '用一两句话问怎么还醒着、在干嘛，然后停下来听对方说。';
  }

  static String? _errorMessage(String body) {
    try {
      final json = jsonDecode(body);
      final msg = _dig(json, 'error', 'message');
      if (msg is String) return msg;
    } catch (_) {}
    return null;
  }

  static Object? _dig(Object? json, String a, String b) {
    if (json is! Map) return null;
    final inner = json[a];
    return inner is Map ? inner[b] : null;
  }

  static String _clip(String s, int max) =>
      s.length <= max ? s : s.substring(0, max);
}

class GptLiveHistoryMessage {
  const GptLiveHistoryMessage(this.role, this.content);

  /// developer / user / assistant
  final String role;
  final String content;
}

class GptLiveSessionCreated {
  const GptLiveSessionCreated({required this.id, required this.answerSdp});
  final String? id;
  final String answerSdp;
}

class GptLiveException implements Exception {
  const GptLiveException(this.code, [this.detail]);
  final String code;
  final String? detail;

  @override
  String toString() =>
      'GptLiveException($code${detail != null ? ': $detail' : ''})';
}

/// 数据通道上的服务端事件，只解析通话需要的几种。
sealed class GptLiveEvent {
  const GptLiveEvent();

  static GptLiveEvent? parse(String raw) {
    Map<String, dynamic> json;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      json = decoded.cast<String, dynamic>();
    } catch (_) {
      return null;
    }
    switch (json['type']) {
      case 'session.started':
        return const GptLiveStarted();
      case 'session.input_transcript.delta':
        return GptLiveTranscriptDelta(
          fromUser: true,
          delta: json['delta'] as String? ?? '',
          startMs: (json['start_ms'] as num?)?.toInt(),
        );
      case 'session.output_transcript.delta':
        return GptLiveTranscriptDelta(
          fromUser: false,
          delta: json['delta'] as String? ?? '',
          startMs: (json['start_ms'] as num?)?.toInt(),
        );
      case 'session.usage.updated':
        return GptLiveUsage(
          (GptLiveProtocol._dig(json, 'usage', 'seconds') as num?)?.toInt() ??
              0,
        );
      case 'session.closed':
        return GptLiveClosed(
          reason: json['reason'] as String?,
          seconds: (GptLiveProtocol._dig(json, 'usage', 'seconds') as num?)
              ?.toInt(),
        );
      case 'session.delegation.created':
        final delegationId = _extractDelegationId(json);
        if (delegationId == null) return null;
        return GptLiveDelegationCreated(
          delegationId: delegationId,
          requestText: _extractDelegationText(json),
        );
      case 'session.delegation.cancelled':
        final delegationId = _extractDelegationId(json);
        if (delegationId == null) return null;
        return GptLiveDelegationCancelled(delegationId: delegationId);
      case 'error':
        final err = json['error'];
        return GptLiveError(
          code: err is Map ? err['code'] as String? : null,
          message: err is Map ? err['message'] as String? : null,
        );
      default:
        return null;
    }
  }

  static String? _extractDelegationId(Map<String, dynamic> json) {
    final top = json['delegation_id'];
    if (top is String && top.trim().isNotEmpty) return top.trim();

    final delegation = json['delegation'];
    if (delegation is Map) {
      for (final key in const ['id', 'delegation_id']) {
        final v = delegation[key];
        if (v is String && v.trim().isNotEmpty) return v.trim();
      }
    }

    final fallbackId = json['id'];
    if (fallbackId is String && fallbackId.trim().isNotEmpty) {
      return fallbackId.trim();
    }
    return null;
  }

  static String? _extractDelegationText(Map<String, dynamic> json) {
    const keys = [
      'instructions',
      'prompt',
      'input',
      'query',
      'request',
      'content',
      'text',
    ];
    final delegation = json['delegation'];
    if (delegation is Map) {
      for (final key in keys) {
        final extracted = _extractTextValue(delegation[key]);
        if (extracted != null) return extracted;
      }
    }
    for (final key in keys) {
      final extracted = _extractTextValue(json[key]);
      if (extracted != null) return extracted;
    }
    return null;
  }

  static String? _extractTextValue(Object? value) {
    if (value is String) {
      final trimmed = value.trim();
      return trimmed.isEmpty ? null : trimmed;
    }
    if (value is List) {
      final parts = <String>[];
      for (final item in value) {
        if (item is String && item.trim().isNotEmpty) {
          parts.add(item.trim());
        } else if (item is Map) {
          final text = item['text'] ?? item['content'];
          if (text is String && text.trim().isNotEmpty) {
            parts.add(text.trim());
          }
        }
      }
      if (parts.isNotEmpty) return parts.join('\n');
    }
    return null;
  }
}

class GptLiveStarted extends GptLiveEvent {
  const GptLiveStarted();
}

class GptLiveTranscriptDelta extends GptLiveEvent {
  const GptLiveTranscriptDelta({
    required this.fromUser,
    required this.delta,
    this.startMs,
  });
  final bool fromUser;
  final String delta;
  final int? startMs;
}

class GptLiveUsage extends GptLiveEvent {
  const GptLiveUsage(this.seconds);
  final int seconds;
}

class GptLiveClosed extends GptLiveEvent {
  const GptLiveClosed({this.reason, this.seconds});
  final String? reason;
  final int? seconds;
}

class GptLiveDelegationCreated extends GptLiveEvent {
  const GptLiveDelegationCreated({
    required this.delegationId,
    this.requestText,
  });
  final String delegationId;
  final String? requestText;
}

class GptLiveDelegationCancelled extends GptLiveEvent {
  const GptLiveDelegationCancelled({required this.delegationId});
  final String delegationId;
}

class GptLiveError extends GptLiveEvent {
  const GptLiveError({this.code, this.message});
  final String? code;
  final String? message;
}

/// 把转写增量拼成轮次。服务端没有“一轮结束”事件，按说话方切换来分轮：
/// 用户的增量接在用户轮上，林埃的接在林埃轮上，换人就开新轮。
class GptLiveTranscript {
  final List<GptLiveTurn> turns = [];

  void add(GptLiveTranscriptDelta d, {bool forceNew = false}) {
    if (d.delta.isEmpty) return;
    if (!forceNew && turns.isNotEmpty && turns.last.fromUser == d.fromUser) {
      turns.last.text.write(d.delta);
    } else {
      turns.add(
        GptLiveTurn(fromUser: d.fromUser, at: DateTime.now())
          ..text.write(d.delta),
      );
    }
  }

  /// Gemini 的转写可能是增量，也可能是越来越长的整句；MOSS 每次都是整句。
  void addFlexible({
    required bool fromUser,
    required String text,
    bool forceNew = false,
    bool replace = false,
    int? turnOrder,
  }) {
    if (text.isEmpty) return;
    // 阶跃用户转写可能晚于回复首字，仍然要回填到原来的话轮。
    if (turnOrder != null) {
      final index = turns.lastIndexWhere((t) => (t.order ?? -1) <= turnOrder);
      if (index < 0 || turns[index].order != turnOrder) {
        turns.insert(index + 1,
            GptLiveTurn(fromUser: fromUser, at: DateTime.now(), order: turnOrder)
              ..text.write(text));
      } else {
        turns[index].text
          ..clear()
          ..write(text);
      }
      return;
    }
    final same = !forceNew &&
        turns.isNotEmpty &&
        turns.last.fromUser == fromUser;
    if (same && (replace || text.startsWith(turns.last.text.toString()))) {
      turns.last.text
        ..clear()
        ..write(text);
      return;
    }
    if (replace) {
      turns.add(
        GptLiveTurn(fromUser: fromUser, at: DateTime.now())..text.write(text),
      );
      return;
    }
    add(
      GptLiveTranscriptDelta(fromUser: fromUser, delta: text),
      forceNew: forceNew,
    );
  }

  /// 去掉空白轮，供写回聊天记录。
  List<GptLiveTurn> get finished =>
      turns.where((t) => t.text.toString().trim().isNotEmpty).toList();

  /// 当前通话中可展示的非空转写轮次，调用方不可修改内部列表。
  List<GptLiveTurn> get visibleTurns => List.unmodifiable(finished);

  String get lastLine {
    if (turns.isEmpty) return '';
    return turns.last.text.toString().trim();
  }
}

class GptLiveTurn {
  GptLiveTurn({required this.fromUser, required this.at, this.order});
  final int? order;
  final bool fromUser;
  final DateTime at;
  final StringBuffer text = StringBuffer();
}
