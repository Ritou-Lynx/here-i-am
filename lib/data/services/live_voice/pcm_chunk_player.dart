import 'dart:async';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/services.dart';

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

/// 真正把 PCM 送进扬声器的低层输出。
///
/// 通话音频是连续流：一条通道从头开到尾，块按顺序写进去，播放进度按帧读回来。
abstract class PcmOutput {
  /// 当前平台是否提供这条通道；没有就退回逐块播放。
  Future<bool> probe();

  /// 开一条 16-bit 单声道流。重复开同采样率的流应当是幂等的。
  Future<void> open(int sampleRate);

  Future<void> write(Uint8List pcm);

  /// 自 [open] 以来真正播出去的帧数（一帧一个 16-bit 采样）。
  Future<int> playedFrames();

  /// 关掉流并清空还没播的部分。
  Future<void> close();
}

/// Android 原生 AudioTrack 流。
///
/// 逐块起 MediaPlayer 有两个硬伤：每块启动开销远大于块本身（实测 100ms 的块
/// 要 134~328ms，队列一路积压），而且通话中途起播会动音频焦点和音频模式，
/// 麦克风那头可能跟着停。原生长流两样都不会。
class MethodChannelPcmOutput implements PcmOutput {
  MethodChannelPcmOutput({MethodChannel? channel})
      : _channel = channel ?? const MethodChannel(channelName);

  static const channelName = 'com.memexlab.memex/pcm_stream';

  final MethodChannel _channel;

