import 'dart:convert';
import 'dart:typed_data';

import 'package:uuid/uuid.dart';
import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'live_voice_provider.dart';

typedef StepAudioConnector = WebSocketChannel Function(
    Uri endpoint, String key, Duration timeout);

/// https://platform.stepfun.com/cookbook/stepaudio-3-realtime
class StepAudioProtocol {
  StepAudioProtocol._();

  static const defaultVoice = 'jingdiannvsheng';
  static const sampleRate = 24000;

  /// 订阅只走 Step Plan 专用地址，禁止回退到按量计费。
  static Uri endpoint(LiveVoiceProvider provider) {
    if (!provider.isStepAudio) throw ArgumentError.value(provider, 'provider');
    return Uri(
      scheme: 'wss',
      host: 'api.stepfun.com',
      path: provider == LiveVoiceProvider.stepAudio25Plan
          ? '/step_plan/v1/realtime'
          : '/v1/realtime',
      queryParameters: {'model': provider.modelId},
    );
  }

  static String? planError(LiveVoiceProvider provider, Object? error) {
    if (provider != LiveVoiceProvider.stepAudio25Plan) return null;
    final detail = error.toString().toLowerCase();
    if (RegExp(
            r'quota|insufficient[_ ](?:balance|credits?)|额度不足|额度已用完|余额不足|status code 402')
        .hasMatch(detail)) {
      return 'Step Plan 套餐额度不足或不可用，未切换到按量付费。';
    }
    return null;
  }

  static Map<String, String> headers(String key) =>
      {'Authorization': 'Bearer ${key.trim()}'};

  static IOWebSocketChannel connect(
          Uri endpoint, String key, Duration timeout) =>
      IOWebSocketChannel.connect(
        endpoint,
        headers: headers(key),
        connectTimeout: timeout,
        pingInterval: const Duration(seconds: 20),
      );

  static String _event(String type, [Map<String, Object> fields = const {}]) =>
      jsonEncode({'event_id': const Uuid().v4(), 'type': type, ...fields});

  static String update(
          LiveVoiceProvider provider, String instructions, String voice) =>
      _event('session.update', {
        'session': {
          'modalities': ['text', 'audio'],
          'instructions': instructions,
          'voice': voice,
          'input_audio_format': 'pcm16',
          'output_audio_format': 'pcm16',
          'turn_detection': {
            'type': 'server_vad',
            // 2.5 采用官方示例的起始回溯和默认能量门槛，3 保持已有配置。
            if (provider.isStep25)
              'prefix_padding_ms': 500
            else
              'energy_awakeness_threshold': 1500,
          },
        },
      });

  static String audio(Uint8List pcm) =>
      _event('input_audio_buffer.append', {'audio': base64Encode(pcm)});

  static String cue(String text) => _event('conversation.item.create', {
        'item': {
          'type': 'message',
          'role': 'user',
          'content': [
            {'type': 'input_text', 'text': text}
          ],
        },
      });

  static String respond() => _event('response.create');
}

/// 自检与拨号共用会话协商。只有拨号提供播放和转写回调。
class StepAudioSession {
  StepAudioSession({
    required this.provider,
    required this.instructions,
    required String? voiceName,
    required this.send,
    required this.onReady,
    required this.onError,
    this.onInterrupt,
    this.onAudio,
    this.onTranscript,
    Stopwatch? clock,
  })  : _clock = clock ?? (Stopwatch()..start()),
        voice = voiceName == null || voiceName.trim().isEmpty
            ? StepAudioProtocol.defaultVoice
            : voiceName.trim();

  final LiveVoiceProvider provider;
  final String instructions;
  final String voice;
  final void Function(String payload) send;
  final void Function() onReady;
  final void Function(String message) onError;
  final void Function()? onInterrupt;
  final void Function(Uint8List pcm)? onAudio;
  final void Function({
    required bool fromUser,
    required String text,
    required bool replace,
    required bool forceNew,
    int? turnOrder,
  })? onTranscript;

  bool _sentUpdate = false;
  bool _ready = false;
  bool _failed = false;
  String? _responseId;
  final _seenResponses = <String>{};
  // 转写和回复异步到达。开口时先预留顺序，字幕到达后再填入。
  final _inputs = <String, _StepInput>{};
  final Stopwatch _clock;
  _StepInput? _current;
  int _nextOrder = 0;
  int? _replyOrder;
  int _starts = 0;
  int _stops = 0;
  int _captions = 0;
  int? _lastAsrMs;
  int? _lastFirstAudioMs;
  int? _awaitingAudioSince;

  /// 通话页按秒读取。这里只提示等待，不能重复提交或重新拨号。
  String? get waitHint {
    final stopped = _awaitingAudioSince;
    if (stopped == null) return null;
    final seconds = (_clock.elapsedMilliseconds - stopped) ~/ 1000;
    return seconds >= 8 ? '等待阶跃回复 $seconds 秒' : null;
  }

  String get diagnostics {
    String timing(int? ms) => ms == null ? '暂无' : '${ms}ms';
    final wait = waitHint;
    return '阶跃检测开口 $_starts 次，判停 $_stops 次，用户转写 $_captions 条。'
        '最近测得判停到转写 ${timing(_lastAsrMs)}，到音频首包 ${timing(_lastFirstAudioMs)}。'
        '${wait == null ? '' : '挂断时仍在$wait。'}';
  }

  _StepInput _input(Object? rawId, {bool start = false}) {
    final id = rawId is String ? rawId.trim() : '';
    if (!start && id.isNotEmpty && _inputs.containsKey(id)) {
      return _inputs[id]!;
    }
    var turn = _current;
    if (start ||
        turn == null ||
        (id.isNotEmpty && turn.id.isNotEmpty && turn.id != id)) {
      _current = turn = _StepInput(_nextOrder++);
    }
    if (id.isNotEmpty) {
      turn.id = id;
      _inputs[id] = turn;
    }
    return turn;
  }

