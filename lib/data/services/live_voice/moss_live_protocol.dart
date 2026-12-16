import 'dart:convert';
import 'dart:typed_data';

import 'live_voice_persona.dart';
import 'live_voice_provider.dart';
import 'moss_live_voice.dart';

/// MOSS Live 实时通话。查询参数只带 model，密钥只放在握手头。
class MossLiveProtocol {
  MossLiveProtocol._();

  static const inputSampleRate = 16000;
  static const outputSampleRate = 48000;
  static const audioTag = 0x00;

  static Uri endpoint() => Uri.parse('wss://api.mosi.cn/v1/realtime').replace(
        queryParameters: {'model': LiveVoiceProvider.mossLive.modelId},
      );

  static Map<String, String> headers(String apiKey) => {
        'Authorization': 'Bearer $apiKey',
      };

  /// 建会话。上游现在要求带 `memory_scope`，少了这条会整条拒绝。
  static String attachSession() => jsonEncode({
        'action': 'attach_session',
        'session_id': null,
        'memory_scope': 'session',
      });

  static String changeVoice(String voiceId) => jsonEncode({
        'action': 'change_voice',
        'voice_name': voiceId,
      });

  static const maxResponseInstructionChars = 4000;
  static var _eventSeq = 0;

  static String nextEventId() =>
      'evt_${DateTime.now().millisecondsSinceEpoch}_${++_eventSeq}';

  /// 音色单独协商，session.update 发送身份、通话规则与可选前台工具列表。
  static Map<String, dynamic> sessionUpdate(
    MossPersona persona, {
    List<Map<String, dynamic>> tools = const [],
  }) {
    return {
      'action': 'session.update',
      'session': {
        'persona': {
          'name': persona.name,
          'aliases': persona.aliases,
          'prompt': persona.prompt,
        },
        'instructions': persona.instructions,
        if (tools.isNotEmpty) 'tools': tools,
      },
    };
  }

  /// 第 1 步：把工具执行结果写入对话上下文，等待 `conversation.item.created` 确认。
  static String functionCallOutput({
    required String callId,
    required String output,
  }) =>
      jsonEncode({
        'action': 'conversation.item.create',
        'item': {
          'type': 'function_call_output',
          'call_id': callId,
          'output': output,
        },
      });

  /// 第 2 步：收到对应 `call_id` 的 `conversation.item.created` 后请求续答。
  /// 官方规范禁止在此与 `speech` / `instructions` / `interrupt` 同用。
  static String responseCreateCallIds(List<String> callIds) => jsonEncode({
        'action': 'response.create',
        'response': {
          'call_ids': callIds,
        },
      });

  /// 主动触发模型开口（催睡开场白、秒表到点提醒、旁路提醒）。
  static String responseCreateInstructions({
    required String instructions,
    bool interrupt = false,
    String? eventId,
  }) {
    final clipped = instructions.length <= maxResponseInstructionChars
        ? instructions
        : instructions.substring(0, maxResponseInstructionChars);
    return jsonEncode({
      'action': 'response.create',
      'event_id': (eventId != null && eventId.isNotEmpty)
          ? eventId
          : nextEventId(),
      'response': {
        'instructions': clipped,
        'interrupt': interrupt,
      },
    });
  }

  static String mediaMode() => jsonEncode({
        'action': 'media.mode',
        'binary_protocol': 'tagged-v1',
      });

  static String micState({required bool enabled}) => jsonEncode({
        'action': 'mic_state',
        'enabled': enabled,
      });

  static String closeSession() => jsonEncode({'action': 'session.close'});

  static String playbackChunkCompleted(MossAudioContext context) =>
      jsonEncode({
        'action': 'playback.chunk.completed',
        'run_id': context.runId,
        'turn_id': context.turnId,
        'chunk_id': context.chunkId,
      });

  static String playbackCompleted(MossAudioContext context) => jsonEncode({
        'action': 'playback.completed',
        'run_id': context.runId,
        'turn_id': context.turnId,
      });

