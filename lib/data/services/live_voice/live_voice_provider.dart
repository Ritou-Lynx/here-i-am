/// 全双工通话可选的模型。通话页和设置页都用这一份，避免各写一套模型号。
enum LiveVoiceProvider {
  gptLive(
    id: 'gpt_live',
    label: 'GPT-Live 1.1',
    modelId: 'gpt-live-1.1',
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
    label: 'MOSS Live',
    modelId: 'moss-live-1.0',
    injection:
        '身份只写进 persona.prompt，通话规则单独写进 instructions。不传音色（传了会被断开）。这个模型不会主动先开口。',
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

  static LiveVoiceProvider parse(String? raw) =>
      LiveVoiceProvider.values.firstWhere(
        (provider) => provider.id == raw,
        orElse: () => LiveVoiceProvider.gptLive,
      );
}
