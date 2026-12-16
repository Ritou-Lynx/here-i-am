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
import 'moss_live_voice.dart';
import 'step_audio_protocol.dart';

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
  /// closed / timeout / server
  final String stage;
  final String message;
  final int? elapsedMs;

  String get summary {
    final ms = elapsedMs == null ? '' : '（${elapsedMs}ms）';
    return ok ? '可用：$message$ms' : '不可用：$message';
  }
}

/// Gemini 自检要试的一种写法。
///
/// 通话路径会带上设置里存的音色，自检也照着带一次：音色不被这个模型接受时，
/// 自检就能看出来，不必等拨号超时才发现。
class _GeminiVariant {
  const _GeminiVariant({required this.label, this.voiceName});

  final String label;
  final String? voiceName;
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
    MossLiveVoice? mossVoice,
    String? stepVoice,
    StepAudioConnector stepConnect = StepAudioProtocol.connect,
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
    if (provider == LiveVoiceProvider.mossLive) {
      return _probeMoss(
        key,
        timeout,
        mossVoice ?? await LiveVoiceSettings.getMossVoice(),
      );
    }
    if (provider.isStepAudio) {
      return _probeStep(
        provider,
        key,
        timeout,
        stepVoice ?? await LiveVoiceSettings.getStepVoice(),
        stepConnect,
      );
    }
    return _probeGemini(key, timeout);
  }

  /// 和拨号使用同一套会话配置，自检不传人设、历史或音频。
  static Future<LiveVoiceProbeResult> _probeStep(
    LiveVoiceProvider provider,
    String key,
    Duration timeout,
    String? voice,
    StepAudioConnector connect,
  ) async {
    final watch = Stopwatch()..start();
    final done = Completer<LiveVoiceProbeResult>();
    WebSocketChannel? channel;
    StreamSubscription<dynamic>? sub;
    void finish(String stage, String message) {
      if (done.isCompleted) return;
      done.complete(LiveVoiceProbeResult(
        ok: stage == 'ready',
        stage: stage,
        message: message.replaceAll(key, '[已隐藏]'),
        elapsedMs: watch.elapsedMilliseconds,
      ));
    }

    void fail(Object error) => finish(stageForError(error),
        StepAudioProtocol.planError(provider, error) ?? describeError(error));

    try {
      final socket = connect(StepAudioProtocol.endpoint(provider), key, timeout);
      channel = socket;
      final session = StepAudioSession(
        provider: provider,
        instructions: '仅测试连接，无需回答。',
        voiceName: voice,
        send: socket.sink.add,
        onReady: () => finish('ready', '${provider.label}已确认会话配置，未开启麦克风。'),
        onError: (message) => finish('server', message),
      );
      unawaited(socket.ready.catchError(fail));
      sub = socket.stream.listen(
        session.handle,
        onError: fail,
        onDone: () => finish('closed', '等待 ${session.waitingFor} 时连接已关闭。'),
        cancelOnError: true,
      );
      return await done.future.timeout(timeout, onTimeout: () {
        finish('timeout', '等待 ${session.waitingFor} 超时。');
        return done.future;
      });
    } catch (e) {
      fail(e);
      return done.future;
    } finally {
      try {
        await sub?.cancel();
      } catch (_) {}
      try {
        await channel?.sink.close();
      } catch (_) {}
    }
  }

  /// Gemini：连上后只发 setup，等 setupComplete。
  ///
  /// 先按通话路径带上设置里的音色，被拒再试不带音色的默认声音。
  /// 超时时分两种情况说清楚：服务端一条消息都没回，和回了但都不是确认。
  /// 后者把原始回执带出来，否则「没等到确认」这句话看不出问题在哪。
  static Future<LiveVoiceProbeResult> _probeGemini(
    String key,
    Duration timeout,
  ) async {
    String? savedVoice;
    try {
      savedVoice = await LiveVoiceSettings.getGeminiVoice();
    } catch (_) {
      savedVoice = null;
    }
    final variants = <_GeminiVariant>[
      if (savedVoice != null && savedVoice.isNotEmpty)
        _GeminiVariant(label: '音色 $savedVoice', voiceName: savedVoice),
      const _GeminiVariant(label: '默认声音'),
    ];

    final failures = <String>[];
    for (final variant in variants) {
      final result = await _geminiAttempt(
        key,
        variant: variant,
        timeout: timeout,
      );
      if (result.ok) {
        if (failures.isEmpty) return result;
        // 带音色不通、不带音色能通：设置里的音色就是拨号失败的原因。
        return LiveVoiceProbeResult(
          ok: false,
          stage: 'server',
          message: '不带音色能接通，但设置里的音色被这个模型拒绝，拨号会失败：'
              '\n${failures.join('\n\n')}',
          elapsedMs: result.elapsedMs,
        );
      }
      if (result.stage == 'auth' ||
          result.stage == 'billing' ||
          result.stage == 'network' ||
          result.stage == 'no_key') {
        return result;
      }
      failures.add('【${variant.label}】${result.message}');
    }
    return LiveVoiceProbeResult(
      ok: false,
      stage: 'server',
      message: failures.join('\n\n'),
    );
  }

  static Future<LiveVoiceProbeResult> _geminiAttempt(
    String key, {
    required _GeminiVariant variant,
    required Duration timeout,
  }) async {
    final watch = Stopwatch()..start();
    final uri = GeminiLiveProtocol.endpoint(key);
    final samples = <String>[];
    var received = 0;
    Object? lastError;
    WebSocketChannel? channel;
    StreamSubscription<dynamic>? sub;
    final done = Completer<LiveVoiceProbeResult>();
    void finish(LiveVoiceProbeResult result) {
      if (!done.isCompleted) done.complete(result);
    }

    try {
      channel = IOWebSocketChannel.connect(uri);
      sub = channel.stream.listen(
        (message) {
          received++;
          final text = GeminiLiveProtocol.frameText(message);
          if (text == null) {
            _remember(samples, '<非文本消息 ${_sizeOf(message)} 字节>');
            return;
          }
          _remember(samples, text);
          final event = GeminiLiveProtocol.parse(text);
          if (event == null) return;
          if (event.error != null) {
            finish(LiveVoiceProbeResult(
              ok: false,
              stage: 'server',
              message: 'Google 拒绝了 setup：${event.error}\n原始回执：$text',
              elapsedMs: watch.elapsedMilliseconds,
            ));
          } else if (event.setupComplete) {
            final kind = message is List<int> ? '二进制帧' : '文本帧';
            finish(LiveVoiceProbeResult(
              ok: true,
              stage: 'ready',
              message: '握手通过，模型已经建立会话（${variant.label}，确认走$kind）',
              elapsedMs: watch.elapsedMilliseconds,
            ));
          }
        },
        onError: (Object e) {
          lastError = e;
          finish(_failure(e, watch.elapsedMilliseconds));
        },
        onDone: () => finish(LiveVoiceProbeResult(
          ok: false,
          stage: 'closed',
          message: 'setup 发出后连接被关闭，没等到 setupComplete。'
              '${samples.isEmpty ? '' : '\n收到的回执：${samples.join(' / ')}'}',
          elapsedMs: watch.elapsedMilliseconds,
        )),
        cancelOnError: true,
      );
      channel.sink.add(jsonEncode(GeminiLiveProtocol.setup(
        systemInstruction: '这是一次连接自检，不需要回答。',
        voiceName: variant.voiceName,
      )));
      final result = await done.future.timeout(
        timeout,
        onTimeout: () => _timeoutResult(
          received: received,
          samples: samples,
          elapsedMs: watch.elapsedMilliseconds,
          what: 'setupComplete',
        ),
      );
      return _enrich(result, lastError, uri, const <String, String>{});
    } catch (e) {
      _log.warning('gemini probe failed: $e');
      return _enrich(
        _failure(e, watch.elapsedMilliseconds),
        e,
        uri,
        const <String, String>{},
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

  /// 只建一次会话，按实际通话的顺序验证所选音色和人设，全程关麦。
  static Future<LiveVoiceProbeResult> _probeMoss(
    String key,
    Duration timeout,
    MossLiveVoice voice,
  ) async {
    const persona = MossPersona(
      name: '自检',
      aliases: <String>[],
      prompt: '这是一次连接自检。',
      instructions: '这是一次连接自检，不需要回答。',
    );
    final watch = Stopwatch()..start();
    final uri = MossLiveProtocol.endpoint();
    final headers = MossLiveProtocol.headers(key);
    final samples = <String>[];
    var received = 0;
    Object? lastError;
    WebSocketChannel? channel;
    StreamSubscription<dynamic>? sub;
    Timer? quiet;
    final done = Completer<LiveVoiceProbeResult>();
    void finish(LiveVoiceProbeResult result) {
      if (!done.isCompleted) done.complete(result);
    }

    final handshake = MossLiveHandshake(
      voice: voice,
      persona: persona,
      micEnabled: false,
      send: (_, payload) => channel?.sink.add(payload),
      onError: (message) => finish(LiveVoiceProbeResult(
        ok: false,
        stage: 'server',
        message: message,
        elapsedMs: watch.elapsedMilliseconds,
      )),
      onReady: () {
        // 媒体模式和麦克风状态可能没有单独的确认，留出接收拒绝消息的时间。
        quiet = Timer(const Duration(milliseconds: 1500), () {
          finish(LiveVoiceProbeResult(
            ok: true,
            stage: 'ready',
            message: '${LiveVoiceProvider.mossLive.label} 会话已建立，音色为${voice.label}，未开启麦克风。',
            elapsedMs: watch.elapsedMilliseconds,
          ));
        });
      },
    );
    try {
      channel = IOWebSocketChannel.connect(uri, headers: headers);
      unawaited(channel.ready.catchError((Object e) {
        lastError = e;
        finish(_failure(e, watch.elapsedMilliseconds));
      }));
      sub = channel.stream.listen(
        (message) {
          if (done.isCompleted || message is! String) return;
          received++;
          _remember(samples, message);
          final event = MossLiveProtocol.parse(message);
          if (event == null) return;
          if (!handshake.handle(event) && event.closed) {
            finish(const LiveVoiceProbeResult(
              ok: false,
              stage: 'closed',
              message: '自检完成前 MOSS 已结束会话。',
            ));
          }
        },
        onError: (Object e) {
          lastError = e;
          finish(_failure(e, watch.elapsedMilliseconds));
        },
        onDone: () => finish(LiveVoiceProbeResult(
          ok: false,
          stage: 'closed',
          message: '在 ${handshake.step} 这一步连接被关闭，没等到确认。'
              '${samples.isEmpty ? '' : '\n收到的回执：${samples.join(' / ')}'}',
          elapsedMs: watch.elapsedMilliseconds,
        )),
        cancelOnError: true,
      );
      channel.sink.add(MossLiveProtocol.attachSession());
      final result = await done.future.timeout(
        timeout,
        onTimeout: () => _timeoutResult(
          received: received,
          samples: samples,
          elapsedMs: watch.elapsedMilliseconds,
          what: '${handshake.step} 的确认',
        ),
      );
      return _enrich(result, lastError, uri, headers);
    } catch (e) {
      _log.warning('moss probe failed: $e');
      return _enrich(_failure(e, watch.elapsedMilliseconds), e, uri, headers);
    } finally {
      quiet?.cancel();
      try {
        channel?.sink.add(MossLiveProtocol.closeSession());
      } catch (_) {}
      try {
        await sub?.cancel();
      } catch (_) {}
      try {
        await channel?.sink.close();
      } catch (_) {}
    }
  }

  static int _sizeOf(dynamic message) {
    if (message is List<int>) return message.length;
    if (message is String) return message.length;
    return 0;
  }

  /// 只留前几条原始回执，每条截断，够定位就行。
  static void _remember(List<String> samples, String raw) {
    if (samples.length >= 3) return;
    final text = raw.replaceAll(RegExp(r'\s+'), ' ').trim();
    samples.add(text.length > 240 ? '${text.substring(0, 240)}…' : text);
  }

  static LiveVoiceProbeResult _timeoutResult({
    required int received,
    required List<String> samples,
    required int elapsedMs,
    required String what,
  }) {
    final text = received == 0
        ? '连上了，但服务端一条消息都没回，没等到 $what。'
        : '连上了，但没等到 $what；服务端回了 $received 条消息，都不是确认：'
            '\n${samples.join('\n')}';
    return LiveVoiceProbeResult(
      ok: false,
      stage: 'timeout',
      message: text,
      elapsedMs: elapsedMs,
    );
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