  static String playbackStopped({
    required String runId,
    required String turnId,
    required int playedAudioMs,
  }) =>
      jsonEncode({
        'action': 'playback.stopped',
        'run_id': runId,
        'turn_id': turnId,
        'played_audio_ms': playedAudioMs,
      });

  /// 上行音频：tagged-v1 的第一个字节是 0x00，后面是 16 kHz PCM S16LE。
  static Uint8List tagAudio(Uint8List pcm) {
    final out = Uint8List(pcm.length + 1);
    out[0] = audioTag;
    out.setRange(1, out.length, pcm);
    return out;
  }

  static MossLiveServerEvent? parse(String raw) {
    Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } catch (_) {
      return null;
    }
    if (decoded is! Map) return null;
    final json = decoded.cast<String, dynamic>();
    final action = json['action'];
    if (action is! String || action.isEmpty) return null;
    final data = json['data'];
    final map = data is Map ? data.cast<String, dynamic>() : null;
    final item = map?['item'] is Map
        ? (map!['item'] as Map).cast<String, dynamic>()
        : null;
    return MossLiveServerEvent(
      action: action,
      sessionId: _string(map?['session_id']),
      voiceId: _string(map?['name']),
      error: _errorText(map?['error'] ?? json['error']),
      text: _extractTranscriptText(action, map),
      responseFallbackText: _extractResponseFallbackText(action, map),
      closeReason:
          _string(map?['reason'] ?? map?['close_reason'] ?? json['reason']),
      audioContext: MossAudioContext.from(map),
      playedReason: _string(map?['reason']),
      callId: _string(map?['call_id']),
      functionCalls: _parseFunctionCalls(action, map),
      createdItemType: _string(item?['type']),
      createdItemCallId: _string(item?['call_id']),
    );
  }

  static String? _extractTranscriptText(
    String action,
    Map<String, dynamic>? map,
  ) {
    if (map == null) return null;
    final direct = _string(map['text']) ?? _string(map['transcript']);
    if (direct != null) return direct;
    final delta = map['delta'];
    if (action.endsWith('.delta')) {
      return (delta is String && delta.isNotEmpty) ? delta : null;
    }
    return _string(delta);
  }

  static String? _extractResponseFallbackText(
    String action,
    Map<String, dynamic>? map,
  ) {
    if (action != 'response.done' || map == null) return null;
    final response = map['response'];
    if (response is! Map) return null;
    final output = response['output'];
    if (output is! List) return null;
    final parts = <String>[];
    for (final entry in output) {
      if (entry is! Map) continue;
      final type = entry['type'];
      if (type == 'function_call') continue;
      final direct = _string(entry['transcript']) ?? _string(entry['text']);
      if (direct != null) parts.add(direct);
      final content = entry['content'];
      if (content is List) {
        for (final part in content) {
          if (part is Map) {
            final t = _string(part['transcript']) ?? _string(part['text']);
            if (t != null) parts.add(t);
          }
        }
      }
    }
    if (parts.isEmpty) return null;
    return parts.join('\n');
  }

  static List<MossFunctionCall> _parseFunctionCalls(
    String action,
    Map<String, dynamic>? data,
  ) {
    if (data == null) return const [];
    if (action == 'response.function_call_arguments.done') {
      final call = MossFunctionCall.fromMap(data);
      return call == null ? const [] : [call];
    }
    if (action != 'response.done') return const [];
    final response = data['response'];
    if (response is! Map) return const [];
    final output = response['output'];
    if (output is! List) return const [];
    final calls = <MossFunctionCall>[];
    for (final entry in output) {
      if (entry is Map && entry['type'] == 'function_call') {
        final call = MossFunctionCall.fromMap(entry.cast<String, dynamic>());
        if (call != null) calls.add(call);
      }
    }
    return calls;
  }

  static String? _string(Object? value) {
    if (value is! String) return null;
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  static String? _errorText(Object? error) {
    if (error == null) return null;
    if (error is String) return _string(error);
    if (error is Map) {
      final code = error['code'];
      final message = error['message'];
      final text = [
        if (code is String && code.isNotEmpty) code,
        if (message is String && message.isNotEmpty) message,
      ].join(' ');
      return text.isEmpty ? null : text;
    }
    return null;
  }
}

