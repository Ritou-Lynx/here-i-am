enum MossVoiceOption {
  serverDefault('模型默认'),
  mumu('沐沐（男声）'),
  nuannuan('暖暖（女声）'),
  custom('自定义 Voice ID');

  const MossVoiceOption(this.label);
  final String label;
}

/// 实时接口的 voice_name 使用音色库 ID，见 https://platform.moss.cn/docs/reference/moss-live/
class MossLiveVoice {
  const MossLiveVoice._(this.option, this.id);

  static const serverDefault =
      MossLiveVoice._(MossVoiceOption.serverDefault, null);
  static const mumu = MossLiveVoice._(
    MossVoiceOption.mumu,
    '6cc93520-3207-4f7a-bca9-2d560b9c306b',
  );
  static const nuannuan = MossLiveVoice._(
    MossVoiceOption.nuannuan,
    '6c3152b1-1d4f-4e49-ade3-09f447712fec',
  );

  final MossVoiceOption option;
  final String? id;
  String get label => option == MossVoiceOption.custom ? '自定义音色' : option.label;

  /// 官方接口把 ID 定义为字符串，保留大小写，是否可用由 voice_changed 确认。
  static MossLiveVoice? resolve(MossVoiceOption option, String input) {
    switch (option) {
      case MossVoiceOption.serverDefault:
        return serverDefault;
      case MossVoiceOption.mumu:
        return mumu;
      case MossVoiceOption.nuannuan:
        return nuannuan;
      case MossVoiceOption.custom:
        final value = input.trim();
        if (value.isEmpty || value.contains(RegExp(r'[\s\x00-\x1f\x7f]'))) {
          return null;
        }
        if (value == mumu.id) return mumu;
        if (value == nuannuan.id) return nuannuan;
        return MossLiveVoice._(MossVoiceOption.custom, value);
    }
  }

  static MossLiveVoice parse(String? id) =>
      resolve(MossVoiceOption.custom, id ?? '') ?? serverDefault;
}
