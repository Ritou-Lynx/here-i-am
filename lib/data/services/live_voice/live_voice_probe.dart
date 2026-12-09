import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'package:memex/utils/logger.dart';

import 'gemini_live_protocol.dart';
import 'haru_live_protocol.dart';
import 'live_voice_persona.dart';
import 'live_voice_provider.dart';
import 'live_voice_settings.dart';
import 'moss_live_protocol.dart';

/// 一次连接自检的结果。设置页把它写成一句人话给用户看。
class LiveVoiceProbeResult {
  const LiveVoiceProbeResult({
    required this.ok,
    required this.stage,
    required this.message,
    this.elapsedMs,
  });

  final bool ok;

  /// no_key / unsupported / ready / network / auth / billing / rejected /
  /// timeout / server
  final String stage;
  final String message;
  final int? elapsedMs;

  String get summary {
    final ms = elapsedMs == null ? '' : '（${elapsedMs}ms）';
    return ok ? '可用：$message$ms' : '不可用：$message';
  }
}

/// 只连不通话的自检：建 WebSocket、发握手消息、等到会话确认就立刻关掉。
///
/// 不碰麦克风、播放器和通话音频会话。MOSS 从 `session_attached` 起按连接时长计费，
/// 所以拿到确认（或失败）就马上断开，不留着连接。
class LiveVoiceProbe {
  LiveVoiceProbe._();

  static final _log = getLogger('LiveVoiceProbe');

  static Future<LiveVoiceProbeResult> run({
    required LiveVoiceProvider provider,
    required String apiKey,
    Duration timeout = const Duration(seconds: 12),
  }) async {
    if (provider == LiveVoiceProvider.gptLive) {
      return const LiveVoiceProbeResult(
        ok: false,
        stage: 'unsupported',
        message: 'GPT-Live 1.1 走 WebRTC，没有这种自检；直接打一通电话试。',
      );
    }
    if (provider == LiveVoiceProvider.haruLive) {
      // Haru 走 /realtime/defaults：验密钥和租户权限，不建呼叫、不占额度。
      return _probeHaru(apiKey.trim(), timeout);
    }
    final key = apiKey.trim();
    if (key.isEmpty) {
      return const LiveVoiceProbeResult(
        ok: false,
        stage: 'no_key',
        message: '还没填这个模型的 API Key。',
      );
    }

    final watch = Stopwatch()..start();
    WebSocketChannel? channel;
    StreamSubscription<dynamic>? sub;
    Object? lastError;
    final uri = provider == LiveVoiceProvider.geminiLive
        ? GeminiLiveProtocol.endpoint(key)
        : MossLiveProtocol.endpoint();
    final headers = provider == LiveVoiceProvider.geminiLive
        ? const <String, String>{}
        : MossLiveProtocol.headers(key);
    final done = Completer<LiveVoiceProbeResult>();
    void finish(LiveVoiceProbeResult result) {
      if (!done.isCompleted) done.complete(result);
    }

    try {
      channel = provider == LiveVoiceProvider.geminiLive
          ? IOWebSocketChannel.connect(uri)
          : IOWebSocketChannel.connect(uri, headers: headers);
      sub = channel.stream.listen(
        (message) {
          if (message is! String) return;
          if (provider == LiveVoiceProvider.geminiLive) {
            final event = GeminiLiveProtocol.parse(message);
            if (event == null) return;
            if (event.error != null) {
              finish(LiveVoiceProbeResult(
                ok: false,
                stage: 'server',
                message: 'Google 拒绝了这次握手：${event.error}',
              ));
            } else if (event.setupComplete) {
              finish(const LiveVoiceProbeResult(
                ok: true,
                stage: 'ready',
                message: '握手通过，模型已经建立会话',
              ));
            }
            return;
          }
          final event = MossLiveProtocol.parse(message);
          if (event == null) return;
          if (event.error != null) {
            finish(LiveVoiceProbeResult(
              ok: false,
              stage: 'server',
              message: 'MOSS 拒绝了这次会话配置：${event.error}',
            ));
          } else if (event.attached) {
            // 会话确认后还要发一次 session.update，字段不对会被上游断开。
            channel?.sink.add(jsonEncode(MossLiveProtocol.sessionUpdate(
              const MossPersona(
                name: '自检',
                aliases: <String>[],
                prompt: '这是一次连接自检。',
                instructions: '这是一次连接自检，不需要回答。',
              ),
            )));
          } else if (event.sessionUpdated) {
            finish(const LiveVoiceProbeResult(
              ok: true,
              stage: 'ready',
              message: '握手和会话配置都通过',
            ));
          }
        },
        onError: (Object e) {
          lastError = e;
          finish(_failure(e, watch.elapsedMilliseconds));
        },
        onDone: () => finish(LiveVoiceProbeResult(
          ok: false,
          stage: 'network',
          message: '连接被关闭，握手没完成。',
          elapsedMs: watch.elapsedMilliseconds,
        )),
        cancelOnError: true,
      );

      channel.sink.add(provider == LiveVoiceProvider.geminiLive
          ? jsonEncode(GeminiLiveProtocol.setup(
              systemInstruction: '这是一次连接自检，不需要回答。',
            ))
          : MossLiveProtocol.attachSession());

      final result = await done.future.timeout(
        timeout,
        onTimeout: () => LiveVoiceProbeResult(
          ok: false,
          stage: 'timeout',
          message: '连上了但一直没等到会话确认（超时）。',
          elapsedMs: watch.elapsedMilliseconds,
        ),
      );
      return _enrich(
        result.elapsedMs == null
            ? LiveVoiceProbeResult(
                ok: result.ok,
                stage: result.stage,
                message: result.message,
                elapsedMs: watch.elapsedMilliseconds,
              )
            : result,
        lastError,
        uri,
        headers,
      );
    } catch (e) {
      _log.warning('probe failed: $e');
      return _enrich(
        _failure(e, watch.elapsedMilliseconds),
        e,
        uri,
        headers,
      );
    } finally {
      try {
        await sub?.cancel();
      } catch (_) {}
      try {
        await channel?.sink.close();
      } catch (_) {}
    }
  }