  void _userCaption(Object? id, Object? text, {bool finalResult = false}) {
    if (text is! String || text.trim().isEmpty) return;
    var turn = _input(id);
    // 缺少有效 ID 和开口事件时，也不能吞掉下一个独立的完成事件。
    if (finalResult && turn.done && (id is! String || id.trim().isEmpty)) {
      turn = _input(null, start: true);
    }
    if (turn.done) return;
    turn.done = finalResult;
    if (turn.text == text) return;
    final first = turn.text == null;
    if (first) {
      _captions++;
      final stopped = turn.stopped;
      if (stopped != null) _lastAsrMs = _clock.elapsedMilliseconds - stopped;
    }
    turn.text = text;
    onTranscript?.call(
        fromUser: true,
        text: text,
        replace: true,
        forceNew: first,
        turnOrder: turn.order);
  }

  String _caption = '';
  bool _captionDone = false;

  String get waitingFor => _sentUpdate ? 'session.updated' : 'session.created';

  void _fail(String message) {
    _failed = true;
    onError(message);
  }

  void handle(Object? frame) {
    if (_failed) return;
    if (frame is! String && frame is! List<int>) return;
    Object? value;
    try {
      value =
          jsonDecode(frame is List<int> ? utf8.decode(frame) : frame as String);
    } on FormatException {
      _fail('阶跃星辰返回了无法解析的消息。');
      return;
    }
    if (value is! Map) return;
    final type = value['type'];
    if (type == 'error') {
      final error = value['error'];
      final detail = error is Map ? error['message'] ?? error['code'] : error;
      _fail(StepAudioProtocol.planError(provider, error) ??
          '阶跃星辰请求失败：${detail ?? '请检查密钥、模型权限和音色'}');
      return;
    }
    if (!_ready) {
      if (type == 'session.created' && !_sentUpdate) {
        _sentUpdate = true;
        send(StepAudioProtocol.update(provider, instructions, voice));
      } else if (type == 'session.updated' && _sentUpdate) {
        final session = value['session'];
        if (session is Map &&
            session['voice'] != null &&
            session['voice'] != voice) {
          _fail('阶跃星辰返回的音色与所选音色不一致，请检查 Voice ID。');
          return;
        }
        _ready = true;
        onReady();
      }
      return;
    }

    final response = value['response'];
    final id = response is Map ? response['id'] : value['response_id'];
    switch (type) {
      case 'input_audio_buffer.speech_started':
        _starts++;
        _input(value['item_id'], start: true);
        _awaitingAudioSince = null;
        _responseId = null;
        onInterrupt?.call();
      case 'input_audio_buffer.speech_stopped':
        _stops++;
        final turn = _input(value['item_id']);
        turn.stopped = _clock.elapsedMilliseconds;
        _awaitingAudioSince = turn.stopped;
      case 'input_audio_buffer.committed':
        _input(value['item_id']);
      case 'conversation.item.created':
        final item = value['item'];
        if (item is! Map || item['role'] != 'user') return;
        final parts = item['content'];
        if (parts is! List) return;
        for (final part in parts) {
          if (part is Map && part['type'] == 'input_audio') {
            _userCaption(item['id'], part['transcript']);
          }
        }
      case 'conversation.item.input_audio_transcription.completed':
        _userCaption(value['item_id'], value['transcript'], finalResult: true);
      case 'response.created':
        if (id is! String || id.isEmpty || !_seenResponses.add(id)) return;
        _responseId = id;
        _replyOrder = _nextOrder++;
        _caption = '';
        _captionDone = false;
      case 'response.done':
      case 'response.cancelled':
        if (id == null || id != _responseId) return;
        _responseId = null;
        _awaitingAudioSince = null;
        final status = response is Map ? response['status'] : null;
        if (status == 'failed') {
          _fail(StepAudioProtocol.planError(
                  provider, response['status_details']) ??
              '阶跃星辰未能生成回复，请检查模型权限和可用额度。');
        } else if (type == 'response.cancelled' ||
            status == 'cancelled' ||
            status == 'interrupted') {
          onInterrupt?.call();
        }
      case 'response.audio.delta':
        if (id == null || id != _responseId) return;
        final delta = value['delta'];
        if (delta is! String || delta.isEmpty) return;
        try {
          final pcm = base64Decode(delta);
          if (pcm.length.isOdd) throw const FormatException();
          if (pcm.isEmpty) return;
          final stopped = _awaitingAudioSince;
          if (stopped != null) {
            _lastFirstAudioMs = _clock.elapsedMilliseconds - stopped;
            _awaitingAudioSince = null;
          }
          onAudio?.call(pcm);
        } on FormatException {
          _fail('阶跃星辰返回的音频不是完整的 PCM16 数据。');
        }
      case 'response.audio_transcript.delta':
      case 'response.audio_transcript.done':
        if (id == null || id != _responseId || _captionDone) return;
        _captionDone = type == 'response.audio_transcript.done';
        final text = value[_captionDone ? 'transcript' : 'delta'];
        if (text is! String || text.isEmpty) return;
        final first = _caption.isEmpty;
        if (_captionDone && text == _caption) return;
        _caption = _captionDone ? text : _caption + text;
        onTranscript?.call(
            fromUser: false,
            text: _caption,
            replace: true,
            forceNew: first,
            turnOrder: _replyOrder);
    }
  }
}

class _StepInput {
  _StepInput(this.order);
  final int order;
  String id = '';
  String? text;
  bool done = false;
  int? stopped;
}
