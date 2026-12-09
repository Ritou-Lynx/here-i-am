import 'dart:typed_data';

import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';

/// Haru hosted 的参考音频硬要求：WAV、单声道、24kHz（见 reference-audio-limits）。
/// 用户手里的 WAV 采样率/声道数不一定对，这里纯 Dart 归一：解码 PCM/float →
/// 混单声道 → 线性重采样 → 超长按尾部裁（和开源服务端取尾部的做法一致）→ 重写 WAV 头。
/// mp3/m4a 不在这里解：设置页提供「录一段」直接录合规 WAV，或让用户先转格式。
class HaruReferenceAudio {
  HaruReferenceAudio._();

  static HaruWav normalize(
    Uint8List input, {
    int sampleRate = 24000,
    double maxSeconds = 180,
  }) {
    if (input.length < 44 ||
        String.fromCharCodes(input.sublist(0, 4)) != 'RIFF' ||
        String.fromCharCodes(input.sublist(8, 12)) != 'WAVE') {
      throw const GptLiveException(
        'bad_reference',
        '参考音频要 WAV 格式：用设置里的「录一段」，或先把 mp3/m4a 转成 WAV',
      );
    }
    final data = ByteData.sublistView(input);
    var offset = 12;
    int? format;
    var channels = 0;
    var srcRate = 0;
    var bits = 0;
    Uint8List? pcm;
    while (offset + 8 <= input.length) {
      final id = String.fromCharCodes(input.sublist(offset, offset + 4));
      final size = data.getUint32(offset + 4, Endian.little);
      final body = offset + 8;
      if (id == 'fmt ' && size >= 16) {
        format = data.getUint16(body, Endian.little);
        channels = data.getUint16(body + 2, Endian.little);
        srcRate = data.getUint32(body + 4, Endian.little);
        bits = data.getUint16(body + 14, Endian.little);
        if (format == 0xFFFE && size >= 40) {
          // WAVE_FORMAT_EXTENSIBLE：真格式在 sub-format GUID 的头两字节。
          format = data.getUint16(body + 24, Endian.little);
        }
      } else if (id == 'data') {
        final end = body + size > input.length ? input.length : body + size;
        pcm = Uint8List.sublistView(input, body, end);
      }
      offset = body + size + (size.isOdd ? 1 : 0);
    }
    if (pcm == null || channels <= 0 || srcRate <= 0) {
      throw const GptLiveException('bad_reference', 'WAV 头不完整，缺 fmt 或 data 块');
    }
    if (format != 1 && format != 3) {
      throw GptLiveException(
        'bad_reference',
        '只认 PCM 或 float 的 WAV（format=$format），压缩过的 WAV 不行',
      );
    }
    final bytesPer = bits ~/ 8;
    if (bytesPer <= 0 || bits % 8 != 0) {
      throw GptLiveException('bad_reference', '不支持的位深：$bits');
    }
    final frames = pcm.length ~/ (bytesPer * channels);
    if (frames == 0) {
      throw const GptLiveException('bad_reference', '参考音频是空的');
    }
    final mono = Float64List(frames);
    final pcmData = ByteData.sublistView(pcm);
    for (var i = 0; i < frames; i++) {
      var sum = 0.0;
      for (var c = 0; c < channels; c++) {
        final at = (i * channels + c) * bytesPer;
        sum += switch (format) {
          3 => pcmData.getFloat32(at, Endian.little),
          _ => switch (bytesPer) {
              2 => pcmData.getInt16(at, Endian.little) / 32768.0,
              3 => (pcmData.getUint8(at) |
                          pcmData.getUint8(at + 1) << 8 |
                          pcmData.getInt8(at + 2) << 16) /
                  8388608.0,
              4 => pcmData.getInt32(at, Endian.little) / 2147483648.0,
              _ => throw GptLiveException('bad_reference', '不支持的位深：$bits'),
            },
        };
      }
      mono[i] = sum / channels;
    }

    // 线性重采样到目标采样率；参考音频是语音，线性插值足够。
    final outLen = (frames * sampleRate / srcRate).round();
    var samples = Float64List(outLen);
    for (var i = 0; i < outLen; i++) {
      final pos = i * srcRate / sampleRate;
      final i0 = pos.floor();
      final frac = pos - i0;
      final a = mono[i0.clamp(0, frames - 1)];
      final b = mono[(i0 + 1).clamp(0, frames - 1)];
      samples[i] = a + (b - a) * frac;
    }
    final maxSamples = (maxSeconds * sampleRate).round();
    if (samples.length > maxSamples) {
      samples = Float64List.sublistView(samples, samples.length - maxSamples);
    }

    final out = BytesBuilder();
    void str(String s) => out.add(s.codeUnits);
    void u32(int v) => out.add(
        Uint8List.fromList([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]));
    void u16(int v) => out.add(Uint8List.fromList([v & 0xff, (v >> 8) & 0xff]));
    final dataSize = samples.length * 2;
    str('RIFF');
    u32(36 + dataSize);
    str('WAVE');
    str('fmt ');
    u32(16);
    u16(1);
    u16(1);
    u32(sampleRate);
    u32(sampleRate * 2);
    u16(2);
    u16(16);
    str('data');
    u32(dataSize);
    final pcmOut = ByteData(dataSize);
    for (var i = 0; i < samples.length; i++) {
      final v = (samples[i].clamp(-1.0, 1.0) * 32767).round();
      pcmOut.setInt16(i * 2, v, Endian.little);
    }
    out.add(pcmOut.buffer.asUint8List());
    return HaruWav(
      bytes: out.toBytes(),
      seconds: samples.length / sampleRate,
    );
  }
}

class HaruWav {
  const HaruWav({required this.bytes, required this.seconds});

  final Uint8List bytes;
  final double seconds;
}