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

/// MOSS 音色字段实测要试的一种写法。
///
/// 上游对未知字段是整条拒绝（invalid_public_request），所以每个字段名都得
/// 单独连一次：认了才回 session.updated，不认就整条拒。
class _MossVoiceTrial {
  const _MossVoiceTrial({
    required this.label,
    required this.model,
    this.field,
  });

  final String label;
  final String model;

  /// 要塞进 `session` 的额外字段名。空表示不带额外字段（基线）。
  final String? field;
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
    if (provider == LiveVoiceProvider.mossLive) {
      return _probeMoss(key, timeout);
    }
    return _probeGemini(key, timeout);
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

  /// MOSS：attach_session → session.update → media.mode → mic_state。
  ///
  /// 写法直接用协议层的当前形状（`memory_scope` + `session` 字段），不再换写法重试：
  /// 上游已经确认只认这一种，通话路径也用同一份。
  /// 通话路径在 session.updated 之后还要发媒体模式和麦克风状态，这两步被拒同样会断，
  /// 所以自检也一起验掉；mic_state 用 `enabled: false`，不真的开麦。
  ///
  /// 基础握手过了之后，再实测一次音色字段：上游认不认 `voice_id` 这类字段，
  /// 只有真连一次才知道——认了才有设置音色的路。
  static Future<LiveVoiceProbeResult> _probeMoss(
    String key,
    Duration timeout,
  ) async {
    const persona = MossPersona(
      name: '自检',
      aliases: <String>[],
      prompt: '这是一次连接自检。',
      instructions: '这是一次连接自检，不需要回答。',
    );
    final base = await _mossAttempt(
      key,
      attach: MossLiveProtocol.attachSession(),
      update: jsonEncode(MossLiveProtocol.sessionUpdate(persona)),
      timeout: timeout,
    );
    if (!base.ok) return base;
    final verdict = await _probeMossVoiceFields(key, timeout);
    return LiveVoiceProbeResult(
      ok: true,
      stage: 'ready',
      message: '${base.message}\n$verdict',
      elapsedMs: base.elapsedMs,
    );
  }

  /// 实测上游到底认不认音色字段。
  ///
  /// 每个字段名单独连一次：上游把未知字段整条拒掉，所以一次只能试一个。
  /// 1.0 是通话在用的模型，1.1 是官方文档里现在的实时模型，两边都试，
  /// 免得把「新模型才支持」错过。模型本身不可用时结果算「不成立」，
  /// 不能当成「字段被拒」。
  static Future<String> _probeMossVoiceFields(
    String key,
    Duration timeout,
  ) async {
    const trials = <_MossVoiceTrial>[
      _MossVoiceTrial(
        label: 'voice_id',
        model: MossLiveProtocol.model,
        field: 'voice_id',
      ),
      _MossVoiceTrial(
        label: 'voice',
        model: MossLiveProtocol.model,
        field: 'voice',
      ),
      _MossVoiceTrial(
        label: 'speaker',
        model: MossLiveProtocol.model,
        field: 'speaker',
      ),
      _MossVoiceTrial(label: '基线（不带额外字段）', model: MossLiveProtocol.modelV11),
      _MossVoiceTrial(
        label: 'voice_id',
        model: MossLiveProtocol.modelV11,
        field: 'voice_id',
      ),
    ];
    final lines = <String>[];
    var accepted = 0;
    var rejected = 0;
    for (final trial in trials) {
      final result = await _mossVoiceTrial(key, trial, timeout);
      _log.info('MOSS 音色字段实测 ${trial.model} ${trial.label} → $result');
      lines.add('【${trial.model} ${trial.label}】$result');
      if (result == '接受') accepted++;
      if (result.startsWith('拒')) rejected++;
    }
    final conclusion = accepted > 0
        ? '结论：上游认了上面标「接受」的字段，MOSS 可能能设音色。'
        : rejected > 0
            ? '结论：上游不认这些字段，MOSS 的音色还是模型固定的。'
            : '结论：这次没测出结果，字段名要再试。';
    return '音色字段实测：\n${lines.join('\n')}\n$conclusion';
  }

