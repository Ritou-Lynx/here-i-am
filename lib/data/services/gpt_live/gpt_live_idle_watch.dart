enum GptLiveIdleAction { none, prompt, hangup }

class GptLiveIdleWatch {
  GptLiveIdleWatch({
    required this.idleMinutes,
    required DateTime lastTranscriptAt,
  }) : _lastTranscriptAt = lastTranscriptAt;

  final int idleMinutes;
  DateTime _lastTranscriptAt;
  DateTime? _promptedAt;

  static const promptGracePeriod = Duration(seconds: 20);

  void recordTranscript(DateTime at, {required bool fromUser}) {
    if (_promptedAt == null || fromUser) {
      _lastTranscriptAt = at;
      _promptedAt = null;
      return;
    }
    _promptedAt = at;
  }

  /// 记录有效语音或工具/读秒活动（即使上游尚未下发转写文本，也防止误判为无人静音挂断）。
  void recordActivity(DateTime at, {bool fromUser = false}) {
    if (_promptedAt == null || fromUser) {
      _lastTranscriptAt = at;
      if (fromUser) _promptedAt = null;
    }
  }

  GptLiveIdleAction evaluate(DateTime now) {
    if (idleMinutes <= 0) return GptLiveIdleAction.none;
    final promptedAt = _promptedAt;
    if (promptedAt != null) {
      return now.difference(promptedAt) >= promptGracePeriod
          ? GptLiveIdleAction.hangup
          : GptLiveIdleAction.none;
    }
    if (now.difference(_lastTranscriptAt) >= Duration(minutes: idleMinutes)) {
      _promptedAt = now;
      return GptLiveIdleAction.prompt;
    }
    return GptLiveIdleAction.none;
  }
}
