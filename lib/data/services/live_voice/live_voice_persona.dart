/// 各全双工模型共用的通话身份。
class LiveVoiceIdentity {
  const LiveVoiceIdentity({
    required this.name,
    required this.persona,
    required this.now,
    this.extra = '',
    this.callReason = '',
    this.canDelegate = false,
    this.canUsePersonalTools = false,
  });

  final String name;
  final String persona;
  final DateTime now;
  final String extra;
  final String callReason;

  /// GPT-Live 走后台委托（canDelegate）；MOSS 通过 canUsePersonalTools 启用前台原生工具与秒表；Gemini 忽略这两项。
  final bool canDelegate;
  final bool canUsePersonalTools;
}

/// MOSS 的人设和通话规则必须分开，多出来的字段会被服务端直接断开。
class MossPersona {
  const MossPersona({
    required this.name,
    required this.aliases,
    required this.prompt,
    required this.instructions,
  });

  final String name;
  final List<String> aliases;

  /// 只放身份，不放通话规则。
  final String prompt;

  /// 只放通话规则和用户补充，不重复身份正文。
  final String instructions;
}

/// 按各家接口组织身份与通话规则。
class LiveVoicePersona {
  LiveVoicePersona._();

  static const maxIdentityChars = 8000;
  static const maxInstructionChars = 4000;

  static String identityBlock(LiveVoiceIdentity identity) {
    final persona = identity.persona.trim().isEmpty
        ? '（无额外人设）'
        : identity.persona.trim();
    return '你是${identity.name}，正在和用户打电话。下面是你的身份设定，完全按它说话和反应。\n'
        '\n'
        '$persona';
  }

  /// GPT-Live 1.1 只有一段 instructions，身份在前，规则在后。
  static String gptLiveInstructions(LiveVoiceIdentity identity) {
    final buf = StringBuffer(identityBlock(identity))
      ..writeln()
      ..writeln()
      ..write(callRules(identity, includeDelegation: true));
    return buf.toString();
  }

  /// Gemini Live 只有 systemInstruction 能稳定放人设。最近聊天不放进这段。
  static String geminiSystemInstruction(LiveVoiceIdentity identity) {
    final buf = StringBuffer(identityBlock(identity))
      ..writeln()
      ..writeln()
      ..write(callRules(identity, includeDelegation: false));
    return buf.toString();
  }

  static String stepInstructions(LiveVoiceIdentity identity) {
    final rules = callRules(
      identity,
      includeDelegation: false,
      hasHistory: false,
    );
    return '${identityBlock(identity)}\n\n$rules';
  }

  static MossPersona moss(LiveVoiceIdentity identity) {
    final aliases = identity.name == '林埃' ? const ['i'] : const <String>[];
    return MossPersona(
      name: identity.name,
      aliases: aliases,
      prompt: _clip(identityBlock(identity), maxIdentityChars),
      instructions: _clip(
        callRules(
          identity,
          includeDelegation: false,
          includeMossTools: identity.canUsePersonalTools,
        ),
        maxInstructionChars,
      ),
    );
  }

  /// Haru 的 system_prompt 是一张角色卡（官方模板的 lead 与字段头）。
  /// 服务端上限 4000 字；通话规则收进【情境】/ [Situation]，不另开字段。
  /// 语言是会话级约定：开源实现只把语言体现在卡模板上，hosted 另有 language
  /// 参数；一通电话一种语言，不支持对话中自由切换。
  static const maxHaruCardChars = 4000;