  static Future<LiveVoiceProbeResult> _probeHaru(
    String key,
    Duration timeout,
  ) async {
    final watch = Stopwatch()..start();
    final baseUrl = await LiveVoiceSettings.getHaruBaseUrl();
    try {
      final defaults = await HaruLiveProtocol.fetchDefaults(
        baseUrl: baseUrl ?? '',
        apiKey: key,
      ).timeout(timeout);
      final ok = defaults.allowed && defaults.modelId != null;
      return LiveVoiceProbeResult(
        ok: ok,
        stage: ok ? 'ready' : 'rejected',
        message: ok
            ? '密钥有效，默认模型 ${defaults.modelId} 可用'
            : '平台没给这个租户开默认模型'
                '${defaults.reason == null ? '' : '（${defaults.reason}）'}',
        elapsedMs: watch.elapsedMilliseconds,
      );
    } catch (e) {
      _log.warning('haru probe failed: $e');
      return _failure(e, watch.elapsedMilliseconds);
    }
  }

  static LiveVoiceProbeResult _failure(Object error, int elapsedMs) {
    final text = describeError(error);
    return LiveVoiceProbeResult(
      ok: false,
      stage: stageForError(error),
      message: text,
      elapsedMs: elapsedMs,
    );
  }

  /// 握手被 HTTP 状态码拒绝时，补一句服务端的响应体。
  ///
  /// WebSocket 库只给状态码不给响应体，而 402/403 这类拒绝的具体原因
  /// （余额、套餐、模型未开通）都写在响应体里。没有状态码就原样返回。
  static Future<LiveVoiceProbeResult> _enrich(
    LiveVoiceProbeResult result,
    Object? error,
    Uri uri,
    Map<String, String> headers,
  ) async {
    if (result.ok || error == null) return result;
    if (_httpStatus(error.toString()) == null) return result;
    final detail = await _rejectionDetail(uri, headers);
    if (detail == null || detail.isEmpty) return result;
    return LiveVoiceProbeResult(
      ok: false,
      stage: result.stage,
      message: '${result.message}\n服务端说明：$detail',
      elapsedMs: result.elapsedMs,
    );
  }