  /// 试一个字段名。返回一句话结论，日志和设置页都看这句。
  static Future<String> _mossVoiceTrial(
    String key,
    _MossVoiceTrial trial,
    Duration timeout,
  ) async {
    const persona = MossPersona(
      name: '自检',
      aliases: <String>[],
      prompt: '这是一次连接自检。',
      instructions: '这是一次连接自检，不需要回答。',
    );
    final field = trial.field;
    final extra = field == null
        ? null
        : <String, dynamic>{field: 'selfcheck-voice-id'};
    final result = await _mossAttempt(
      key,
      attach: MossLiveProtocol.attachSession(),
      update: jsonEncode(MossLiveProtocol.sessionUpdate(
        persona,
        extraSessionFields: extra,
      )),
      model: trial.model,
      settleMs: const Duration(milliseconds: 400),
      timeout: timeout,
    );
    if (result.ok) return '接受';
    final message = result.message;
    if (message.contains('invalid_public_request')) {
      return '拒（字段不被接受）';
    }
    if (message.toLowerCase().contains('model')) {
      return '不成立（这个模型当前不可用）';
    }
    if (result.stage == 'closed') return '连接被关（没给原因）';
    if (result.stage == 'timeout') return '没等到回应';
    return '有回应但没过：$message';
  }

  static Future<LiveVoiceProbeResult> _mossAttempt(
    String key, {
    required String attach,
    required String update,
    required Duration timeout,
    String model = MossLiveProtocol.model,
    Duration settleMs = const Duration(milliseconds: 1500),
  }) async {
    final watch = Stopwatch()..start();
    final uri = MossLiveProtocol.endpoint(modelId: model);
    final headers = MossLiveProtocol.headers(key);
    final samples = <String>[];
    var received = 0;
    var step = 'attach_session';
    Object? lastError;
    WebSocketChannel? channel;
    StreamSubscription<dynamic>? sub;
    Timer? quiet;
    final done = Completer<LiveVoiceProbeResult>();
    void finish(LiveVoiceProbeResult result) {
      if (!done.isCompleted) done.complete(result);
    }

    try {
      channel = IOWebSocketChannel.connect(uri, headers: headers);
      sub = channel.stream.listen(
        (message) {
          received++;
          final text = GeminiLiveProtocol.frameText(message);
          if (text == null) {
            _remember(samples, '<非文本消息 ${_sizeOf(message)} 字节>');
            return;
          }
          _remember(samples, text);
          final event = MossLiveProtocol.parse(text);
          if (event == null) return;
          if (event.error != null) {
            finish(LiveVoiceProbeResult(
              ok: false,
              stage: 'server',
              message: 'MOSS 在 $step 这一步拒绝了请求：${event.error}'
                  '\n原始回执：$text',
              elapsedMs: watch.elapsedMilliseconds,
            ));
          } else if (event.attached) {
            step = 'session.update';
            channel?.sink.add(update);
          } else if (event.sessionUpdated) {
            step = 'media.mode';
            channel?.sink.add(MossLiveProtocol.mediaMode());
            step = 'mic_state';
            channel?.sink.add(MossLiveProtocol.micState(enabled: false));
            step = '媒体模式和麦克风状态';
            // 上游对这两步不一定回确认：只要这段时间里没被拒，就算通过。
            quiet = Timer(settleMs, () {
              finish(LiveVoiceProbeResult(
                ok: true,
                stage: 'ready',
                message: '握手、会话配置、媒体模式和麦克风状态都通过',
                elapsedMs: watch.elapsedMilliseconds,
              ));
            });
          }
        },
        onError: (Object e) {
          lastError = e;
          finish(_failure(e, watch.elapsedMilliseconds));
        },
        onDone: () => finish(LiveVoiceProbeResult(
          ok: false,
          stage: 'closed',
          message: '在 $step 这一步连接被关闭，没等到确认。'
              '${samples.isEmpty ? '' : '\n收到的回执：${samples.join(' / ')}'}',
          elapsedMs: watch.elapsedMilliseconds,
        )),
        cancelOnError: true,
      );
      channel.sink.add(attach);
      final result = await done.future.timeout(
        timeout,
        onTimeout: () => _timeoutResult(
          received: received,
          samples: samples,
          elapsedMs: watch.elapsedMilliseconds,
          what: '$step 的确认',
        ),
      );
      return _enrich(result, lastError, uri, headers);
    } catch (e) {
      _log.warning('moss probe failed: $e');
      return _enrich(_failure(e, watch.elapsedMilliseconds), e, uri, headers);
    } finally {
      quiet?.cancel();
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
