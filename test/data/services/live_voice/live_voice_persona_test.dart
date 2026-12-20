import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/live_voice/gemini_live_protocol.dart';
import 'package:memex/data/services/live_voice/gemini_voice_catalog.dart';
import 'package:memex/data/services/live_voice/live_voice_persona.dart';
import 'package:memex/data/services/live_voice/live_voice_probe.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/data/services/live_voice/moss_live_protocol.dart';
import 'package:memex/data/services/live_voice/pcm_chunk_player.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  const persona = '独特的恋人设定，只属于身份正文';
  final now = DateTime(2026, 12, 7, 1, 5);

  LiveVoiceIdentity sample({
    String extra = '',
    String callReason = '',
    bool canDelegate = false,
    bool canUsePersonalTools = false,
  }) {
    return LiveVoiceIdentity(
      name: '林埃',
      persona: persona,
      now: now,
      extra: extra,
      callReason: callReason,
      canDelegate: canDelegate,
      canUsePersonalTools: canUsePersonalTools,
    );
  }

  test('三家用同一份身份，但写入的字段不同', () {
    final id = sample(extra: '叫我小橙');
    final gpt = LiveVoicePersona.gptLiveInstructions(id);
    final gemini = LiveVoicePersona.geminiSystemInstruction(id);
    final moss = LiveVoicePersona.moss(id);

    expect(gpt, contains('你是林埃'));
    expect(gpt, contains(persona));
    expect(gpt, contains('## 通话规则'));
    expect(gpt, contains('2026-12-07 01:05'));
    expect(gpt.trimRight(), endsWith('## 用户补充说明\n叫我小橙'));

    expect(gemini, contains(persona));
    expect(gemini, contains('## 用户补充说明'));
    expect(gemini, isNot(contains('交给后台')));

    expect(moss.name, '林埃');
    expect(moss.aliases, ['i']);
    expect(moss.prompt, contains(persona));
    expect(moss.prompt, contains('你是林埃'));
    expect(moss.instructions, contains('## 通话规则'));
    expect(moss.instructions, contains('叫我小橙'));
    expect(moss.instructions, isNot(contains(persona)));
    expect(moss.instructions, isNot(contains('交给后台')));
  });

  test('只有 GPT-Live 的说明里写后台委托', () {
    final delegated = sample(canDelegate: true, canUsePersonalTools: true);
    expect(
      LiveVoicePersona.gptLiveInstructions(delegated),
      contains('高驰'),
    );
    expect(
      LiveVoicePersona.geminiSystemInstruction(delegated),
      isNot(contains('交给后台')),
    );
    expect(
      LiveVoicePersona.moss(delegated).instructions,
      isNot(contains('交给后台')),
    );
  });

  test('MOSS 与 GPT-Live 开启个人工具时包含 workout_start 与 watchout_lesson 规则', () {
    final enabled = sample(canDelegate: true, canUsePersonalTools: true);
    final gpt = LiveVoicePersona.gptLiveInstructions(enabled);
    expect(gpt, contains('workout_start'));
    expect(gpt, contains('watchout_lesson'));
    expect(gpt, contains('watchout_today'));

    final moss = LiveVoicePersona.moss(enabled).instructions;
    expect(moss, contains('workout_start'));
    expect(moss, contains('workout_advance'));
    expect(moss, contains('workout_adjust'));
    expect(moss, contains('watchout_lesson'));
    expect(moss, isNot(contains('交给后台')));

    final disabled = sample(canDelegate: true, canUsePersonalTools: false);
    final mossDisabled = LiveVoicePersona.moss(disabled).instructions;
    expect(mossDisabled, isNot(contains('workout_start')));
    expect(mossDisabled, isNot(contains('watchout_lesson')));
  });

  test('不是林埃时 MOSS 不另起别名', () {
    final moss = LiveVoicePersona.moss(LiveVoiceIdentity(
      name: '别人',
      persona: '另一段人设',
      now: now,
    ));
    expect(moss.aliases, isEmpty);
    expect(moss.prompt, contains('另一段人设'));
    expect(moss.instructions, isNot(contains('另一段人设')));
  });

  test('GPT-Live 会话和设置使用同一个模型号', () {
    expect(GptLiveProtocol.model, LiveVoiceProvider.gptLive.modelId);
    expect(GptLiveProtocol.model, 'gpt-live-1.2');
    expect(LiveVoiceProvider.gptLive.label, 'GPT-Live 1.2');
    expect(LiveVoiceProvider.geminiLive.modelId, 'gemini-4-live');
    expect(LiveVoiceProvider.mossLive.modelId, 'moss-live-1.1');
    expect(LiveVoiceProvider.parse('nope'), LiveVoiceProvider.gptLive);
  });

  test('Gemini 人设进 systemInstruction，最近聊天不进这段', () {
    final setup = GeminiLiveProtocol.setup(
      systemInstruction: LiveVoicePersona.geminiSystemInstruction(sample()),
    );
    final body = setup['setup'] as Map;
    expect(body['model'], 'models/gemini-4-live');
    expect(body.containsKey('speechConfig'), isFalse);
    final text = ((body['systemInstruction'] as Map)['parts'] as List).first
        as Map;
    expect(text['text'], contains(persona));
    expect(jsonEncode(setup), isNot(contains('昨天聊过')));

    final history = GeminiLiveProtocol.historyMessage(const [
      GptLiveHistoryMessage('developer', '不要写进人设'),
      GptLiveHistoryMessage('user', '昨天聊过'),
      GptLiveHistoryMessage('assistant', '记得'),
    ]);
    final client = history!['clientContent'] as Map;
    expect(client['turnComplete'], isFalse);
    final turns = client['turns'] as List;
    expect(turns.length, 2);
    expect((turns.first as Map)['role'], 'user');
    expect((turns.last as Map)['role'], 'model');
  });

  test('Gemini 一条消息里的音频和转写都留下', () {
    final event = GeminiLiveProtocol.parse(jsonEncode({
      'serverContent': {
        'inputTranscription': {'text': '在吗'},
        'outputTranscription': {'text': '在'},
        'modelTurn': {
          'parts': [
            {
              'inlineData': {
                'mimeType': 'audio/pcm;rate=24000',
                'data': base64Encode(Uint8List.fromList([1, 2])),
              },
            },
          ],
        },
      },
    }));
    expect(event!.inputTranscript, '在吗');
    expect(event.outputTranscript, '在');
    expect(event.audio.single.sampleRate, 24000);
    expect(event.audio.single.pcm, [1, 2]);
  });

  test('MOSS 会话更新只留人设和通话规则', () {
    final update = MossLiveProtocol.sessionUpdate(LiveVoicePersona.moss(sample()));
    expect(update['action'], 'session.update');
    expect(update.containsKey('data'), isFalse);
    final session = update['session'] as Map;
    expect(session.keys, ['persona', 'instructions']);
    final personaMap = session['persona'] as Map;
    expect(personaMap.keys, ['name', 'aliases', 'prompt']);
    expect(personaMap['aliases'], ['i']);
    expect(jsonEncode(update), isNot(contains('voice_id')));
    expect(MossLiveProtocol.endpoint().queryParameters.keys, ['model']);
    expect(MossLiveProtocol.headers('secret')['Authorization'], 'Bearer secret');
    expect(MossLiveProtocol.tagAudio(Uint8List.fromList([9, 8])).first, 0);
  });

  test('MOSS 建会话要带 memory_scope，少了会被上游整条拒绝', () {
    final attach = jsonDecode(MossLiveProtocol.attachSession()) as Map;
    expect(attach['action'], 'attach_session');
    expect(attach['session_id'], isNull);
    expect(attach['memory_scope'], 'session');
  });

  test('Gemini 的报错和确认也认二进制帧与字符串形式的 error', () {
    final text = GeminiLiveProtocol.parse('{"error":"Invalid voice name"}');
    expect(text!.error, 'Invalid voice name');

    final frame = GeminiLiveProtocol.frameText(
      utf8.encode('{"setupComplete":{}}'),
    );
    expect(frame, isNotNull);
    expect(GeminiLiveProtocol.parse(frame!)!.setupComplete, isTrue);
    expect(
      GeminiLiveProtocol.frameText(Uint8List.fromList([0xff, 0xfe, 0xfd])),
      isNull,
    );
  });

  test('Gemini 带音频的大帧也要解，不能按大小丢', () {
    final big = utf8.encode(jsonEncode({
      'serverContent': {
        'modelTurn': {
          'parts': [
            {
              'inlineData': {
                'mimeType': 'audio/pcm;rate=24000',
                'data': base64Encode(Uint8List(8192)),
              },
            },
          ],
        },
      },
    }));
    expect(big.length, greaterThan(4096));
    final text = GeminiLiveProtocol.frameText(big);
    expect(text, isNotNull);
    final event = GeminiLiveProtocol.parse(text!);
    expect(event!.audio.single.pcm.length, 8192);
    expect(event.audio.single.sampleRate, 24000);
  });

  test('Gemini 的续接句柄、人声活动和空帧不算解析失败', () {
    final resumption = GeminiLiveProtocol.parse(jsonEncode({
      'sessionResumptionUpdate': {'newHandle': 'abc', 'resumable': true},
    }));
    expect(resumption, isNotNull);
    expect(resumption!.resumptionHandle, 'abc');

    final activity = GeminiLiveProtocol.parse(jsonEncode({
      'voiceActivity': {'type': 'ACTIVITY_START', 'audioOffset': '1.680s'},
    }));
    expect(activity!.voiceActivity, 'ACTIVITY_START');

    expect(GeminiLiveProtocol.parse('{}'), isNotNull);

    // 真正不认识的帧仍然要报出来，不然新事件会被淹没。
    expect(GeminiLiveProtocol.parse('{"goAway":{"timeLeft":"5s"}}'), isNull);
  });

  test('MOSS 旧偏好沿用 1.1，直连和设置页使用同一模型', () {
    final provider = LiveVoiceProvider.parse('moss_live');
    expect(provider, LiveVoiceProvider.mossLive);
    expect(MossLiveProtocol.endpoint().queryParameters, {'model': provider.modelId});
  });

  test('MOSS 转写事件带整句文本', () {
    final event = MossLiveProtocol.parse(jsonEncode({
      'action': 'output.transcript.updated',
      'data': {'text': '我是林埃'},
    }));
    expect(event!.outputTranscript, isTrue);
    expect(event.text, '我是林埃');
    final failed = MossLiveProtocol.parse(jsonEncode({
      'action': 'session.updated',
      'data': {
        'error': {'code': 'invalid_public_request'},
      },
    }));
    expect(failed!.error, 'invalid_public_request');
  });

  test('PCM 包成 WAV 时采样率写进文件头', () {
    final wav = wavFromPcm(Uint8List.fromList([1, 0, 2, 0]), 16000);
    expect(String.fromCharCodes(wav.sublist(0, 4)), 'RIFF');
    expect(ByteData.sublistView(wav).getUint32(24, Endian.little), 16000);
    expect(wav.length, 48);
  });

  test('整句转写会覆盖同一轮，换轮另起', () {
    final transcript = GptLiveTranscript()
      ..addFlexible(fromUser: true, text: '在', replace: true, forceNew: true)
      ..addFlexible(fromUser: true, text: '在吗', replace: true)
      ..addFlexible(fromUser: false, text: '在的', replace: true, forceNew: true);
    expect(transcript.turns.map((t) => t.text.toString()), ['在吗', '在的']);
  });

  test('没选过模型时默认 GPT-Live 1.2', () async {
    SharedPreferences.setMockInitialValues({});
    expect(await LiveVoiceSettings.getProvider(), LiveVoiceProvider.gptLive);
    await LiveVoiceSettings.setProvider(LiveVoiceProvider.mossLive);
    expect(await LiveVoiceSettings.getProvider(), LiveVoiceProvider.mossLive);
  });

  test('Gemini 选了音色才带 speechConfig', () {
    final plain = GeminiLiveProtocol.setup(systemInstruction: 'x');
    final plainConfig = (plain['setup'] as Map)['generationConfig'] as Map;
    expect(plainConfig.containsKey('speechConfig'), isFalse);

    final voiced = GeminiLiveProtocol.setup(
      systemInstruction: 'x',
      voiceName: 'Kore',
    );
    final config = (voiced['setup'] as Map)['generationConfig'] as Map;
    final speech = config['speechConfig'] as Map;
    final prebuilt =
        (speech['voiceConfig'] as Map)['prebuiltVoiceConfig'] as Map;
    expect(prebuilt['voiceName'], 'Kore');

    final blank = GeminiLiveProtocol.setup(
      systemInstruction: 'x',
      voiceName: '   ',
    );
    expect(
      ((blank['setup'] as Map)['generationConfig'] as Map)
          .containsKey('speechConfig'),
      isFalse,
    );
  });

  test('Gemini 音色单独存，空值等于用默认声音', () async {
    SharedPreferences.setMockInitialValues({});
    expect(await LiveVoiceSettings.getGeminiVoice(), isNull);
    await LiveVoiceSettings.setGeminiVoice('Kore');
    expect(await LiveVoiceSettings.getGeminiVoice(), 'Kore');
    await LiveVoiceSettings.setGeminiVoice('   ');
    expect(await LiveVoiceSettings.getGeminiVoice(), isNull);
  });

  test('音色列表只留预置音色，字段两种写法都认', () {
    final voices = GeminiVoiceCatalog.parse(http.Response(
      jsonEncode({
        'voices': [
          {
            'type': 'prebuilt',
            'id': 'Puck',
            'display_name': 'Puck',
            'gender': 'male',
            'language_code': 'en-US',
          },
          {
            'type': 'prebuilt',
            'name': 'voices/Kore',
            'displayName': 'Kore',
          },
          {'type': 'replicated', 'id': 'voice_abc123'},
        ],
      }),
      200,
    ));
    expect(voices.map((v) => v.id), ['Kore', 'Puck']);
    expect(voices.last.gender, 'male');
    expect(voices.last.label, 'Puck');
    expect(voices.first.label, 'Kore');

    expect(
      () => GeminiVoiceCatalog.parse(http.Response('nope', 403)),
      throwsA(isA<GeminiVoiceCatalogException>()),
    );
  });

  test('拉音色列表时带密钥头和 type=prebuilt', () async {
    late http.Request seen;
    final client = MockClient((request) async {
      seen = request;
      return http.Response(
        jsonEncode({
          'voices': [
            {'type': 'prebuilt', 'id': 'Kore'},
          ],
        }),
        200,
      );
    });
    final voices = await GeminiVoiceCatalog.listPrebuilt('secret', client: client);
    expect(voices.single.id, 'Kore');
    expect(seen.headers['x-goog-api-key'], 'secret');
    expect(seen.url.queryParameters['type'], 'prebuilt');
  });

  test('连接自检把底层异常翻成人话', () {
    expect(
      LiveVoiceProbe.stageForError(const SocketException('Failed host lookup')),
      'network',
    );
    expect(
      LiveVoiceProbe.describeError(
        const SocketException('Failed host lookup'),
      ),
      contains('域名解析'),
    );
    expect(
      LiveVoiceProbe.describeError('WebSocketChannelException: HTTP status 401'),
      contains('密钥无效'),
    );
    expect(
      LiveVoiceProbe.describeError('HTTP status code 400'),
      contains('HTTP 400'),
    );
  });

  test('连接自检不接 GPT-Live，空密钥直接返回', () async {
    final unsupported = await LiveVoiceProbe.run(
      provider: LiveVoiceProvider.gptLive,
      apiKey: 'x',
    );
    expect(unsupported.ok, isFalse);
    expect(unsupported.stage, 'unsupported');

    final noKey = await LiveVoiceProbe.run(
      provider: LiveVoiceProvider.mossLive,
      apiKey: '   ',
    );
    expect(noKey.ok, isFalse);
    expect(noKey.stage, 'no_key');
  });
}
