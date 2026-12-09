import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';

/// Haru（higurashi hosted API）全双工通话的传输契约。
///
/// 按官方 Endpoints 文档（2026-12-09 校准）：base `https://api.higurashi.ai/v1`，
/// `Authorization: Bearer`。通话走 **Realtime** 路（支持随呼叫上传参考音频克隆音色）：
/// 1. POST /v1/realtime/calls  multipart：sdp、session、reference_audio(WAV)、reference_card
///    → 201，body 是 answer SDP，Location 头给 /v1/realtime/calls/{id}
/// 2. 音频走 WebRTC Opus track；文本/事件走 events DataChannel（开源约定
///    negotiated id=4；hosted 实测该通道不送消息，字幕缺失、接受纯语音；
///    同 label 多开通道会搅乱 flutter_webrtc 路由，禁止）
/// 3. POST /v1/realtime/calls/{id}/hangup → 204（404/503 也代表已结束）
///
/// 不实现 Live 路（/v1/live/sessions）：它不接受随呼叫上传的参考音频。
/// 幂等靠 offer SDP 的 fingerprint/ice-ufrag 默认键，重试要新建 RTCPeerConnection。
/// region 省略时连东京。
class HaruLiveProtocol {
  HaruLiveProtocol._();

  static const String defaultBaseUrl = 'https://api.higurashi.ai/v1';
  static const String eventsChannelLabel = 'events';
  static const int eventsChannelId = 4;
  static const int systemPromptMaxChars = 4000;

  /// 与服务端默认一致的公网 STUN；没有 TURN 时跨 NAT 靠它收集 srflx 候选。
  static const List<Map<String, Object>> stunServers = [
    {
      'urls': [
        'stun:stun.l.google.com:19302',
        'stun:stun.cloudflare.com:3478',
      ],
    },
  ];

  /// 设置里允许只填 host 或带路径前缀；统一补 scheme、去尾斜杠。
  static String normalizeBaseUrl(String? raw) {
    var text = (raw ?? '').trim();
    if (text.isEmpty) return defaultBaseUrl;
    if (!text.contains('://')) text = 'https://$text';
    while (text.endsWith('/')) {
      text = text.substring(0, text.length - 1);
    }
    return text.isEmpty ? defaultBaseUrl : text;
  }

  static Map<String, String> headers(String apiKey) => {
        'Accept': 'application/json',
        if (apiKey.trim().isNotEmpty) 'Authorization': 'Bearer ${apiKey.trim()}',
      };

  static Uri apiUri(String baseUrl, String path, [Map<String, String>? query]) =>
      Uri.parse('${normalizeBaseUrl(baseUrl)}$path').replace(
        queryParameters: query == null || query.isEmpty ? null : query,
      );

  /// 会话级语言约定：一通电话一种语言（开源只体现在卡模板，hosted 另有
  /// language 参数），不支持对话中自由切换。当前试用英语；改回 'zh' 即恢复中文。
  static const String callLanguage = 'en';

  /// session 只带我们需要的字段：人设卡 + 语言。model 省略用平台默认；
  /// 带 reference_audio 时不能再带 voice_id / character（文档 Constraints）。
  static Map<String, Object?> sessionSettings({
    required String instructions,
    String language = callLanguage,
    String? model,
  }) =>
      {
        'instructions': instructions,
        'language': language,
        if (model != null && model.trim().isNotEmpty) 'model': model.trim(),
      };

  /// reference_card 必发（哪怕空对象）；reference_seconds 省略用 default_seconds。
  static Map<String, Object?> referenceCard({double? referenceSeconds}) => {
        if (referenceSeconds != null) 'reference_seconds': referenceSeconds,
      };