class MossAudioContext {
  const MossAudioContext({
    required this.runId,
    required this.turnId,
    required this.chunkId,
  });

  final String runId;
  final String turnId;
  final String chunkId;

  static MossAudioContext? from(Map<String, dynamic>? data) {
    if (data == null) return null;
    final runId = data['run_id'];
    final turnId = data['turn_id'];
    final chunkId = data['chunk_id'];
    if (runId is! String || turnId is! String || chunkId is! String) {
      return null;
    }
    if (runId.isEmpty || turnId.isEmpty || chunkId.isEmpty) return null;
    return MossAudioContext(runId: runId, turnId: turnId, chunkId: chunkId);
  }
}

class MossFunctionCall {
  const MossFunctionCall({
    required this.callId,
    required this.name,
    required this.argumentsJson,
    this.taskId,
    this.revision,
    this.executionMode,
  });

  final String callId;
  final String name;
  final String argumentsJson;
  final String? taskId;
  final int? revision;
  final String? executionMode;

  static MossFunctionCall? fromMap(Map<String, dynamic>? map) {
    if (map == null) return null;
    final callId = map['call_id'];
    final name = map['name'];
    if (callId is! String || callId.trim().isEmpty) return null;
    if (name is! String || name.trim().isEmpty) return null;
    final rawArgs = map['arguments'];
    final String argumentsJson;
    if (rawArgs is String) {
      argumentsJson = rawArgs;
    } else if (rawArgs is Map) {
      argumentsJson = jsonEncode(rawArgs);
    } else {
      argumentsJson = '{}';
    }
    final taskId = map['task_id'];
    final revision = map['revision'];
    final executionMode = map['execution_mode'];
    return MossFunctionCall(
      callId: callId.trim(),
      name: name.trim(),
      argumentsJson: argumentsJson,
      taskId: taskId is String && taskId.trim().isNotEmpty
          ? taskId.trim()
          : null,
      revision: revision is int
          ? revision
          : (revision is num ? revision.toInt() : null),
      executionMode: executionMode is String && executionMode.trim().isNotEmpty
          ? executionMode.trim()
          : null,
    );
  }
}

class MossLiveServerEvent {
  const MossLiveServerEvent({
    required this.action,
    this.sessionId,
    this.voiceId,
    this.error,
    this.text,
    this.responseFallbackText,
    this.closeReason,
    this.audioContext,
    this.playedReason,
    this.callId,
    this.functionCalls = const [],
    this.createdItemType,
    this.createdItemCallId,
  });

  final String action;
  final String? sessionId;
  final String? voiceId;
  final String? error;
  final String? text;
  final String? responseFallbackText;
  final String? closeReason;
  final MossAudioContext? audioContext;
  final String? playedReason;
  final String? callId;
  final List<MossFunctionCall> functionCalls;
  final String? createdItemType;
  final String? createdItemCallId;

  bool get attached => action == 'session_attached';
  bool get sessionUpdated => action == 'session.updated';
  bool get inputTranscript =>
      action == 'input.transcript.updated' ||
      action == 'input.transcript.done' ||
      action == 'input.transcript.delta' ||
      action == 'conversation.item.input_audio_transcription.delta' ||
      action == 'conversation.item.input_audio_transcription.completed';
  bool get outputTranscript =>
      action == 'output.transcript.updated' ||
      action == 'output.transcript.done' ||
      action == 'output.transcript.delta' ||
      action == 'response.audio_transcript.delta' ||
      action == 'response.audio_transcript.done' ||
      action == 'response.output_text.delta' ||
      action == 'response.output_text.done';
  bool get isTranscriptDelta => action.endsWith('.delta');
  bool get isTranscriptFinal =>
      action.endsWith('.done') || action.endsWith('.completed');
  bool get audioContextEvent => action == 'response.audio.context';
  bool get audioStop => action == 'response.audio.stop';
  bool get interrupted => action == 'response.interrupted';
  bool get closed => action == 'session.closed';
  bool get paused => action == 'session.paused';
  bool get resumed => action == 'session.resumed';