  /// 用同样的地址和密钥再发一次普通 HTTP 请求，只为读拒绝原因。
  ///
  /// 不带会话动作，不会建立会话，也不触发按连接时长计费。失败就放弃，
  /// 诊断信息不能拖慢或弄坏自检本身。
  static Future<String?> _rejectionDetail(
    Uri wsUri,
    Map<String, String> headers,
  ) async {
    final uri = wsUri.replace(scheme: wsUri.scheme == 'wss' ? 'https' : 'http');
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 6);
    try {
      final nonce = base64Encode(
        List<int>.generate(16, (_) => Random().nextInt(256)),
      );
      final request = await client.getUrl(uri);
      request.followRedirects = false;
      request.headers
        ..set('Connection', 'Upgrade')
        ..set('Upgrade', 'websocket')
        ..set('Sec-WebSocket-Version', '13')
        ..set('Sec-WebSocket-Key', nonce);
      headers.forEach(request.headers.set);
      final response = await request
          .close()
          .timeout(const Duration(seconds: 6));
      final body = await response
          .transform(utf8.decoder)
          .join()
          .timeout(const Duration(seconds: 6));
      final text = body.trim().replaceAll(RegExp(r'\s+'), ' ');
      if (text.isEmpty) return 'HTTP ${response.statusCode}，响应体为空';
      return text.length > 300 ? '${text.substring(0, 300)}…' : text;
    } catch (e) {
      _log.fine('rejection detail unavailable: $e');
      return null;
    } finally {
      client.close(force: true);
    }
  }

  /// 从异常文本里取 HTTP 状态码，例如
  /// `connection was not upgraded to web socket, HTTP status code 402`。
  static int? _httpStatus(String text) {
    final match = RegExp(r'status code (\d{3})').firstMatch(text);
    if (match == null) return null;
    return int.tryParse(match.group(1)!);
  }

  /// 把底层异常归类，设置页和通话失败卡片都用同一套说法。
  static String stageForError(Object error) {
    final text = error.toString();
    final status = _httpStatus(text);
    if (status != null) {
      if (status == 402) return 'billing';
      if (status == 401 || status == 403) return 'auth';
      if (status >= 500) return 'server';
      if (status >= 400) return 'rejected';
    }
    if (error is SocketException ||
        text.contains('Failed host lookup') ||
        text.contains('SocketException')) {
      return 'network';
    }
    if (text.contains('401') || text.contains('403')) return 'auth';
    if (text.contains('400') || text.contains('404')) return 'rejected';
    return 'network';
  }

  /// 底层异常翻成人话，原文留在括号里方便排查。
  static String describeError(Object error) {
    final text = error.toString();
    final status = _httpStatus(text);
    if (status != null) {
      switch (status) {
        case 401:
        case 403:
          return '握手被拒（HTTP $status）：密钥无效，或这个密钥没有该模型的权限（$text）';
        case 402:
          return '账户余额或额度不足（HTTP 402）：密钥是有效的，但账户余额、套餐或配额'
              '不覆盖这次连接，去对应控制台看余额和已开通的模型（$text）';
        case 400:
          return '请求被拒（HTTP 400）：参数或模型号不对（$text）';
        case 404:
          return '接口或模型号不存在（HTTP 404）：$text';
        case 429:
          return '被限流（HTTP 429）：$text';
      }
      if (status >= 500) return '服务端出错（HTTP $status）：$text';
      return '握手被拒（HTTP $status）：$text';
    }
    if (error is SocketException || text.contains('Failed host lookup')) {
      return '连不上服务器：域名解析或网络不通（$text）';
    }
    if (text.contains('401') || text.contains('403')) {
      return '握手被拒：密钥无效，或这个密钥没有该模型的权限（$text）';
    }
    if (text.contains('400')) {
      return '请求被拒（HTTP 400）：参数或模型号不对（$text）';
    }
    if (text.contains('404')) {
      return '接口或模型号不存在（HTTP 404）：$text';
    }
    if (text.contains('429')) {
      return '被限流（HTTP 429）：$text';
    }
    if (text.contains('HandshakeException') || text.contains('CERTIFICATE')) {
      return 'TLS 握手失败：$text';
    }
    return '连接出错：$text';
  }
}
