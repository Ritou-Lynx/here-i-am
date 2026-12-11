import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/live_voice/pcm_chunk_player.dart';

/// 假的播放流：测试里手动推进「已经播出去的帧数」。
class _FakeOutput implements PcmOutput {
  final writes = <Uint8List>[];
  var opened = 0;
  var closed = 0;
  var frames = 0;
  var available = true;

  @override
  Future<bool> probe() async => available;

  @override
  Future<void> open(int sampleRate) async {
    opened++;
  }

  @override
  Future<void> write(Uint8List pcm) async {
    writes.add(pcm);
  }

  @override
  Future<int> playedFrames() async => frames;

  @override
  Future<void> close() async {
    closed++;
  }
}

void main() {
  const settle = Duration(milliseconds: 60);

  test('有原生流通道时按帧对齐回执，没播到就不回', () async {
    final output = _FakeOutput();
    final player = PcmChunkPlayer(output: output);
    final played = <int>[];

    for (var i = 0; i < 3; i++) {
      await player.enqueue(PcmPlaybackChunk(
        pcm: Uint8List(1000), // 500 帧
        sampleRate: 24000,
        onPlayed: () => played.add(i),
      ));
    }
    await Future<void>.delayed(settle);
    expect(output.opened, 1);
    expect(output.writes.length, 3);
    expect(played, isEmpty, reason: '一帧都没播出去，不能回执');

    output.frames = 500;
    await Future<void>.delayed(settle);
    expect(played, [0]);

    output.frames = 1500;
    await Future<void>.delayed(settle);
    expect(played, [0, 1, 2]);

    await player.dispose();
  });

  test('不足两个采样的块立刻回执，不进播放流', () async {
    final output = _FakeOutput();
    final player = PcmChunkPlayer(output: output);
    var fired = 0;

    await player.enqueue(PcmPlaybackChunk(
      pcm: Uint8List(2),
      sampleRate: 24000,
      onPlayed: () => fired++,
    ));

    expect(fired, 1, reason: '不回执的话上游会一直等这一块');
    expect(output.writes, isEmpty);
    expect(output.opened, 0);

    await player.dispose();
  });

  test('stop 丢掉还没播的块，返回这一轮已播毫秒', () async {
    final output = _FakeOutput();
    final player = PcmChunkPlayer(output: output);
    final played = <int>[];

    for (var i = 0; i < 2; i++) {
      await player.enqueue(PcmPlaybackChunk(
        pcm: Uint8List(4800), // 2400 帧 @24000Hz = 100ms
        sampleRate: 24000,
        onPlayed: () => played.add(i),
      ));
    }
    output.frames = 2400;
    await Future<void>.delayed(settle);
    expect(played, [0]);

    final playedMs = await player.stop();
    expect(playedMs, 100);
    expect(played, [0], reason: '被打断的块不能回「播完了」');
    expect(output.closed, greaterThanOrEqualTo(1));

    await player.dispose();
  });

  test('resetPlayed 之后已播毫秒从零算起，回执不受影响', () async {
    final output = _FakeOutput();
    final player = PcmChunkPlayer(output: output);
    final played = <int>[];

    await player.enqueue(PcmPlaybackChunk(
      pcm: Uint8List(4800),
      sampleRate: 24000,
      onPlayed: () => played.add(0),
    ));
    output.frames = 2400;
    await Future<void>.delayed(settle);
    expect(player.playedMs, 100);

    player.resetPlayed();
    expect(player.playedMs, 0);

    await player.enqueue(PcmPlaybackChunk(
      pcm: Uint8List(4800),
      sampleRate: 24000,
      onPlayed: () => played.add(1),
    ));
    output.frames = 4800;
    await Future<void>.delayed(settle);
    expect(played, [0, 1]);

    await player.dispose();
  });
}