  static String newBoundary() {
    final random = Random();
    final hex = List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    );
    return '----haru${hex.join()}';
  }

  /// multipart body：sdp、session 为无文件名文本 part，reference_audio 在其后。
  static Uint8List realtimeCallBody({
    required String sdp,
    required Map<String, Object?> session,
    required Uint8List wav,
    required Map<String, Object?> referenceCard,
    required String boundary,
  }) {
    final bytes = BytesBuilder();
    void part(String name, String contentType, List<int> payload,
        {String? filename}) {
      bytes.add(utf8.encode('--$boundary\r\n'));
      bytes.add(utf8.encode(
        'Content-Disposition: form-data; name="$name"'
        '${filename == null ? '' : '; filename="$filename"'}\r\n',
      ));
      bytes.add(utf8.encode('Content-Type: $contentType\r\n\r\n'));
      bytes.add(payload);
      bytes.add(utf8.encode('\r\n'));
    }

    part('sdp', 'text/plain', utf8.encode(sdp));
    part('session', 'application/json', utf8.encode(jsonEncode(session)));
    part('reference_audio', 'audio/wav', wav, filename: 'reference.wav');
    part('reference_card', 'application/json',
        utf8.encode(jsonEncode(referenceCard)));
    bytes.add(utf8.encode('--$boundary--\r\n'));
    return bytes.toBytes();
  }

  /// Location: /v1/realtime/calls/{id} → id。
  static String? parseCallId(String? location) {
    if (location == null || location.isEmpty) return null;
    final segments = Uri.parse(location).pathSegments;
    if (segments.isEmpty) return null;
    final id = segments.last;
    return id.isEmpty ? null : id;
  }

  /// events 通道上的一条服务端事件；认不出的类型返回 null 而不是抛。
  static HaruLiveEvent? parseEvent(String raw) {
    final Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } on FormatException {
      return null;
    }
    if (decoded is! Map) return null;
    final map = decoded.cast<String, Object?>();
    final type = map['type'];
    if (type is! String || type.isEmpty) return null;
    return HaruLiveEvent(
      type: type,
      text: map['text'] is String ? map['text'] as String : null,
      message: map['message'] is String ? map['message'] as String : null,
      lagMs: map['lag_ms'] is num ? (map['lag_ms'] as num).toDouble() : null,
    );
  }

  // ---------------------------------------------------------------- REST

  /// 建 Realtime 呼叫：multipart 上去，answer SDP 和呼叫 id 回来。
  static Future<HaruCallTicket> startRealtimeCall({
    required String baseUrl,
    required String apiKey,
    required String sdp,
    required Map<String, Object?> session,
    required Uint8List wav,
    Map<String, Object?> referenceCard = const {},
    String? region,
  }) async {
    final boundary = newBoundary();
    final result = await _send(
      'POST',
      apiUri(baseUrl, '/realtime/calls',
          region == null ? null : {'region': region}),
      apiKey: apiKey,
      bytes: realtimeCallBody(
        sdp: sdp,
        session: session,
        wav: wav,
        referenceCard: referenceCard,
        boundary: boundary,
      ),
      contentType: 'multipart/form-data; boundary=$boundary',
      timeout: const Duration(seconds: 60),
      okStatuses: const {201},
    );
    final callId = parseCallId(result.headers['location']);
    if (callId == null || result.body.trim().isEmpty) {
      throw const GptLiveException(
        'bad_response',
        '建呼叫后没拿到 answer SDP 或呼叫 id',
      );
    }
    return HaruCallTicket(callId: callId, answerSdp: result.body);
  }

  /// 挂断。文档：204 成功；404（含已结束）和刚结束时的 503 也都代表呼叫已结束。
  static Future<void> hangupRealtime({
    required String baseUrl,
    required String apiKey,
    required String callId,
  }) async {
    await _send(
      'POST',
      apiUri(baseUrl, '/realtime/calls/$callId/hangup'),
      apiKey: apiKey,
      okStatuses: const {204, 404, 503},
    );
  }

  /// 参考音频的硬限制（WAV、24kHz、时长/体积/人设长度）。model 省略用默认模型。
  static Future<HaruReferenceLimits> fetchReferenceLimits({
    required String baseUrl,
    required String apiKey,
    String? model,
    String? region,
  }) async {
    final result = await _send(
      'POST',
      apiUri(baseUrl, '/realtime/reference-audio-limits',
          region == null ? null : {'region': region}),
      apiKey: apiKey,
      bytes: Uint8List.fromList(utf8.encode(jsonEncode({
        if (model != null && model.trim().isNotEmpty) 'model': model.trim(),
      }))),
      contentType: 'application/json',
    );
    return HaruReferenceLimits.fromJson(_jsonObject(result.body));
  }

  /// 自检用：默认模型和租户权限，不建呼叫、不占额度。
  static Future<HaruDefaults> fetchDefaults({
    required String baseUrl,
    required String apiKey,
  }) async {
    final result = await _send(
      'GET',
      apiUri(baseUrl, '/realtime/defaults'),
      apiKey: apiKey,
    );
    final map = _jsonObject(result.body);
    return HaruDefaults(
      modelId: map['model_id'] is String ? map['model_id'] as String : null,
      allowed: map['allowed'] == true,
      reason: map['reason'] is String ? map['reason'] as String : null,
    );
  }

  static Map<String, Object?> _jsonObject(String body) {
    final Object? decoded;
    try {
      decoded = jsonDecode(body);
    } on FormatException {
      throw GptLiveException('bad_response', _clean(body));
    }
    if (decoded is! Map) {
      throw GptLiveException('bad_response', _clean(body));
    }
    return decoded.cast<String, Object?>();
  }

  static Future<_HttpResult> _send(
    String method,
    Uri uri, {
    required String apiKey,
    Uint8List? bytes,
    String? contentType,
    Duration timeout = const Duration(seconds: 20),
    Set<int> okStatuses = const {200},
  }) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);
    try {
      final request = await client.openUrl(method, uri).timeout(timeout);
      headers(apiKey).forEach(request.headers.set);
      if (contentType != null) request.headers.set('Content-Type', contentType);
      if (bytes != null) {
        request.headers.contentLength = bytes.length;
        request.add(bytes);
      }
      final response = await request.close().timeout(timeout);
      final body =
          await response.transform(utf8.decoder).join().timeout(timeout);
      if (!okStatuses.contains(response.statusCode)) {
        // 带上 "status code NNN"，让 LiveVoiceProbe 的分级逻辑能认出 401/402/429。
        final map = _tryJsonObject(body);
        final detail = map?['message'] ?? map?['error'] ?? body;
        throw GptLiveException(
          'server',
          'HTTP status code ${response.statusCode}: ${_clean('$detail')}',
        );
      }
      return _HttpResult(
        status: response.statusCode,
        body: body,
        headers: {
          if (response.headers.value('location') != null)
            'location': response.headers.value('location')!,
        },
      );
    } on SocketException catch (e) {
      throw GptLiveException('network', '网络不通：${e.message}');
    } on HandshakeException catch (e) {
      throw GptLiveException('network', 'TLS 握手失败：${e.message}');
    } on HttpException catch (e) {
      throw GptLiveException('network', 'HTTP 错误：${e.message}');
    } finally {
      client.close(force: true);
    }
  }

  static Map<String, Object?>? _tryJsonObject(String body) {
    try {
      final decoded = jsonDecode(body);
      return decoded is Map ? decoded.cast<String, Object?>() : null;
    } on FormatException {
      return null;
    }
  }

  static String _clean(String text) {
    final compact = text.replaceAll(RegExp(r'\s+'), ' ').trim();
    return compact.length <= 300 ? compact : '${compact.substring(0, 300)}…';
  }
}

