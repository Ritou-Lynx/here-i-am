/// 全双工通话可选的模型。通话页和设置页都用这一份，避免各写一套模型号。
enum LiveVoiceProvider {
  gptLive(
    id: 'gpt_live',
    label: 'GPT-Live 1.2',
    modelId: 'gpt-live-1.2',
    injection:
        '身份和通话规则写进同一段 instructions，最近聊天放在 input。gpt-live-1 将于 2027-06-01 停用。',
  ),
  geminiLive(
    id: 'gemini_live',
    label: 'Gemini Live 4',
    modelId: 'gemini-4-live',
    injection:
        '身份和通话规则写进 systemInstruction。最近聊天作为独立对话轮次，不写进人设。未指定音色，用模型默认声音。',
  ),
  mossLive(
    id: 'moss_live',
    label: 'MOSS Live 1.1',
    modelId: 'moss-live-1.1',
    injection:
        '身份写进 persona.prompt，通话规则写进 instructions。接通后请先开口。',
  ),
  stepAudio(
    id: 'step_audio',
    label: '阶跃 3.0',
    modelId: 'stepaudio-3-realtime-preview',
    injection: '使用中国区按量付费接口，按会话时长计费。通话发送人设和附加说明，不传此前聊天记录。',
  ),
  stepAudio25(
    id: 'step_audio_25',
    label: '阶跃 2.5',
    modelId: 'stepaudio-2.5-realtime',
    injection: '通话发送人设和附加说明，不传此前聊天记录。',
  ),
  // 保留已保存的订阅路由，设置页只列一个 2.5 模型。
  stepAudio25Plan(
    id: 'step_audio_25_plan',
    label: '阶跃 2.5 · 仅订阅',
    modelId: 'stepaudio-2.5-realtime',
    injection: '只使用 Step Plan 订阅额度。通话发送人设和附加说明，不传此前聊天记录。',
  ),
  haruLive(
    id: 'haru_live',
    label: 'Haru 122B',
    modelId: 'haru-122b-a10b-preview',
    injection:
        '身份和通话规则渲染成中文角色卡写进 system_prompt（≤4000 字）。音色由上传的参考音频决定，不接受音色名。走 WebRTC，只回模型文本、没有用户转写。',
  );

  const LiveVoiceProvider({
    required this.id,
    required this.label,
    required this.modelId,
    required this.injection,
  });

  final String id;
  final String label;
  final String modelId;

  /// 给设置页看的人设注入说明，也是实现时要守住的字段边界。
  final String injection;

  bool get isStep25 => this == stepAudio25 || this == stepAudio25Plan;
  bool get isStepAudio => this == stepAudio || isStep25;

  LiveVoiceProvider get modelSelection => isStep25 ? stepAudio25 : this;

  LiveVoiceProvider withStepPlan(bool enabled) {
    if (!isStep25) return this;
    return enabled ? stepAudio25Plan : stepAudio25;
  }

  static LiveVoiceProvider parse(String? raw) =>
      LiveVoiceProvider.values.firstWhere(
        (provider) => provider.id == raw,
        orElse: () => LiveVoiceProvider.gptLive,
      );
}