  @override
  Future<bool> probe() async {
    try {
      return await _channel.invokeMethod<bool>('ping') ?? false;
    } on MissingPluginException {
      return false;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> open(int sampleRate) =>
      _channel.invokeMethod<void>('start', {'sampleRate': sampleRate});

  @override
  Future<void> write(Uint8List pcm) => _channel.invokeMethod<void>('write', pcm);

  @override
  Future<int> playedFrames() async =>
      await _channel.invokeMethod<int>('playedFrames') ?? 0;

  @override
  Future<void> close() => _channel.invokeMethod<void>('stop');
}

class _PendingChunk {
  _PendingChunk({
    required this.endFrame,
    required this.chunk,
    required this.queuedAt,
  });

  /// 这块音频的最后一帧在流里的位置；播到这里才算真的播完。
  final int endFrame;
  final PcmPlaybackChunk chunk;
  final int queuedAt;
}

/// 流式播放：按帧对齐回执，块播完的那一刻才回调 [PcmPlaybackChunk.onPlayed]。
class _StreamChunkPlayer {
  _StreamChunkPlayer(this._output);

  final _log = getLogger('PcmStreamPlayer');
  final PcmOutput _output;
  final _pending = <_PendingChunk>[];

  Timer? _poll;
  Future<void>? _opening;
  var _sampleRate = 0;
  var _opened = false;
  var _disposed = false;
  var _polling = false;
  var _generation = 0;
  var _failed = false;
  var _writtenFrames = 0;
  var _playedFrames = 0;
  var _playedBase = 0;
  var _loggedChunks = 0;

  bool get failed => _failed;

  int get playedMs {
    if (_sampleRate <= 0) return 0;
    final frames = (_playedFrames - _playedBase).clamp(0, _writtenFrames);
    return (frames * 1000 / _sampleRate).round();
  }

  Future<void> enqueue(PcmPlaybackChunk chunk) async {
    if (_disposed) return;
    if (chunk.pcm.length < 4) {
      // 不足两个采样：没有可播的内容。回执照样要回，否则上游会一直等这一块。
      chunk.onPlayed?.call();
      return;
    }
    final generation = _generation;
    if (_opened && chunk.sampleRate != _sampleRate) {
      _log.warning('采样率 $_sampleRate → ${chunk.sampleRate}，重开播放流');
      await _restart();
    }
    if (_disposed || generation != _generation) return;
    await _ensureOpen(chunk.sampleRate);
    if (_disposed || generation != _generation) return;
    if (_disposed || !_opened) {
      chunk.onPlayed?.call();
      return;
    }
    final entry = _PendingChunk(
      endFrame: _writtenFrames + chunk.pcm.length ~/ 2,
      chunk: chunk,
      queuedAt: DateTime.now().millisecondsSinceEpoch,
    );
    _writtenFrames = entry.endFrame;
    _pending.add(entry);
    try {
      await _output.write(chunk.pcm);
    } catch (e) {
      // 写不进去也回执：宁可上游以为听过了，也不能让它两秒后停发。
      if (_disposed || generation != _generation) return;
      _log.warning('写播放流失败：$e');
      _pending.remove(entry);
      _failed = true;
      chunk.onPlayed?.call();
      return;
    }
    if (!_disposed && generation == _generation) _ensurePolling();
  }

  Future<void> _ensureOpen(int sampleRate) async {
    if (_opened || _failed) return;
    await (_opening ??= _open(sampleRate, _generation));
  }

  Future<void> _open(int sampleRate, int generation) async {
    try {
      await _output.open(sampleRate);
      if (_disposed || generation != _generation) return;
      _sampleRate = sampleRate;
      _opened = true;
      _writtenFrames = 0;
      _playedFrames = 0;
      _playedBase = 0;
    } catch (e) {
      if (_disposed || generation != _generation) return;
      _log.warning('打开播放流失败：$e');
      _failed = true;
    } finally {
      if (generation == _generation) _opening = null;
    }
  }

  void _ensurePolling() {
    _poll ??= Timer.periodic(
      const Duration(milliseconds: 20),
      (_) => _pollOnce(),
    );
  }

  Future<void> _pollOnce() async {
    if (_polling || _disposed || !_opened) return;
    _polling = true;
    final generation = _generation;
    try {
      final played = await _output.playedFrames();
      if (_disposed || generation != _generation) return;
      if (played > _playedFrames) _playedFrames = played;
      while (_pending.isNotEmpty && _pending.first.endFrame <= _playedFrames) {
        final done = _pending.removeAt(0);
        if (_loggedChunks++ < 12) {
          final pcm = done.chunk.pcm;
          _log.info('音频块 ${pcm.length}B @${done.chunk.sampleRate}Hz '
              '应有 ${(pcm.length / 2 / done.chunk.sampleRate * 1000).round()}ms'
              '，入队到播完 ${DateTime.now().millisecondsSinceEpoch - done.queuedAt}ms'
              '，队列剩 ${_pending.length}');
        }
        done.chunk.onPlayed?.call();
      }
      if (_pending.isEmpty) {
        _poll?.cancel();
        _poll = null;
      }
    } catch (e) {
      _log.warning('读播放进度失败：$e');
    } finally {
      _polling = false;
    }
  }

  Future<void> _restart() async {
    _dropPending();
    _resetCounters();
    _opened = false;
    try {
      await _output.close();
    } catch (_) {}
  }

  /// 丢掉还没播的块。打断时不能回「播完了」，所以这里一个回执都不发。
  void _dropPending() => _pending.clear();

  void _resetCounters() {
    _writtenFrames = 0;
    _playedFrames = 0;
    _playedBase = 0;
  }

  /// 停掉还没播的块，返回这一轮已经播出的毫秒数。
  Future<int> stop() async {
    final played = playedMs;
    _generation++;
    _opening = null;
    _poll?.cancel();
    _poll = null;
    _dropPending();
    _resetCounters();
    _opened = false;
    try {
      await _output.close();
    } catch (_) {}
    return played;
  }

  void resetPlayed() {
    _playedBase = _playedFrames;
  }

  Future<void> dispose() async {
    _disposed = true;
    _poll?.cancel();
    _poll = null;
    _pending.clear();
    try {
      await _output.close();
    } catch (_) {}
  }
}

/// 旧的逐块播放：每块包成 WAV 单独起一次 MediaPlayer。
///
/// 只在没有原生流通道的平台上用（桌面、单元测试）。通话里它有两个已知问题：
/// 每块启动开销远大于块本身，以及起播会动音频焦点。
class _WavChunkPlayer {
  _WavChunkPlayer(this._player);

  final AudioPlayer _player;
  final _log = getLogger('PcmWavChunkPlayer');
  final List<PcmPlaybackChunk> _queue = [];
  var _busy = false;
  var _generation = 0;
  var _playedMs = 0;
  var _loggedChunks = 0;
  var _lastFinishedAt = 0;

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
        final startedAt = DateTime.now().millisecondsSinceEpoch;
        try {
          await _player.play(BytesSource(
            wavFromPcm(next.pcm, next.sampleRate),
            mimeType: 'audio/wav',
          ));
          await done.future.timeout(const Duration(seconds: 30));
          if (generation != _generation) return;
          _playedMs +=
              (next.pcm.length / 2 / next.sampleRate * 1000).round();
          final finishedAt = DateTime.now().millisecondsSinceEpoch;
          if (_loggedChunks++ < 12) {
            // 卡顿就出在块与块之间：应有时长、实际时长、上一块结束到本次开始的空档。
            _log.info('音频块 ${next.pcm.length}B @${next.sampleRate}Hz '
                '应有 ${(next.pcm.length / 2 / next.sampleRate * 1000).round()}ms'
                '，实际 ${finishedAt - startedAt}ms'
                '，块间空档 ${_lastFinishedAt == 0 ? 0 : startedAt - _lastFinishedAt}ms'
                '，队列剩 ${_queue.length}');
          }
          _lastFinishedAt = finishedAt;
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

/// 按到达顺序播放 PCM。MOSS 会以快于实时的速度把音频块推过来，不能打乱顺序。
///
/// 有原生流通道时走 [_StreamChunkPlayer]；没有就退回 [_WavChunkPlayer]。
/// 旧的 AudioPlayer 只在真的要退回时才创建，免得白占一份音频资源。
class PcmChunkPlayer {
  PcmChunkPlayer({AudioPlayer? player, PcmOutput? output})
      : _legacyPlayer = player,
        _output = output ?? MethodChannelPcmOutput();

  final _log = getLogger('PcmChunkPlayer');
  final AudioPlayer? _legacyPlayer;
  final PcmOutput _output;

  _StreamChunkPlayer? _stream;
  _WavChunkPlayer? _legacy;
  Future<void>? _probe;
  var _generation = 0;
  var _disposed = false;
  var _useLegacy = false;

  int get playedMs => _useLegacy ? (_legacy?.playedMs ?? 0) : (_stream?.playedMs ?? 0);

  Future<void> _probeOutput() async {
    final available = await _output.probe();
    if (_disposed) return;
    if (available) {
      _stream = _StreamChunkPlayer(_output);
    } else {
      _useLegacy = true;
      _log.info('没有原生播放通道，退回逐块播放');
    }
  }

  Future<void> enqueue(PcmPlaybackChunk chunk) async {
    if (_disposed) return;
    if (!_useLegacy) {
      // 同一批音频共用首次探测，避免后到的块误起 MediaPlayer 抢音频焦点。
      if (_stream == null) {
        final generation = _generation;
        await (_probe ??= _probeOutput());
        if (_disposed || generation != _generation) return;
      }
      final stream = _stream;
      if (stream != null) {
        await stream.enqueue(chunk);
        if (stream.failed) {
          _useLegacy = true;
          _log.warning('原生播放通道不可用，后续块退回逐块播放');
        }
        return;
      }
    }
    await _ensureLegacy().enqueue(chunk);
  }

  _WavChunkPlayer _ensureLegacy() =>
      _legacy ??= _WavChunkPlayer(_legacyPlayer ?? AudioPlayer());

  /// 停掉还没播的块，返回这一轮已经播出的毫秒数。
  Future<int> stop() async {
    _generation++;
    final stream = _stream;
    if (!_useLegacy && stream != null) return stream.stop();
    final legacy = _legacy;
    if (legacy != null) return legacy.stop();
    return 0;
  }

  void resetPlayed() {
    _stream?.resetPlayed();
    _legacy?.resetPlayed();
  }

  Future<void> dispose() async {
    _disposed = true;
    _generation++;
    await _stream?.dispose();
    await _legacy?.dispose();
    _stream = null;
    _legacy = null;
  }
}