class _HttpResult {
  const _HttpResult({
    required this.status,
    required this.body,
    required this.headers,
  });

  final int status;
  final String body;
  final Map<String, String> headers;
}

class HaruCallTicket {
  const HaruCallTicket({required this.callId, required this.answerSdp});

  final String callId;
  final String answerSdp;
}

class HaruReferenceLimits {
  const HaruReferenceLimits({
    required this.minSeconds,
    required this.maxSeconds,
    required this.defaultSeconds,
    required this.maxWavBytes,
    required this.sampleRateHz,
    this.personaMaxChars,
    this.personaMaxTokens,
  });

  factory HaruReferenceLimits.fromJson(Map<String, Object?> map) {
    double num_(String key, double fallback) {
      final v = map[key];
      return v is num ? v.toDouble() : fallback;
    }

    return HaruReferenceLimits(
      minSeconds: num_('min_seconds', 3),
      maxSeconds: num_('max_seconds', 180),
      defaultSeconds: num_('default_seconds', 180),
      maxWavBytes: num_('max_wav_bytes', 8640044).toInt(),
      sampleRateHz: num_('sample_rate_hz', 24000).toInt(),
      personaMaxChars: map['persona_max_chars'] is num
          ? (map['persona_max_chars'] as num).toInt()
          : null,
      personaMaxTokens: map['persona_max_tokens'] is num
          ? (map['persona_max_tokens'] as num).toInt()
          : null,
    );
  }

  final double minSeconds;
  final double maxSeconds;
  final double defaultSeconds;
  final int maxWavBytes;
  final int sampleRateHz;
  final int? personaMaxChars;
  final int? personaMaxTokens;
}

class HaruDefaults {
  const HaruDefaults({this.modelId, required this.allowed, this.reason});

  final String? modelId;
  final bool allowed;
  final String? reason;
}

class HaruLiveEvent {
  const HaruLiveEvent({
    required this.type,
    this.text,
    this.message,
    this.lagMs,
  });

  final String type;
  final String? text;
  final String? message;
  final double? lagMs;

  bool get isReady => type == 'session.ready';
  bool get isText => type == 'text';
  bool get isError => type == 'error';
  bool get isDone => type == 'session.done';
  bool get isLatency => type == 'latency';
}