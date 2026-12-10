import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/live_voice/haru_live_protocol.dart';
import 'package:memex/data/services/live_voice/haru_reference_audio.dart';
import 'package:memex/data/services/live_voice/live_voice_persona.dart';
import 'package:memex/data/services/live_voice/live_voice_probe.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 造一段 PCM16 WAV，采样率/声道/时长可控，用来喂归一化。
Uint8List makeWav({
  required int rate,
  required int channels,
  required double seconds,
}) {
  final frames = (rate * seconds).round();
  final pcm = ByteData(frames * channels * 2);
  for (var i = 0; i < frames * channels; i++) {
    pcm.setInt16(i * 2, (i * 37) % 30000 - 15000, Endian.little);
  }
  final b = BytesBuilder();
  void str(String s) => b.add(s.codeUnits);
  void u32(int v) => b.add(Uint8List.fromList(
      [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]));
  void u16(int v) => b.add(Uint8List.fromList([v & 0xff, (v >> 8) & 0xff]));
  final dataSize = pcm.lengthInBytes;
  str('RIFF');
  u32(36 + dataSize);
  str('WAVE');
  str('fmt ');
  u32(16);
  u16(1);
  u16(channels);
  u32(rate);
  u32(rate * channels * 2);
  u16(channels * 2);
  u16(16);
  str('data');
  u32(dataSize);
  b.add(pcm.buffer.asUint8List());
  return b.toBytes();
}

