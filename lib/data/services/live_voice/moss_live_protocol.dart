import 'dart:convert';
import 'dart:typed_data';

import 'live_voice_persona.dart';

/// MOSS Live 的 WebSocket 消息。
///
/// 连接 `wss://api.mosi.cn/v1/realtime?model=moss-live-1.0`，
/// 密钥放在握手头 `Authorization: Bearer`。查询参数只带 model。
/// attach_session 要带 `memory_scope`，session.update 的内容放 `session` 字段；
/// session.update 里只允许 persona{name, aliases, prompt} 和 instructions。
class MossLiveProtocol {
  MossLiveProtocol._();

  static const model = 'moss-live-1.0';

  /// 官方文档里现在的实时模型是 1.1（语音 + 视频）。通话路径暂时还用 1.0，
  /// 自检会拿 1.1 试一次：音色字段是不是只有新模型才认。
  static const modelV11 = 'moss-live-1.1';

  static const inputSampleRate = 16000;
  static const outputSampleRate = 48000;
  static const audioTag = 0x00;

  /// [modelId] 为空就用当前在用的模型。查询参数只带 model。
  static Uri endpoint({String? modelId}) {
    return Uri.parse('wss://api.mosi.cn/v1/realtime').replace(
      queryParameters: {'model': modelId ?? model},
    );
  }

  static Map<String, String> headers(String apiKey) => {
        'Authorization': 'Bearer $apiKey',
      };

  /// 建会话。上游现在要求带 `memory_scope`，少了这条会整条拒绝。
  static String attachSession() => jsonEncode({
        'action': 'attach_session',
        'session_id': null,
        'memory_scope': 'session',
      });

  /// 身份和通话规则分两个字段。通话路径不要加 voice_id、tools 或其他键。
  ///
  /// 内容放 `session` 字段：自检确认上游已经不接受旧的 `data` 写法，
  /// 用 `data` 会被回 `invalid_public_request`。
  ///
  /// [extraSessionFields] 只给自检用：上游对未知字段是整条拒绝，所以想确认
  /// 某个字段名认不认，只能把字段名塞进去单独试一次。
  static Map<String, dynamic> sessionUpdate(
    MossPersona persona, {
    Map<String, dynamic>? extraSessionFields,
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
        ...?extraSessionFields,
      },
    };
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
    return MossLiveServerEvent(
      action: action,
      sessionId: _string(map?['session_id']),
      error: _errorText(map?['error'] ?? json['error']),
      text: _string(map?['text']),
      audioContext: MossAudioContext.from(map),
      playedReason: _string(map?['reason']),
    );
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

class MossLiveServerEvent {
  const MossLiveServerEvent({
    required this.action,
    this.sessionId,
    this.error,
    this.text,
    this.audioContext,
    this.playedReason,
  });

  final String action;
  final String? sessionId;
  final String? error;
  final String? text;
  final MossAudioContext? audioContext;
  final String? playedReason;

  bool get attached => action == 'session_attached';
  bool get sessionUpdated => action == 'session.updated';
  bool get inputTranscript =>
      action == 'input.transcript.updated' || action == 'input.transcript.done';
  bool get outputTranscript =>
      action == 'output.transcript.updated' ||
      action == 'output.transcript.done';
  bool get audioContextEvent => action == 'response.audio.context';
  bool get audioStop => action == 'response.audio.stop';
  bool get interrupted => action == 'response.interrupted';
  bool get closed => action == 'session.closed';
}
