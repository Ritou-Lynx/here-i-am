import 'dart:convert';
import 'dart:typed_data';

import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';

/// Gemini Live 4 的 WebSocket 消息。不碰麦克风和播放，方便单测。
///
/// 连接 `wss://generativelanguage.googleapis.com/ws/...BidiGenerateContent?key=`，
/// 第一条必须是 setup。人设放 systemInstruction，最近聊天用 clientContent，
/// 而且 turnComplete 为 false，避免模型把旧聊天当成新的一轮去回答。
class GeminiLiveProtocol {
  GeminiLiveProtocol._();

  static const model = 'models/gemini-4-live';
  static const inputSampleRate = 16000;
  static const defaultOutputSampleRate = 24000;

  static Uri endpoint(String apiKey) {
    return Uri.parse(
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    ).replace(queryParameters: {'key': apiKey});
  }

  /// [voiceName] 为空就不带 speechConfig，用模型默认声音。
  static Map<String, dynamic> setup({
    required String systemInstruction,
    String? voiceName,
  }) {
    final voice = voiceName?.trim() ?? '';
    return {
      'setup': {
        'model': model,
        'generationConfig': {
          'responseModalities': ['AUDIO'],
          if (voice.isNotEmpty)
            'speechConfig': {
              'voiceConfig': {
                'prebuiltVoiceConfig': {'voiceName': voice},
              },
            },
        },
        'systemInstruction': {
          'parts': [
            {'text': systemInstruction},
          ],
        },
        'inputAudioTranscription': <String, dynamic>{},
        'outputAudioTranscription': <String, dynamic>{},
      },
    };
  }

  /// 最近聊天。不写进 systemInstruction。
  static Map<String, dynamic>? historyMessage(
    List<GptLiveHistoryMessage> history,
  ) {
    final turns = <Map<String, dynamic>>[];
    for (final message in GptLiveProtocol.trimHistory(history)) {
      if (message.role == 'developer') continue;
      turns.add({
        'role': message.role == 'assistant' ? 'model' : 'user',
        'parts': [
          {'text': message.content},
        ],
      });
    }
    if (turns.isEmpty) return null;
    return {
      'clientContent': {
        'turns': turns,
        'turnComplete': false,
      },
    };
  }

  static String audioEvent(Uint8List pcm) => jsonEncode({
        'realtimeInput': {
          'audio': {
            'mimeType': 'audio/pcm;rate=$inputSampleRate',
            'data': base64Encode(pcm),
          },
        },
      });

  /// 让她先开口，或补一句通话中的提示。Gemini 没有 GPT-Live 的 commentary 事件。
  static String textCue(String text) => jsonEncode({
        'realtimeInput': {'text': text},
      });

  /// 服务端帧转文本。
  ///
  /// Gemini 的 BidiGenerateContent 把 JSON 放在**二进制帧**里发（文本帧也可能出现），
  /// 所以二进制帧一律按 UTF-8 解，解不出来返回 null。
  /// 不要按大小截断：带 base64 音频的消息远大于几千字节，按大小丢帧等于丢掉全部声音
  /// （上一版就是卡在 4096 字节上限，setupComplete 和第一条转写能过、音频全丢）。
  static String? frameText(dynamic message) {
    if (message is String) return message;
    if (message is List<int>) {
      try {
        final text = utf8.decode(message);
        return text.trim().isEmpty ? null : text;
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  static GeminiLiveServerEvent? parse(String raw) {
    Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } catch (_) {
      return null;
    }
    if (decoded is! Map) return null;
    final json = decoded.cast<String, dynamic>();
    if (json.containsKey('setupComplete')) {
      return const GeminiLiveServerEvent(setupComplete: true);
    }
    final error = _errorText(json['error']);
    if (error != null) return GeminiLiveServerEvent(error: error);
    final content = json['serverContent'];
    if (content is! Map) {
      // 上游会发没有 serverContent 的帧：会话续接句柄、人声活动、空心跳。
      // 不认它们就只剩「解析失败」，真正的坏帧反而被淹没。
      if (json.isEmpty) return const GeminiLiveServerEvent();
      final resumption = json['sessionResumptionUpdate'];
      if (resumption is Map) {
        final handle = resumption['newHandle'];
        return GeminiLiveServerEvent(
          resumptionHandle: handle is String && handle.isNotEmpty ? handle : null,
        );
      }
      final activity = json['voiceActivity'];
      if (activity is Map) {
        final type = activity['type'];
        return GeminiLiveServerEvent(
          voiceActivity: type is String && type.isNotEmpty ? type : null,
        );
      }
      return null;
    }
    final audio = <GeminiLiveAudio>[];
    final modelTurn = content['modelTurn'];
    if (modelTurn is Map) {
      final parts = modelTurn['parts'];
      if (parts is List) {
        for (final part in parts) {
          if (part is! Map) continue;
          final inline = part['inlineData'];
          if (inline is! Map) continue;
          final data = inline['data'];
          if (data is! String || data.isEmpty) continue;
          try {
            audio.add(GeminiLiveAudio(
              pcm: base64Decode(data),
              sampleRate: _sampleRate(inline['mimeType']),
            ));
          } catch (_) {}
        }
      }
    }
    return GeminiLiveServerEvent(
      inputTranscript: _text(content['inputTranscription']),
      outputTranscript: _text(content['outputTranscription']),
      interrupted: content['interrupted'] == true,
      turnComplete: content['turnComplete'] == true,
      audio: audio,
    );
  }

  static int _sampleRate(Object? mime) {
    if (mime is! String) return defaultOutputSampleRate;
    final match = RegExp(r'rate=(\d+)').firstMatch(mime);
    final rate = int.tryParse(match?.group(1) ?? '');
    return (rate == null || rate <= 0) ? defaultOutputSampleRate : rate;
  }

  /// 报错可能是字符串，也可能是 `{code, message, status}`。
  static String? _errorText(Object? error) {
    if (error is String) {
      final trimmed = error.trim();
      return trimmed.isEmpty ? null : trimmed;
    }
    if (error is Map) {
      final message = error['message'];
      final code = error['code'] ?? error['status'];
      final text = [
        if (code != null) '$code',
        if (message is String && message.trim().isNotEmpty) message.trim(),
      ].join(' ');
      return text.isEmpty ? null : text;
    }
    return null;
  }

  static String? _text(Object? node) {
    if (node is String) {
      final trimmed = node.trim();
      return trimmed.isEmpty ? null : node;
    }
    if (node is Map && node['text'] is String) {
      final text = node['text'] as String;
      return text.isEmpty ? null : text;
    }
    return null;
  }
}

class GeminiLiveAudio {
  const GeminiLiveAudio({required this.pcm, required this.sampleRate});
  final Uint8List pcm;
  final int sampleRate;
}

class GeminiLiveServerEvent {
  const GeminiLiveServerEvent({
    this.setupComplete = false,
    this.inputTranscript,
    this.outputTranscript,
    this.interrupted = false,
    this.turnComplete = false,
    this.audio = const [],
    this.error,
    this.voiceActivity,
    this.resumptionHandle,
  });

  final bool setupComplete;
  final String? inputTranscript;
  final String? outputTranscript;
  final bool interrupted;
  final bool turnComplete;
  final List<GeminiLiveAudio> audio;
  final String? error;

  /// `voiceActivity.type`：ACTIVITY_START / ACTIVITY_END，只表示检测到人声起止。
  final String? voiceActivity;

  /// `sessionResumptionUpdate.newHandle`：断线续接用的句柄，本地不用。
  final String? resumptionHandle;
}