void main() {
  final now = DateTime(2026, 12, 9, 23, 40);

  LiveVoiceIdentity sample({
    String extra = '',
    String callReason = '',
    String persona = '独特的恋人设定，只属于身份正文',
  }) {
    return LiveVoiceIdentity(
      name: '林埃',
      persona: persona,
      now: now,
      extra: extra,
      callReason: callReason,
    );
  }

  test('默认地址是 hosted v1，补 scheme 去尾斜杠', () {
    expect(HaruLiveProtocol.defaultBaseUrl, 'https://api.higurashi.ai/v1');
    expect(HaruLiveProtocol.normalizeBaseUrl(null),
        'https://api.higurashi.ai/v1');
    expect(HaruLiveProtocol.normalizeBaseUrl('http://127.0.0.1:8000/'),
        'http://127.0.0.1:8000');
    expect(HaruLiveProtocol.normalizeBaseUrl('api.example.com/v1'),
        'https://api.example.com/v1');
  });

  test('密钥走 Bearer，空密钥不发 Authorization', () {
    expect(HaruLiveProtocol.headers('').containsKey('Authorization'), isFalse);
    expect(HaruLiveProtocol.headers('secret')['Authorization'], 'Bearer secret');
  });

  test('session 只带 instructions 和 language，model 可选', () {
    final plain = HaruLiveProtocol.sessionSettings(instructions: '卡');
    expect(plain.keys, ['instructions', 'language']);
    expect(plain['language'], HaruLiveProtocol.callLanguage);
    expect(
      HaruLiveProtocol.sessionSettings(instructions: '卡', language: 'zh')['language'],
      'zh',
    );
    final withModel =
        HaruLiveProtocol.sessionSettings(instructions: '卡', model: ' m1 ');
    expect(withModel['model'], 'm1');
    expect(HaruLiveProtocol.referenceCard(), isEmpty);
    expect(HaruLiveProtocol.referenceCard(referenceSeconds: 30),
        {'reference_seconds': 30});
  });

  test('multipart 四个 part 顺序对，文本 part 不带文件名', () {
    final wav = Uint8List.fromList([1, 2, 3, 4]);
    final body = HaruLiveProtocol.realtimeCallBody(
      sdp: 'v=0',
      session: const {'instructions': '卡'},
      wav: wav,
      referenceCard: const {},
      boundary: 'B',
    );
    final text = utf8.decode(body);
    final iSdp = text.indexOf('name="sdp"');
    final iSession = text.indexOf('name="session"');
    final iAudio = text.indexOf('name="reference_audio"');
    final iCard = text.indexOf('name="reference_card"');
    expect(iSdp, greaterThanOrEqualTo(0));
    expect(iSdp, lessThan(iSession));
    expect(iSession, lessThan(iAudio));
    expect(iAudio, lessThan(iCard));
    expect(text, contains('name="sdp"\r\n'));
    expect(text, contains('name="session"\r\n'));
    expect(text, contains('name="reference_audio"; filename="reference.wav"'));
    expect(text, contains('name="reference_card"\r\n'));
    expect(text, endsWith('--B--\r\n'));
    // session part 的 payload 是合法 JSON，音频字节原样在里头。
    final sessionAt = text.indexOf('name="session"\r\n');
    final payloadAt = text.indexOf('\r\n\r\n', sessionAt) + 4;
    final payloadEnd = text.indexOf('\r\n--B', payloadAt);
    expect(jsonDecode(text.substring(payloadAt, payloadEnd)),
        {'instructions': '卡'});
    expect(body.contains(1), isTrue);
  });

  test('Location 头取呼叫 id', () {
    expect(HaruLiveProtocol.parseCallId('/v1/realtime/calls/call_abc'),
        'call_abc');
    expect(HaruLiveProtocol.parseCallId(null), isNull);
    expect(HaruLiveProtocol.parseCallId(''), isNull);
    expect(HaruLiveProtocol.parseCallId('/v1/realtime/calls/'), isNull);
  });

  test('参考音频限制解析，缺字段回落到文档示例值', () {
    final limits = HaruReferenceLimits.fromJson({
      'min_seconds': 3,
      'max_seconds': 180,
      'default_seconds': 180,
      'max_wav_bytes': 8640044,
      'sample_rate_hz': 24000,
      'persona_max_tokens': 4096,
      'persona_max_chars': 4000,
    });
    expect(limits.sampleRateHz, 24000);
    expect(limits.maxWavBytes, 8640044);
    expect(limits.personaMaxChars, 4000);
    final bare = HaruReferenceLimits.fromJson({});
    expect(bare.minSeconds, 3);
    expect(bare.sampleRateHz, 24000);
    expect(bare.personaMaxChars, isNull);
  });

  test('44.1kHz 立体声 WAV 归一到 24kHz 单声道 PCM16', () {
    final out = HaruReferenceAudio.normalize(
      makeWav(rate: 44100, channels: 2, seconds: 4),
    );
    expect(out.seconds, closeTo(4, 0.01));
    final header = ByteData.sublistView(out.bytes);
    expect(String.fromCharCodes(out.bytes.sublist(0, 4)), 'RIFF');
    expect(header.getUint16(22, Endian.little), 1); // 单声道
    expect(header.getUint32(24, Endian.little), 24000);
    expect(header.getUint16(34, Endian.little), 16);
    expect(out.bytes.length, 44 + 4 * 24000 * 2);
    expect(out.bytes.length, lessThanOrEqualTo(8640044));
  });

  test('超长参考音频按尾部裁到上限', () {
    final out = HaruReferenceAudio.normalize(
      makeWav(rate: 16000, channels: 1, seconds: 4),
      maxSeconds: 2,
    );
    expect(out.seconds, 2);
    expect(out.bytes.length, 44 + 2 * 24000 * 2);
  });

  test('非 WAV 直接拒绝并指路「录一段」', () {
    expect(
      () => HaruReferenceAudio.normalize(Uint8List.fromList(
          utf8.encode('ID3 fake mp3 header padding padding padding'))),
      throwsA(isA<GptLiveException>().having(
          (e) => e.code, 'code', 'bad_reference')),
    );
  });

  test('events 通道五种事件都认，坏消息返回 null', () {
    expect(HaruLiveProtocol.parseEvent(jsonEncode({'type': 'session.ready'}))!
        .isReady, isTrue);
    final text = HaruLiveProtocol.parseEvent(
        jsonEncode({'type': 'text', 'text': '在呢'}))!;
    expect(text.isText, isTrue);
    expect(text.text, '在呢');
    final error = HaruLiveProtocol.parseEvent(
        jsonEncode({'type': 'error', 'message': 'reference_not_found'}))!;
    expect(error.isError, isTrue);
    expect(error.message, 'reference_not_found');
    expect(HaruLiveProtocol.parseEvent(jsonEncode({'type': 'session.done'}))!
        .isDone, isTrue);
    final latency = HaruLiveProtocol.parseEvent(
        jsonEncode({'type': 'latency', 'lag_ms': 12.5}))!;
    expect(latency.isLatency, isTrue);
    expect(latency.lagMs, 12.5);

    expect(HaruLiveProtocol.parseEvent('nope'), isNull);
    expect(HaruLiveProtocol.parseEvent(jsonEncode([1])), isNull);
    expect(HaruLiveProtocol.parseEvent(jsonEncode({'text': 'x'})), isNull);
  });

  test('角色卡用官方中文模板的 lead 和字段头，规则收进情境', () {
    final card = LiveVoicePersona.haruCard(sample(extra: '叫我小橙'));
    expect(card, startsWith('你是下面描述的人物，正在和对方进行语音对话。'));
    expect(card, contains('【你的人物设定】'));
    expect(card, contains('独特的恋人设定，只属于身份正文'));
    expect(card, contains('【你的名字】\n林埃'));
    expect(card, contains('【你的附和】\n适量'));
    expect(card, contains('【情境】'));
    expect(card, contains('2026-12-09 23:40'));
    expect(card, contains('叫我小橙'));
    expect(card, isNot(contains('## 通话规则')));
    expect(card, isNot(contains('交给后台')));
    expect(card.length, lessThanOrEqualTo(HaruLiveProtocol.systemPromptMaxChars));
  });

  test('英语通信用官方 en 模板 lead 与字段头，语言钉死英语', () {
    final card = LiveVoicePersona.haruCard(
      sample(extra: 'call me Orange'),
      language: 'en',
    );
    expect(
      card,
      startsWith(
        'You are the person described below, talking with the other person '
        'by voice.',
      ),
    );
    expect(card, contains('[Your Persona]'));
    expect(card, contains('[Your Name]\n林埃'));
    expect(card, contains('[Your Backchannels]\nmoderate'));
    expect(card, contains('[Situation]'));
    expect(card, contains('Use English only for this call'));
    expect(card, contains('Speak English regardless'));
    expect(card, contains('call me Orange'));
    expect(card, isNot(contains('【')));
    final nudge = LiveVoicePersona.haruCard(
      sample(callReason: 'still scrolling'),
      language: 'en',
    );
    expect(nudge, contains('You speak first once connected'));
    expect(nudge, contains('still scrolling'));
  });

  test('催睡来电写进情境让她先开口；服务端字数上限可覆盖', () {
    final nudge = LiveVoicePersona.haruCard(sample(callReason: '还在刷手机'));
    expect(nudge, contains('接通后你先开口'));
    expect(nudge, contains('还在刷手机'));

    final long = LiveVoicePersona.haruCard(sample(persona: '长' * 9000));
    expect(long.length, lessThanOrEqualTo(4000));
    final tight =
        LiveVoicePersona.haruCard(sample(persona: '长' * 9000), maxChars: 1200);
    expect(tight.length, lessThanOrEqualTo(1200));
  });

  test('Haru 进 provider 表，parse 认得它的 id', () {
    expect(LiveVoiceProvider.parse('haru_live'), LiveVoiceProvider.haruLive);
    expect(LiveVoiceProvider.haruLive.modelId, 'haru-122b-a10b-preview');
    expect(LiveVoiceProvider.haruLive.injection, contains('参考音频'));
  });

  test('Haru 的地址和参考音频路径单独存，空值清掉', () async {
    SharedPreferences.setMockInitialValues({});
    expect(await LiveVoiceSettings.getHaruBaseUrl(), isNull);
    expect(await LiveVoiceSettings.getHaruReferencePath(), isNull);
    await LiveVoiceSettings.setHaruBaseUrl(' http://h:8000/ ');
    await LiveVoiceSettings.setHaruReferencePath('/tmp/voice.wav');
    expect(await LiveVoiceSettings.getHaruBaseUrl(), 'http://h:8000/');
    expect(await LiveVoiceSettings.getHaruReferencePath(), '/tmp/voice.wav');
    await LiveVoiceSettings.setHaruBaseUrl('  ');
    await LiveVoiceSettings.setHaruReferencePath(null);
    expect(await LiveVoiceSettings.getHaruBaseUrl(), isNull);
    expect(await LiveVoiceSettings.getHaruReferencePath(), isNull);
  });

  test('Haru 通话语言显式可选：默认 en，zh/en 存读，非法值回落', () async {
    SharedPreferences.setMockInitialValues({});
    expect(await LiveVoiceSettings.getHaruLanguage(), 'en');
    await LiveVoiceSettings.setHaruLanguage('zh');
    expect(await LiveVoiceSettings.getHaruLanguage(), 'zh');
    await LiveVoiceSettings.setHaruLanguage('ja');
    expect(await LiveVoiceSettings.getHaruLanguage(), 'en');
    await LiveVoiceSettings.setHaruLanguage('en');
    expect(await LiveVoiceSettings.getHaruLanguage(), 'en');
  });

  test('Haru 的 HTTP 拒绝复用自检的分级说法', () {
    const billing =
        GptLiveException('server', 'HTTP status code 402: credits exhausted');
    expect(LiveVoiceProbe.stageForError(billing), 'billing');
    expect(LiveVoiceProbe.describeError(billing), contains('额度'));
    const auth = GptLiveException('server', 'HTTP status code 401: bad key');
    expect(LiveVoiceProbe.stageForError(auth), 'auth');
  });
}