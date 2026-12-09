import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/live_voice/live_voice_probe.dart';

void main() {
  const upgraded402 =
      'WebSocketChannelException: WebSocketException: connection was not '
      'upgraded to web socket, HTTP status code 402';
  const upgraded403 =
      'WebSocketChannelException: WebSocketException: connection was not '
      'upgraded to web socket, HTTP status code 403';

  test('402 归到计费类，并说清是余额或额度问题', () {
    expect(LiveVoiceProbe.stageForError(upgraded402), 'billing');
    final text = LiveVoiceProbe.describeError(upgraded402);
    expect(text, contains('HTTP 402'));
    expect(text, contains('余额'));
    expect(text, contains(upgraded402));
  });

  test('401/403 仍是密钥类，400/404/429 是被拒，5xx 是服务端', () {
    expect(LiveVoiceProbe.stageForError(upgraded403), 'auth');
    expect(
      LiveVoiceProbe.describeError(upgraded403),
      contains('密钥'),
    );
    expect(
      LiveVoiceProbe.stageForError('HTTP status code 400'),
      'rejected',
    );
    expect(
      LiveVoiceProbe.stageForError('HTTP status code 404'),
      'rejected',
    );
    expect(
      LiveVoiceProbe.stageForError('HTTP status code 429'),
      'rejected',
    );
    expect(
      LiveVoiceProbe.describeError('HTTP status code 429'),
      contains('限流'),
    );
    expect(
      LiveVoiceProbe.stageForError('HTTP status code 503'),
      'server',
    );
    expect(
      LiveVoiceProbe.describeError('HTTP status code 503'),
      contains('服务端'),
    );
  });

  test('没有状态码的异常仍按网络类兜底', () {
    const lookup = 'SocketException: Failed host lookup: api.mosi.cn';
    expect(LiveVoiceProbe.stageForError(lookup), 'network');
    expect(LiveVoiceProbe.describeError(lookup), contains('连不上服务器'));
    expect(
      LiveVoiceProbe.stageForError(const SocketException('Connection refused')),
      'network',
    );
  });

  test('状态码不在文本里的 402 不会被误判成计费类', () {
    expect(LiveVoiceProbe.stageForError('connection reset after 402 ms'),
        'network');
  });
}
