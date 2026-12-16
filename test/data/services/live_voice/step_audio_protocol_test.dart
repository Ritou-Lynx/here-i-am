import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/gpt_live/gpt_live_settings.dart';
import 'package:memex/data/services/live_voice/live_voice_persona.dart';
import 'package:memex/data/services/live_voice/live_voice_probe.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/data/services/live_voice/pcm_chunk_player.dart';
import 'package:memex/data/services/live_voice/pcm_duplex_call.dart';
import 'package:memex/data/services/live_voice/step_audio_protocol.dart';
import 'package:record/record.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

class _Clock extends Fake implements Stopwatch {
  @override
  int elapsedMilliseconds = 0;
}

class _Sink extends Fake implements WebSocketSink {
  final sent = <Map<String, dynamic>>[];
  final firstSend = Completer<void>();
  bool closed = false;

  @override
  void add(dynamic data) {
    sent.add(jsonDecode(data as String) as Map<String, dynamic>);
    if (!firstSend.isCompleted) firstSend.complete();
  }

  @override
  Future<void> close([int? code, String? reason]) async {
    closed = true;
  }
}

class _Socket extends Fake implements WebSocketChannel {
  final incoming = StreamController<String>();
  @override
  final _Sink sink = _Sink();
  @override
  Stream<String> get stream => incoming.stream;
  @override
  Future<void> get ready => Future.value();

  void emit(String type, [Map<String, dynamic> fields = const {}]) =>
      incoming.add(jsonEncode({'type': type, ...fields}));

  void created(String id) => emit('response.created', {
        'response': {'id': id}
      });
  void audio(String id, List<int> bytes) => emit('response.audio.delta',
      {'response_id': id, 'delta': base64Encode(bytes)});
}

class _Mic extends Fake implements AudioRecorder {
  RecordConfig? config;
  final chunks = StreamController<Uint8List>();
  @override
  Future<bool> hasPermission({bool request = true}) async => true;
  @override
  Future<Stream<Uint8List>> startStream(RecordConfig config) async {
    this.config = config;
    return chunks.stream;
  }

  @override
  Future<String?> stop() async {
    await chunks.close();
    return null;
  }
}

