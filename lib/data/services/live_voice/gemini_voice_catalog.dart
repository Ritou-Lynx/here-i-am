import 'dart:convert';

import 'package:http/http.dart' as http;

/// 一个可用的音色。`id` 是要填进 `prebuiltVoiceConfig.voiceName` 的名字。
class GeminiVoiceOption {
  const GeminiVoiceOption({
    required this.id,
    this.displayName,
    this.gender,
    this.languageCode,
    this.description,
  });

  final String id;
  final String? displayName;
  final String? gender;
  final String? languageCode;
  final String? description;

  String get label {
    final name = displayName?.trim();
    if (name == null || name.isEmpty || name == id) return id;
    return '$name（$id）';
  }

  String get detail {
    final parts = <String>[
      if (languageCode != null && languageCode!.isNotEmpty) languageCode!,
      if (gender != null && gender!.isNotEmpty) gender!,
      if (description != null && description!.isNotEmpty) description!,
    ];
    return parts.join(' · ');
  }
}

class GeminiVoiceCatalogException implements Exception {
  const GeminiVoiceCatalogException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Gemini 4 Live 的预置音色列表。名字不写死，直接问 Google 要。
class GeminiVoiceCatalog {
  GeminiVoiceCatalog._();

  static const _endpoint =
      'https://generativelanguage.googleapis.com/v1beta/voices';

  /// [client] 只给测试注入用；不传就自己建一个，用完关掉。
  static Future<List<GeminiVoiceOption>> listPrebuilt(
    String apiKey, {
    Duration timeout = const Duration(seconds: 15),
    http.Client? client,
  }) async {
    final key = apiKey.trim();
    if (key.isEmpty) {
      throw const GeminiVoiceCatalogException('还没填 Gemini API Key。');
    }
    final uri =
        Uri.parse(_endpoint).replace(queryParameters: {'type': 'prebuilt'});
    final httpClient = client ?? http.Client();
    try {
      final response = await httpClient
          .get(uri, headers: {'x-goog-api-key': key})
          .timeout(timeout);
      return parse(response);
    } finally {
      if (client == null) httpClient.close();
    }
  }

  static List<GeminiVoiceOption> parse(http.Response response) {
    if (response.statusCode != 200) {
      throw GeminiVoiceCatalogException(
        'Google 返回 HTTP ${response.statusCode}：${_short(response.body)}',
      );
    }
    final Object? decoded;
    try {
      decoded = jsonDecode(response.body);
    } catch (_) {
      throw const GeminiVoiceCatalogException('返回的不是 JSON，没法解析音色列表。');
    }
    final raw = decoded is Map ? decoded['voices'] : decoded;
    if (raw is! List) {
      throw const GeminiVoiceCatalogException('返回里没有 voices 列表。');
    }
    final options = <GeminiVoiceOption>[];
    for (final item in raw) {
      if (item is! Map) continue;
      final type = _string(item['type']);
      if (type != null && type.toLowerCase() != 'prebuilt') continue;
      final id = _string(item['id']) ?? _lastSegment(_string(item['name']));
      if (id == null) continue;
      options.add(GeminiVoiceOption(
        id: id,
        displayName:
            _string(item['displayName']) ?? _string(item['display_name']),
        gender: _string(item['gender']),
        languageCode:
            _string(item['languageCode']) ?? _string(item['language_code']),
        description: _string(item['description']),
      ));
    }
    if (options.isEmpty) {
      throw const GeminiVoiceCatalogException('列表里没有可用音色。');
    }
    options.sort((a, b) => a.id.toLowerCase().compareTo(b.id.toLowerCase()));
    return options;
  }

  static String? _string(Object? value) {
    if (value is! String) return null;
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  static String? _lastSegment(String? name) {
    if (name == null) return null;
    final parts = name.split('/');
    return parts.isEmpty ? null : _string(parts.last);
  }

  static String _short(String body) {
    final text = body.trim().replaceAll(RegExp(r'\s+'), ' ');
    return text.length <= 160 ? text : '${text.substring(0, 160)}…';
  }
}