  static bool isFatalMidCallError(String? error) {
    if (error == null || error.trim().isEmpty) return false;
    final lower = error.toLowerCase();
    const fatalMarkers = <String>[
      'unauthorized',
      'invalid_api_key',
      'authentication',
      'forbidden',
      'insufficient_quota',
      'billing',
      'quota',
      'balance',
      'session_expired',
      'session_not_found',
      'session_closed',
      'max_duration',
      'connection_expired',
    ];
    return fatalMarkers.any(lower.contains);
  }
  bool get isFunctionCallArgumentsDone =>
      action == 'response.function_call_arguments.done';
  bool get isResponseDone => action == 'response.done';
  bool get isFunctionCallCancelRequested =>
      action == 'response.function_call.cancel_requested';
  bool get isConversationItemCreated => action == 'conversation.item.created';
  bool get isFunctionCallOutputCreated =>
      isConversationItemCreated &&
      createdItemType == 'function_call_output' &&
      createdItemCallId != null;
}

enum _MossStep { attach, voice, update, ready, failed }

/// 通话和设置页自检使用相同的顺序。未收到匹配的音色回执时不能开麦。
class MossLiveHandshake {
  MossLiveHandshake({
    required this.voice,
    required this.persona,
    required this.micEnabled,
    required this.send,
    required this.onReady,
    required this.onError,
    this.tools = const [],
  });

  final MossLiveVoice voice;
  final MossPersona persona;
  final bool micEnabled;
  final void Function(String action, String payload) send;
  final void Function() onReady;
  final void Function(String message) onError;
  final List<Map<String, dynamic>> tools;
  var _step = _MossStep.attach;

  String get step => switch (_step) {
        _MossStep.attach => 'attach_session',
        _MossStep.voice => 'change_voice（${voice.label}）',
        _MossStep.update => 'session.update',
        _MossStep.ready => '媒体模式和麦克风状态',
        _MossStep.failed => '连接失败',
      };

  void _fail(String message) {
    _step = _MossStep.failed;
    onError(message);
  }

  /// 返回 false 时交由通话层处理转写、媒体、挂断等事件。
  bool handle(MossLiveServerEvent event) {
    if (_step == _MossStep.failed) return true;
    if (_step == _MossStep.ready && micEnabled) return false;
    if (event.error != null || event.action == 'error') {
      final where = _step == _MossStep.ready && micEnabled ? '通话' : step;
      _fail('MOSS 在 $where 时拒绝了请求：${event.error ?? '未知错误'}');
      return true;
    }
    if (_step == _MossStep.ready) return false;
    if (event.closed) {
      _fail('MOSS 在 $step 时结束了会话。');
    } else if (_step == _MossStep.attach && event.attached) {
      final id = voice.id;
      if (id == null) {
        _update();
      } else {
        _step = _MossStep.voice;
        send('change_voice', MossLiveProtocol.changeVoice(id));
      }
    } else if (_step == _MossStep.voice && event.action == 'voice_changed') {
      if (event.voiceId != voice.id) {
        _fail('MOSS 未确认所选音色${voice.label}，请重试或改用模型默认。');
      } else {
        _update();
      }
    } else if (_step == _MossStep.update && event.sessionUpdated) {
      _step = _MossStep.ready;
      send('media.mode', MossLiveProtocol.mediaMode());
      send('mic_state', MossLiveProtocol.micState(enabled: micEnabled));
      onReady();
    }
    return true;
  }

  void _update() {
    _step = _MossStep.update;
    send(
      'session.update',
      jsonEncode(MossLiveProtocol.sessionUpdate(persona, tools: tools)),
    );
  }
}
