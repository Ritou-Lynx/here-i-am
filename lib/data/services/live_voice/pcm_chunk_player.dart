import 'dart:async';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';

import 'package:memex/utils/logger.dart';

/// 把一段 16-bit 小端单声道 PCM 包成 WAV，给不吃裸 PCM 的播放器。
Uint8List wavFromPcm(Uint8List pcm, int sampleRate) {
  final dataSize = pcm.length;
  final header = ByteData(44);
  void writeString(int offset, String value) {
    for (var i = 0; i < value.length; i++) {
      header.setUint8(offset + i, value.codeUnitAt(i));
    }
  }

  writeString(0, 'RIFF');
  header.setUint32(4, 36 + dataSize, Endian.little);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  header.setUint32(16, 16, Endian.little);
  header.setUint16(20, 1, Endian.little);
  header.setUint16(22, 1, Endian.little);
  header.setUint32(24, sampleRate, Endian.little);
  header.setUint32(28, sampleRate * 2, Endian.little);
  header.setUint16(32, 2, Endian.little);
  header.setUint16(34, 16, Endian.little);
  writeString(36, 'data');
  header.setUint32(40, dataSize, Endian.little);
  return Uint8List.fromList([...header.buffer.asUint8List(), ...pcm]);
}

class PcmPlaybackChunk {
  const PcmPlaybackChunk({
    required this.pcm,
    required this.sampleRate,
    this.onPlayed,
  });

  final Uint8List pcm;
  final int sampleRate;
  final void Function()? onPlayed;
}

/// 按到达顺序播放 PCM。MOSS 会以快于实时的速度把音频块推过来，不能打乱顺序。
class PcmChunkPlayer {
  PcmChunkPlayer({AudioPlayer? player}) : _player = player ?? AudioPlayer();

  final AudioPlayer _player;
  final _log = getLogger('PcmChunkPlayer');
  final List<PcmPlaybackChunk> _queue = [];
  var _busy = false;
  var _generation = 0;
  var _playedMs = 0;

  int get playedMs => _playedMs;

  Future<void> enqueue(PcmPlaybackChunk chunk) async {
    if (chunk.pcm.isEmpty) return;
    _queue.add(chunk);
    if (_busy) return;
    _busy = true;
    final generation = _generation;
    try {
      while (_queue.isNotEmpty && generation == _generation) {
        final next = _queue.removeAt(0);
        final done = Completer<void>();
        final sub = _player.onPlayerComplete.listen((_) {
          if (!done.isCompleted) done.complete();
        });
        try {
          await _player.play(BytesSource(
            wavFromPcm(next.pcm, next.sampleRate),
            mimeType: 'audio/wav',
          ));
          await done.future.timeout(const Duration(seconds: 30));
          if (generation != _generation) return;
          _playedMs +=
              (next.pcm.length / 2 / next.sampleRate * 1000).round();
          next.onPlayed?.call();
        } catch (e) {
          _log.warning('play chunk failed: $e');
        } finally {
          await sub.cancel();
        }
      }
    } finally {
      if (generation == _generation) _busy = false;
    }
  }

  /// 停掉还没播的块，返回这一轮已经播出的毫秒数。
  Future<int> stop() async {
    final played = _playedMs;
    _generation++;
    _queue.clear();
    _busy = false;
    _playedMs = 0;
    try {
      await _player.stop();
    } catch (_) {}
    return played;
  }

  void resetPlayed() {
    _playedMs = 0;
  }

  Future<void> dispose() async {
    _generation++;
    _queue.clear();
    try {
      await _player.dispose();
    } catch (_) {}
  }
}