class _Player extends Fake implements PcmChunkPlayer {
  final chunks = <PcmPlaybackChunk>[];
  int stops = 0;
  @override
  Future<void> enqueue(PcmPlaybackChunk chunk) async => chunks.add(chunk);
  @override
  Future<int> stop() async => ++stops;
  @override
  Future<void> dispose() async {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const provider = LiveVoiceProvider.stepAudio;
  const usage = LiveVoiceProvider.stepAudio25;
  const plan = LiveVoiceProvider.stepAudio25Plan;
  const key = 'test-step-secret';
  late _Socket socket;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
    socket = _Socket();
    addTearDown(() {
      unawaited(socket.incoming.close());
    });
  });

  Future<LiveVoiceProbeResult> probe(String? voice,
          {Duration timeout = const Duration(seconds: 2)}) =>
      LiveVoiceProbe.run(
        provider: provider,
        apiKey: key,
        stepVoice: voice,
        timeout: timeout,
        stepConnect: (uri, secret, _) {
          expect(uri, StepAudioProtocol.endpoint(provider));
          expect(secret, key);
          return socket;
        },
      );

  test('中国区 WebSocket 地址只带预览模型，密钥只进请求头', () {
    expect(StepAudioProtocol.endpoint(provider).toString(),
        'wss://api.stepfun.com/v1/realtime?model=stepaudio-3-realtime-preview');
    expect(
        StepAudioProtocol.headers(' $key '), {'Authorization': 'Bearer $key'});
    expect(LiveVoiceProvider.parse(provider.id), provider);
  });

  test('自检只发一次更新，采用未保存的音色，不发送音频或人设', () async {
    await LiveVoiceSettings.setStepVoice('saved');
    final result = probe('  demo-voice  ');
    socket.emit('session.updated');
    socket.emit('session.created');
    socket.emit('session.created');
    socket.emit('session.updated', {
      'session': {'voice': 'demo-voice'}
    });
    expect((await result).ok, isTrue);
    final event = socket.sink.sent.single;
    expect(event['type'], 'session.update');
    expect(event['session']['voice'], 'demo-voice');
    expect(event['session']['instructions'], '仅测试连接，无需回答。');
    expect(socket.sink.closed, isTrue);
    expect(await LiveVoiceSettings.getStepVoice(), 'saved');
  });

  test('清空音色时自检使用经典女声，回执不符判失败', () async {
    await LiveVoiceSettings.setStepVoice('saved');
    final result = probe('');
    socket.emit('session.created');
    socket.emit('session.updated', {
      'session': {'voice': 'other'}
    });
    expect((await result).ok, isFalse);
    expect(socket.sink.sent.single['session']['voice'], 'jingdiannvsheng');
    expect(socket.sink.closed, isTrue);
  });

  test('服务端拒绝时不泄露密钥，不会被之后的确认覆盖', () async {
    final result = probe('my-voice');
    socket.emit('session.created');
    socket.emit('error', {
      'error': {'message': 'invalid voice $key'}
    });
    socket.emit('session.updated');
    final response = await result;
    expect(response.ok, isFalse);
    expect(response.message, contains('invalid voice'));
    expect(response.message, isNot(contains(key)));
    expect(socket.sink.closed, isTrue);
  });

  test('只有创建回执时自检超时并释放连接', () async {
    final result = probe('', timeout: const Duration(milliseconds: 100));
    socket.emit('session.created');
    final response = await result;
    expect(response.stage, 'timeout');
    expect(response.message, contains('session.updated'));
    expect(socket.sink.closed, isTrue);
  });

  test('正式拨号确认后才开麦，双向 PCM、静音、字幕和打断均按轮处理', () async {
    final player = _Player();
    final mic = _Mic();
    final transcript = GptLiveTranscript();
    final identity = LiveVoiceIdentity(
      name: '测试',
      persona: '身份正文',
      extra: '补充说明',
      now: DateTime(2026),
      canDelegate: true,
      canUsePersonalTools: true,
    );
    var live = false;
    final call = PcmDuplexCall(
      provider: provider,
      apiKey: key,
      identity: identity,
      history: const [GptLiveHistoryMessage('user', '旧聊天')],
      voiceName: 'wenrounansheng',
      player: player,
      recorder: mic,
      stepConnect: (uri, secret, _) {
        expect(uri, StepAudioProtocol.endpoint(provider));
        expect(secret, key);
        return socket;
      },
      onTranscript: transcript.addFlexible,
      onLive: () => live = true,
      onFailed: fail,
      onRemoteClose: () => fail('提前关闭'),
    );
    addTearDown(call.hangUp);
    final connected = call.start();
    socket.emit('session.created');
    await socket.sink.firstSend.future.timeout(const Duration(seconds: 5));
    expect(mic.config, isNull);
    expect(live, isFalse);
    final event = socket.sink.sent.single;
    expect(event['type'], 'session.update');
    expect(event.toString(), isNot(contains(key)));
    expect(event.toString(), isNot(contains('旧聊天')));
    final config = event['session'] as Map;
    expect(config['modalities'], ['text', 'audio']);
    expect(config['instructions'], contains('身份正文'));
    expect(config['instructions'], contains('补充说明'));
    expect(config['instructions'], isNot(contains('后台')));
    expect(config.containsKey('tools'), isFalse);
    expect(config['turn_detection']['type'], 'server_vad');
    expect(config['turn_detection']['energy_awakeness_threshold'], 1500);
    expect(config['input_audio_format'], 'pcm16');
    expect(config['output_audio_format'], 'pcm16');
    expect(config['voice'], 'wenrounansheng');
    socket.emit('session.updated', {
      'session': {'voice': 'wenrounansheng'}
    });
    await connected;
    expect(live, isTrue);
    expect(mic.config!.sampleRate, 24000);
    expect(mic.config!.numChannels, 1);
    final bytes = Uint8List.fromList([1, 2, 3, 4]);
    mic.chunks.add(bytes);
    await Future<void>.delayed(Duration.zero);
    final frame = socket.sink.sent.last;
    expect(frame['type'], 'input_audio_buffer.append');
    expect(frame['event_id'], isNot(event['event_id']));
    expect(base64Decode(frame['audio']), bytes);
    call.setMuted(true);
    mic.chunks.add(bytes);
    await Future<void>.delayed(Duration.zero);
    expect(base64Decode(socket.sink.sent.last['audio']), [0, 0, 0, 0]);
    for (var i = 0; i < 2; i++) {
      socket.emit('conversation.item.input_audio_transcription.completed',
          {'transcript': '你好', 'item_id': 'user1'});
    }
    socket.created('a');
    socket.audio('a', bytes);
    socket.emit(
        'response.audio_transcript.delta', {'response_id': 'a', 'delta': '哈'});
    socket.emit(
        'response.audio_transcript.delta', {'response_id': 'a', 'delta': '哈'});
    socket.emit('response.audio_transcript.done',
        {'response_id': 'a', 'transcript': '哈哈！'});
    socket.emit('input_audio_buffer.speech_started');
    socket.audio('a', [9, 9, 9, 9]);
    socket.created('b');
    socket.emit('response.done', {
      'response': {'id': 'a', 'status': 'cancelled'}
    });
    socket.audio('b', [4, 3, 2, 1]);
    socket.emit('response.audio_transcript.done',
        {'response_id': 'b', 'transcript': '我在'});
    socket.emit('response.done', {
      'response': {'id': 'b', 'status': 'completed'}
    });
    socket.audio('b', [9, 9, 9, 9]);
    await Future<void>.delayed(Duration.zero);
    expect(player.stops, 1);
    expect(player.chunks.map((c) => c.sampleRate), [24000, 24000]);
    expect(player.chunks.map((c) => c.pcm), [
      bytes,
      [4, 3, 2, 1]
    ]);
    expect(
        transcript.finished.map((t) => t.text.toString()), ['你好', '哈哈！', '我在']);
    call.speakCue('测试提醒');
    expect(socket.sink.sent.reversed.take(2).map((e) => e['type']),
        ['response.create', 'conversation.item.create']);
    await call.hangUp();
    expect(socket.sink.closed, isTrue);
    expect(mic.chunks.isClosed, isTrue);
  });

  for (final route in [provider, usage, plan]) {
    test('${route.label} 连续四轮自然播放不重启播放器，持续送音，迟到的用户字幕按原顺序插入', () async {
      final player = _Player();
      final mic = _Mic();
      final transcript = GptLiveTranscript();
      final errors = <String>[];
      final call = PcmDuplexCall(
        provider: route,
        apiKey: key,
        identity: LiveVoiceIdentity(
          name: '测试',
          persona: '测试',
          extra: '',
          now: DateTime(2026),
          canDelegate: false,
          canUsePersonalTools: false,
        ),
        history: const [],
        player: player,
        recorder: mic,
        stepConnect: (uri, secret, _) {
          expect(uri, StepAudioProtocol.endpoint(route));
          expect(secret, key);
          return socket;
        },
        onTranscript: transcript.addFlexible,
        onLive: () {},
        onFailed: errors.add,
        onRemoteClose: () => fail('提前关闭'),
      );
      addTearDown(call.hangUp);
      final connected = call.start();
      socket.emit('session.created');
      socket.emit('session.updated');
      await connected;
      if (route.isStep25) {
        expect(socket.sink.sent.single['session']['turn_detection'],
            {'type': 'server_vad', 'prefix_padding_ms': 500});
      }
      const completed = 'conversation.item.input_audio_transcription.completed';
      for (var i = 0; i < 4; i++) {
        final id = i < 2 ? '' : 'reused';
        final bytes = Uint8List.fromList([i, 3, 4, 5]);
        mic.chunks.add(bytes);
        await Future<void>.delayed(Duration.zero);
        expect(base64Decode(socket.sink.sent.last['audio']), bytes);
        socket.emit('input_audio_buffer.speech_started', {'item_id': id});
        socket.emit('input_audio_buffer.speech_stopped', {'item_id': id});
        socket.emit('input_audio_buffer.committed', {'item_id': id});
        if (i == 2) {
          socket.emit('conversation.item.created', {
            'item': {
              'role': 'user',
              'id': id,
              'content': [
                {'type': 'input_audio', 'transcript': '临时文本'}
              ]
            }
          });
          await Future<void>.delayed(Duration.zero);
          expect(transcript.lastLine, '临时文本');
        }
        socket.created('r$i');
        socket.audio('r$i', bytes);
        socket.emit('response.audio_transcript.delta',
            {'response_id': 'r$i', 'delta': '答'});
        socket.emit(completed, {'item_id': id, 'transcript': '问$i'});
        if (id.isNotEmpty) {
          socket.emit(completed, {'item_id': id, 'transcript': '问$i'});
        }
        socket.emit('response.audio_transcript.done',
            {'response_id': 'r$i', 'transcript': '答$i'});
        socket.emit('response.done', {
          'response': {'id': 'r$i', 'status': 'completed'}
        });
        await Future<void>.delayed(Duration.zero);
        player.chunks.last.onPlayed!();
      }
      expect(errors, isEmpty);
      expect(player.stops, 0);
      expect(player.chunks, hasLength(4));
      expect(transcript.finished.map((t) => t.text.toString()),
          ['问0', '答0', '问1', '答1', '问2', '答2', '问3', '答3']);
      final stats = call.stepDiagnostics!;
      expect(stats, contains('未静音时收音 3 块，其中 3 块'));
      expect(stats, contains('开口 4 次，判停 4 次，用户转写 4 条'));
      expect(stats, matches(RegExp(r'判停到转写 [0-9]+ms，到音频首包 [0-9]+ms')));
      expect(stats, isNot(contains('问')));
      expect(stats, isNot(contains(key)));
      final record = GptLiveCallRecord(
        startedAt: DateTime(2026),
        seconds: 5,
        reason: 'user',
        stepDiagnostics: stats,
      );
      expect(GptLiveCallRecord.fromJson(record.toJson()).describe(),
          contains(stats));
      expect(
          GptLiveCallRecord.fromJson(
                  record.toJson()..remove('step_diagnostics'))
              .stepDiagnostics,
          isNull);
      await mic.chunks.close();
      expect(errors.single, contains('麦克风收音中断'));
    });
  }

  for (final route in [usage, plan]) {
    test('${route.label} 自检使用对应路径和共享音色，不发送音频', () async {
      await LiveVoiceSettings.setStepVoice('voice25');
      final result = LiveVoiceProbe.run(
          provider: route,
          apiKey: key,
          stepConnect: (uri, secret, _) {
            final prefix = route == plan ? '/step_plan' : '';
            expect(uri.toString(),
                'wss://api.stepfun.com$prefix/v1/realtime?model=stepaudio-2.5-realtime');
            expect(secret, key);
            return socket;
          });
      socket.emit('session.created');
      socket.emit('session.updated', {
        'session': {'voice': 'voice25'}
      });
      expect((await result).ok, isTrue);
      expect(socket.sink.sent.single['session']['voice'], 'voice25');
      expect(socket.sink.closed, isTrue);
    });
  }

  test('2.5 开关切换路由，不影响 3，切换模型再回来仍记得上次选择', () async {
    expect(await LiveVoiceSettings.getStepUsePlan(), isFalse);
    expect(plan.modelSelection, usage);
    expect(usage.withStepPlan(true), plan);
    expect(plan.withStepPlan(false), usage);
    expect(provider.withStepPlan(true), provider);
    await LiveVoiceSettings.setProvider(plan);
    await LiveVoiceSettings.setProvider(provider);
    expect(await LiveVoiceSettings.getStepUsePlan(), isTrue);
    expect(
        StepAudioProtocol.endpoint(await LiveVoiceSettings.getProvider()).path,
        '/v1/realtime');
    await LiveVoiceSettings.setProvider(usage);
    expect(await LiveVoiceSettings.getStepUsePlan(), isFalse);
  });

  for (final route in [usage, plan, provider]) {
    test('${route.label} 旧版密钥和音色按已保存入口合并，显式清空后不会复活', () async {
      SharedPreferences.setMockInitialValues({
        'live_voice.provider': route.id,
        'live_voice.step_voice': 'voice3',
        'live_voice.step25_voice': 'voice25',
      });
      FlutterSecureStorage.setMockInitialValues({
        'live_voice.step_api_key': 'usage-key',
        'live_voice.step_plan_api_key': 'plan-key',
      });
      expect(await LiveVoiceSettings.getStepUsePlan(), route == plan);
      expect(await LiveVoiceSettings.getStepApiKey(),
          route == plan ? 'plan-key' : 'usage-key');
      expect(await LiveVoiceSettings.getStepVoice(),
          route.isStep25 ? 'voice25' : 'voice3');
      await LiveVoiceSettings.setStepApiKey(' shared-key ');
      await LiveVoiceSettings.setStepVoice(' shared-voice ');
      await LiveVoiceSettings.setProvider(route == plan ? provider : plan);
      expect(await LiveVoiceSettings.getStepApiKey(), 'shared-key');
      expect(await LiveVoiceSettings.getStepVoice(), 'shared-voice');
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getKeys().map(prefs.get), isNot(contains('shared-key')));
      await LiveVoiceSettings.setStepApiKey('');
      await LiveVoiceSettings.setStepVoice('');
      expect(await LiveVoiceSettings.getStepApiKey(), isNull);
      expect(await LiveVoiceSettings.getStepVoice(), isNull);
    });
  }

  test('订阅额度错误只在套餐入口提示，普通限速不报额度不足', () {
    expect(StepAudioProtocol.planError(plan, 'HTTP status code 402'),
        contains('未切换到按量'));
    expect(StepAudioProtocol.planError(usage, 'quota exceeded'), isNull);
    expect(StepAudioProtocol.planError(plan, 'HTTP status code 429'), isNull);
  });

  test('订阅不可用时关闭连接，不尝试按量接口', () async {
    final attempts = <Uri>[];
    final result = LiveVoiceProbe.run(
        provider: plan,
        apiKey: key,
        stepVoice: '',
        stepConnect: (uri, secret, _) {
          attempts.add(uri);
          return socket;
        });
    socket.emit('error', {
      'error': {'message': 'quota exceeded'}
    });
    final rejected = await result;
    expect(rejected.ok, isFalse);
    expect(rejected.message, contains('套餐额度不足'));
    expect(attempts.single.path, '/step_plan/v1/realtime');
    expect(socket.sink.closed, isTrue);
  });

  test('2.5 判停后等待一分钟不重试，丢弃旧回复重发，收到当轮音频即清除提示', () {
    final clock = _Clock();
    final sent = <String>[];
    final audio = <Uint8List>[];
    final session = StepAudioSession(
        provider: usage,
        instructions: '',
        voiceName: null,
        send: sent.add,
        onReady: () {},
        onError: fail,
        onAudio: audio.add,
        clock: clock);
    void emit(String type, [Map<String, dynamic> data = const {}]) =>
        session.handle(jsonEncode({'type': type, ...data}));
    emit('session.created');
    emit('session.updated');
    emit('response.created', {
      'response': {'id': 'first'}
    });
    emit('response.done', {
      'response': {'id': 'first', 'status': 'completed'}
    });
    emit('input_audio_buffer.speech_started', {'item_id': 'third'});
    emit('input_audio_buffer.speech_stopped', {'item_id': 'third'});
    clock.elapsedMilliseconds = 7900;
    expect(session.waitHint, isNull);
    clock.elapsedMilliseconds = 10000;
    expect(session.waitHint, contains('10 秒'));
    emit('response.created', {
      'response': {'id': 'third-reply'}
    });
    emit('response.created', {
      'response': {'id': 'first'}
    });
    emit('response.audio.delta', {'response_id': 'first', 'delta': 'AQIDBA=='});
    expect(audio, isEmpty);
    clock.elapsedMilliseconds = 60000;
    expect(session.diagnostics, contains('等待阶跃回复 60 秒'));
    expect(sent, hasLength(1));
    emit('response.audio.delta',
        {'response_id': 'third-reply', 'delta': 'AQIDBA=='});
    expect(audio.single, [1, 2, 3, 4]);
    expect(session.waitHint, isNull);
    expect(session.diagnostics, contains('到音频首包 60000ms'));
  });

  test('上一轮转写跨轮迟到且重发，按消息 ID 回填一次，不展示文字提示', () {
    final transcript = GptLiveTranscript();
    final session = StepAudioSession(
        provider: provider,
        instructions: '',
        voiceName: null,
        send: (_) {},
        onReady: () {},
        onError: fail,
        onTranscript: transcript.addFlexible);
    void emit(String type, [Map<String, dynamic> data = const {}]) =>
        session.handle(jsonEncode({'type': type, ...data}));
    emit('session.created');
    emit('session.updated');
    emit('conversation.item.created', {
      'item': {
        'role': 'user',
        'content': [
          {'type': 'input_text', 'text': '提示', 'transcript': '隐藏'}
        ]
      }
    });
    for (final id in ['u1', 'u2']) {
      emit('input_audio_buffer.speech_started', {'item_id': id});
      emit('input_audio_buffer.speech_stopped', {'item_id': id});
      emit('response.created', {
        'response': {'id': 'r$id'}
      });
      emit('response.audio_transcript.done',
          {'response_id': 'r$id', 'transcript': '回复$id'});
    }
    for (final id in ['u2', 'u1', 'u2']) {
      emit('conversation.item.input_audio_transcription.completed',
          {'item_id': id, 'transcript': id});
    }
    expect(transcript.finished.map((t) => t.text.toString()),
        ['u1', '回复u1', 'u2', '回复u2']);
    expect(session.diagnostics, contains('用户转写 2 条'));
  });
}