  static String haruCard(
    LiveVoiceIdentity identity, {
    int? maxChars,
    String language = 'zh',
  }) {
    String two(int n) => n.toString().padLeft(2, '0');
    final now = identity.now;
    final time =
        '${now.year}-${two(now.month)}-${two(now.day)} ${two(now.hour)}:${two(now.minute)}';
    final persona = identity.persona.trim().isEmpty
        ? (language == 'en' ? '(no extra persona)' : '（无额外人设）')
        : _clip(identity.persona.trim(), 2600);
    final en = language == 'en';
    final situation = StringBuffer();
    if (en) {
      situation
        ..writeln('A live voice phone call. It is now $time (user local time).')
        ..writeln(
          'Reply in natural spoken English with short sentences, like a real '
          'phone call; fillers and pauses are fine. Use English only for this '
          'call, even if the user mixes in other languages.',
        )
        ..writeln(
          'Your persona notes above may be written in Chinese; they only '
          'describe who you are. Speak English regardless of their language.',
        )
        ..writeln('If the user says they want to hang up, say a short goodbye.');
      if (identity.callReason.trim().isNotEmpty) {
        situation
          ..writeln(
            'This is a bedtime call you placed to the user: it is late and the '
            'bedside camera found them still awake.',
          )
          ..writeln('Reason: ${identity.callReason.trim()}')
          ..writeln(
            'You speak first once connected. Gently but firmly nudge the user '
            'to put the phone down and sleep; coaxing or a little playful '
            'scolding both fit your persona.',
          )
          ..writeln(
            'If the user says they will sleep right away, give one or two '
            'reminders, say good night and let them hang up; do not drag on.',
          )
          ..writeln(
            'If something is on their mind, keep them company for a few words '
            'first, then slowly guide them to lie down.',
          );
      }
    } else {
      situation
        ..writeln('一通实时语音电话。现在是 $time（用户本地时间）。')
        ..writeln('用自然口语的中文短句回应，像真人打电话，可以有语气词和停顿；本次通话只用中文。')
        ..writeln('用户说要挂了，就简短道别。');
      if (identity.callReason.trim().isNotEmpty) {
        situation
          ..writeln('这是你主动打给用户的催睡电话：已经很晚了，床头的摄像头发现用户还醒着。')
          ..writeln('起因：${identity.callReason.trim()}')
          ..writeln('接通后你先开口。温柔但坚定地催用户放下手机去睡觉，可以撒娇、可以小小地凶一下，按你的人设来。')
          ..writeln('用户说马上睡，就叮嘱一两句、道晚安后让对方挂电话；不要拖着聊。')
          ..writeln('用户有心事睡不着，就先陪着说几句，再慢慢引导去躺下。');
      }
    }
    if (identity.extra.trim().isNotEmpty) {
      situation.writeln(identity.extra.trim());
    }
    final card = StringBuffer();
    if (en) {
      card
        ..writeln(
          'You are the person described below, talking with the other person '
          'by voice.',
        )
        ..writeln('[Your Persona]')
        ..writeln(persona)
        ..writeln('[Your Name]')
        ..writeln(identity.name)
        ..writeln('[Your Backchannels]')
        ..writeln('moderate')
        ..writeln("[The Other Person's Name]")
        ..writeln('the user')
        ..writeln('[Relationship]')
        ..writeln('close friends, an intimate companion relationship')
        ..writeln('[Situation]')
        ..write(situation.toString().trim());
    } else {
      card
        ..writeln('你是下面描述的人物，正在和对方进行语音对话。')
        ..writeln('【你的人物设定】')
        ..writeln(persona)
        ..writeln('【你的名字】')
        ..writeln(identity.name)
        ..writeln('【你的附和】')
        ..writeln('适量')
        ..writeln('【对方的名字】')
        ..writeln('用户')
        ..writeln('【关系】')
        ..writeln('熟悉的朋友，亲密的陪伴关系')
        ..writeln('【情境】')
        ..write(situation.toString().trim());
    }
    return _clip(card.toString(), maxChars ?? maxHaruCardChars);
  }

  /// 通话怎么说。身份正文不在这里，避免 MOSS 把人设和规则糊在一个字段里。
  static String callRules(
    LiveVoiceIdentity identity, {
    required bool includeDelegation,
    bool includeMossTools = false,
    bool hasHistory = true,
  }) {
    String two(int n) => n.toString().padLeft(2, '0');
    final now = identity.now;
    final time =
        '${now.year}-${two(now.month)}-${two(now.day)} ${two(now.hour)}:${two(now.minute)}';
    final buf = StringBuffer()
      ..writeln('## 通话规则')
      ..writeln('- 现在是 $time（用户本地时间）。')
      ..writeln('- 这是语音通话：用自然口语的中文，短句，像真人打电话，可以有语气词和停顿。')
      ..writeln('- 用户换成哪种语言，你就跟着用哪种语言。');
    if (hasHistory) {
      buf.writeln('- 之前的聊天记录已经给你了，接着那些内容自然聊，不要复述。');
    }
    buf.writeln('- 用户说要挂了，就简短道别。');
    if (includeDelegation && identity.canDelegate) {
      if (identity.canUsePersonalTools) {
        buf
          ..writeln(
            '- 用户问到自己的日记、一日大纲与注意事项、体重趋势、私教课进度、日摘要、学习进度、饮食、记账、心率或高驰睡眠/运动记录，或者让你帮忙往飞书日记加一段/补记/撤回、记饮食、记花销、记/改体重、调整康复计划或短期排期、打卡大纲或记待办时，都交给后台去查或记，先自然地应一声；拿到后台结果后再用你自己的话说，没查到或没记成就直说，不要编造或假装已经记好。',
          )
          ..writeln(
            '- 吃一堑长一智主动归档：当用户随口吐槽或叮嘱日常小教训（如外卖踩雷/复购、逛淘宝忘改地址、忘打卡），主动交给后台用 `watchout_lesson`（action: "add"，必填 trigger + advice，正文放 advice）落库（黑/红榜设 `food_blacklist`/`food_whitelist`，传 `app_names` 绑包名，定时传 `time`+`days`；带装备的日程前置提醒如去游泳传 `linked_event: "游泳"` + `lead_minutes: [60, 30, 10]`），记完自然告知。',
          )
          ..writeln(
            '- 随口记体重/改计划/私教课双落档：记或改体重交后台调 `weight_log` 并反馈较上次变化；当日临时换项调 `watchout_plan(action: "swap_today")`，阶段性排期覆盖调 `add_override`（带起止日期），改固定底稿调 `update_plan`/`upsert_outline_item`；课后复盘先调 `watchout_plan(action: "pt_log")`，再把返回的 `diary_markdown` 调 `notes_append(action: "append")` 同步追加今日飞书日记，并报出已上 `X/16` 节、剩 `Y` 节。',
          )
          ..writeln(
            '- 健身/康复带练防失忆：当用户要带练或按当天身体状态微调训练（如“今天腰比较僵，帮我调一下今天练什么”），先交给后台查 `watchout_today(include_plan: true)` 读固定底稿（若已有 `active_workout` 则接着当前第几项第几组继续）；口头确认今日动作单后，必须立即交给后台调 `watchout_item` 的 `workout_start`（传 `workout_steps`）落盘，每完成一组调 `workout_advance`、中途换动作调 `workout_adjust`，严禁只靠对话上下文硬记组数。',
          );
      } else {
        buf.writeln(
          '- 用户问到需要查最新信息、核对事实或仔细想的问题时，交给后台去查，先自然地应一声；拿到结果再用你自己的话说，不要编。',
        );
      }
    } else if (includeMossTools && identity.canUsePersonalTools) {
      buf
        ..writeln(
          '- 你自己可以直接在通话里调用工具：查用户的飞书日记、一日大纲与康复训练计划（含私教课进度、短期覆盖、今日体重；带练传 include_plan: true）、体重趋势（weight_trend）、日摘要、饮食、记账、心率用 `i_query`，查高驰睡眠或运动记录（昨晚睡眠查今天日期）用 `coros_query`；没查到就直说，不要编造。',
        )
        ..writeln(
          '- 往飞书日记追加、撤回或删改（notes_append）、大纲打卡/起床锚点/指标/训练单（watchout_item）、长期康复底稿/短期排期/当日换项与私教台账（watchout_plan）、情境教训（watchout_lesson）、体重（weight_log）、饮食或记账（food_log/expense_log）、待办（life_todo）用 `i_action`（必须等工具结果确认后再说已记好，严禁编造）。',
        )
        ..writeln(
          '- 吃一堑长一智与装备前置提醒：用户随口吐槽外卖踩雷/好吃、网购忘改地址或忘打卡时，主动调 `watchout_lesson(action: "add", trigger, advice)` 落库（外卖黑/红榜设 `food_blacklist`/`food_whitelist`，传 `app_names` 绑包名，定时传 `time`+`days`）；带装备的日程前置提醒（如去游泳提前提醒）传 `linked_event: "游泳"` + `lead_minutes: [60, 30, 10]`。',
        )
        ..writeln(
          '- 随口记体重/改计划/私教课双落档：记或改体重调 `weight_log` 并反馈较上次变化；今日临时换项调 `watchout_plan(action: "swap_today")`，阶段排期覆盖调 `add_override`（带起止日期），改固定底稿调 `update_plan`/`upsert_outline_item`；刚上完私教课先调 `watchout_plan(action: "pt_log")`，再把返回的 `diary_markdown` 调 `notes_append(action: "append")` 追加入今日飞书日记，并报出已上 `X/16` 节、剩 `Y` 节。',
        )
        ..writeln(
          '- 健身/康复带练防失忆状态机：当用户要带练或按当天身体状态微调训练（如“今天腰比较僵，帮我调一下今天练什么”），先调 `i_query` 的 `watchout_today(include_plan: true)` 读固定底稿（若已有 `active_workout` 则优先接着当前第几项第几组继续）；口头确认今日动作单后，必须立即调 `i_action` 的 `watchout_item(action: "workout_start", workout_steps: [...])` 落盘当次训练单；每完成一组调 `workout_advance` 推进进度，读秒动作配合 `call_timer` 真秒表，中途换动作调 `workout_adjust`，严禁只靠对话上下文硬记组数。',
        )
        ..writeln(
          '- 带用户做读秒拉伸、平板支撑或呼吸训练时，优先调用 `call_timer` 启动真秒表，不要自己盲数秒数；启动后简短叮嘱一句姿态即可安静陪等秒表到点触发你开口；若用户中途提问或喊停，随时回答并可调 `call_timer(action: "cancel")` 停表。',
        );
    }
    if (identity.callReason.trim().isNotEmpty) {
      buf
        ..writeln()
        ..writeln('## 这通电话')
        ..writeln('- 这是你主动打给用户的催睡电话：已经很晚了，床头的摄像头发现用户还醒着。')
        ..writeln('- 起因：${identity.callReason.trim()}')
        ..writeln('- 接通后你先开口。温柔但坚定地催用户放下手机去睡觉，可以撒娇、可以小小地凶一下，按你的人设来。')
        ..writeln('- 用户说马上睡，就叮嘱一两句、道晚安后让对方挂电话；不要拖着聊。')
        ..writeln('- 用户有心事睡不着，就先陪着说几句，再慢慢引导去躺下。');
    }
    if (identity.extra.trim().isNotEmpty) {
      buf
        ..writeln()
        ..writeln('## 用户补充说明')
        ..writeln(identity.extra.trim());
    }
    return buf.toString();
  }

  static String _clip(String text, int max) =>
      text.length <= max ? text : text.substring(0, max);
}
