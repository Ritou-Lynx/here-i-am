# 林埃的项目状态

本文件只写现状，供林埃（i）与各会话读取。2026-10-23 之前的逐日记录已移入 [历史归档](archive/I_PROJECT_STATE_HISTORY_20261023.md)，过程细节见 [DEVLOG](../../DEVLOG.md)，总指挥规则和计划见 [总指挥交接](handoffs/COMMANDER_HANDOFF_20261022.md)。

## 当前状态（2026-12-25）

- L1 语言知识库 + K1 Koma 同步中枢源码候选完成（未部署）：`lang_log`/`lang_review`/`lang_review_log` 三工具 + `i_context` 复习热注入，`lang.json` 开关，**对全部已接入前端开放**（claude/chatgpt/gemini/antigravity/sesame/app）；K1 新增 `koma` OAuth 前端与 `koma_sync_*` 四工具，把 Koma 设备快照存储 hosted 在 MCP、写入即内联合并进语言库（MCP 渠道实时串联，免桥接计划任务）。最新候选 `server.mjs` `92fb4ff2`、`oauth.mjs` `3afb55b9`（叠加 W2.6）。部署、App Dart 白名单接线、Koma 侧 `McpSyncClient` 待授权，见 [RELAY_20261225_l1-lang-koma](handoffs/RELAY_20261225_l1-lang-koma.md) 与 [同步传输调研](RESEARCH_20261225_koma-sync-transport.md)。

- GPT-Live 新语音会话使用 gpt-live-1.2，保留原有模型选择偏好。账号权限与实际通话待验证。

- Relay 可用 [只读冒烟脚本](../../tools/relay_scripts/smoke/hello.ps1) 核对 Windows PowerShell 5.1 环境和中文 JSON 输出。

### 生产
- 备用机生产采用恢复版独立守护架构：主守护任务 `HereIAm-RestoredServices`（20 秒健康巡检、60 秒退避恢复）管理 Core（包装入口加载 `i_core`，`expense_entries` 已原地升级至 6 前端并保留运行水位）与 i MCP（已上线 Watch-out M2.5 `1a950837`；含 M2.6 每日体重账本 `weight_log`/`weight_trend`、三层动态计划/到期自动失效短期排期/私教台账 `watchout_plan` 及日程联动行前清点 `linked_event`+`lead_minutes` 的 W2.6 候选为 `server.mjs` `d1a2c612`、`oauth.mjs` `ac7106c4`；12-27 起已上线叠加 L1 语言知识库（全前端）+ K1 Koma 同步中枢的候选 `l1-41f1fab4-20261226-01`（`server.mjs` `92fb4ff2`、`oauth.mjs` `3afb55b9`、`diagnostics.mjs` `24ac2e4e`）；12-29 已热换 Watch-out critical 候选 `watchout-9b569bfa-20261229-01`（`server.mjs` `bcb26771c7af00b9b211a2af5bd1b16740ecf4673c4ee225f58705bc19a1df4b`，其余五文件同 L1；`settings.json` 39 项 pin 校验通过，`HereIAm-RestoredServices` healthy，MCP pid 13236）；对齐真实作息的底稿与种子脚本已投递 Taildrop；内置主监听、手机监听与心率监听）；`FeishuNotes-Mirror`、`FeishuTutor-Daily`、`HereIAm-LifeDigest`（`5caea261` 应用副本，含日/周/月/长期档案及跨天补记归属）作为独立计划任务运行。旧候选（`m23-fe05b900-20261128-03`）与旧摘要副本均保留作回滚锚点。
- 手机端随身看护（Watch-out M2.6）与菜单整合已就绪：聊天右上角提供 `随身林埃` 直达与 `声音与朗读` 二级快捷面板（`兴趣` 迁入 `生活空间`），`生活空间 → 健康` 顶部提供每日体重与 30 日趋势卡片，看板展示进行中训练单、私教进度与阶段排期、行前装备清点及情境教训面板；MOSS Live 1.1 `call_timer` 真秒表与 `active_workout` 锚点防长通话失忆，Android 日志落盘至应用专属外部目录支持 Release 包 ADB 直读。
- i MCP 现有工具：上下文与记忆（`i_context` 含 `today_watchout` 热注入、`i_chat_turn` 含 `due_watchout` 到点提醒、`i_recall`、`i_remember`）、一日大纲/动态计划/私教台账与情境教训（`watchout_today`、`watchout_item`、`watchout_plan`、`watchout_lesson`）、每日体重（`weight_log` 含 `update_latest/void_latest`、`weight_trend`）、饮食（`food_log` 含 `update_latest/void_latest`、`food_day`）、记账（`expense_log` 含 `update_latest/void_latest`、`expense_day`）、心率（`heart_rate`）、学习（`study_*`）、生活摘要/待办/长期档案（`life_digest`、`life_todo` 含增删改重开撤回、`life_profile`）、飞书笔记与日记追加删改（`notes_recent`、`notes_search`、`notes_read`、`notes_append`）。Sesame 已开放全套读写工具，手机端 `here_i_am_app` 开放只读查询 `i_query` 与受控领域写入 `i_action`。
- 前端：claude_web、chatgpt_web、gemini_web、antigravity、sesame 都已与 Core 配对。Claude、ChatGPT、Antigravity、Sesame 真人验收通过；Gemini 能添加，但对话里工具调用不生效，用户 10-24 决定不再跟进。
- 本机定时任务：`FeishuTutor-Daily`（06:30 学习账本）、`FeishuNotes-Mirror`（每 30 分钟加 19:20 笔记副本）、日摘要（04:30 定稿、07:30 晨间、19:30 白天版）。心率监听在本机 47866，经 tailscale serve 8447 访问。
- 维护工具副本与换候选流程以最近一次部署合同为准（`docs/development/handoffs/RELAY_20261108_n2-notes-mcp.md`、`RELAY_20261108_e3-expense-deploy.md`）；以后换 MCP 候选以 app-mcp-20261110 任务为起点。维护脚本一律用 Windows PowerShell 5.1（pwsh 7 会误报 `login_core_port_invalid`）。
- relay watcher：已按 A4 迁移为 `conhost --headless` 启动，codex 路径每轮自动查找。本机脚本经 relay 脚本轮执行（read 直接跑，write 等用户确认）。

### GPT-Live 通话页（2026-11-08，修复入库并已安装）
- 服务端结束或接通后连接失败会自动退出；手动挂断先等待收尾，连接前错误保留提示。重复操作只退出一次，被其他页面覆盖时只移除通话页。
- 与远端 88b60b71（含 #109/#110）整合后，6 项 widget 与 16 项协议测试共 22 项再次通过，相关静态分析无问题；通话页源码与已安装候选一致。原故障已在修复前复现。
- 已安装产物基于 426d95cb 加本修复（不含随后合入的 #110 设置清理），hereIAmV3 debug 构建、覆盖安装与冷启动通过，原聊天数据库文件保留；APK SHA-256：`2fa96e4e3c9fa2fc5dfe774f13132a59bf0e3d2ca8b46acadc46ef64f3748cc0`。真实通话返回页面待用户确认。
- 修复源码与回归测试纳入 v3-lab，保留其他来源提交；正式本机工作区待同步。

### 运维注意
- STATE 中留有旧 shortcut-mail 日志库的 -wal/-shm，stop 最后一步会报 `database_sidecars_present`；只要 `stop.receipts` 已通过，会话就已干净关闭。
- 任何时候都不要绕过闸门去改 STATE 内的文件。
- 注销前先手动停服（L 注销强杀问题暂停，未修）。电脑重启后现役会话以 0xC000013A 退出、服务停摆，需手动 `Start-ScheduledTask` 拉起现役任务。
- 换候选后，旧会话里的 i 连接器会报 Bad Gateway，需开新会话确认。

### 最近完成
- 01-01 K1 内联双向同步上线并入库（`codex/lang-koma-mcp-20261225`）：把 lang→Koma 发布折进 live MCP 服务端，聊天记词即时进 Koma，退役外部 5 分钟桥接计划任务 `HereIAm-LangKomaPublish`（已删除）及其发布器脚本。`createLangTools` 加 `onChange`+`saveLog`（lang_log add/update/void 落库即通知，复习不触发）；`createKomaSyncTools` 加 `openStore/buildSnapshot/snapshotFingerprint` 注入 + `loadHubDevice` + `publishLangSnapshot`（指纹去重、原子写、publish.log 标 inline:true，直写设备快照避免 onSnapshot 递归）；server 接线 komaPublish 晚绑定 + onSnapshot 发布 + 启动发布。候选构建器以 `KOMA_INLINE_PATCHES`（mainline+legacy）编码该特性，字节级正反向完整性校验全绿，server 候选钉哈希更新为 `43edd9c2`。新增 koma_sync 内联发布运行时测试（add/去重/void 墓碑）；lang/koma/domain/候选/各前端测试通过。生产候选 `k1-inline-9b569bfa-20270101-01` 经守护自愈部署、live 往返验证通过（MCP pid 7748 healthy）。未合入 v3-lab（待授权）。
- 12-25 K1 Koma 同步中枢（MCP 侧）+ 语言工具全前端开放（源码候选，未部署）：语言工具扩到全部六前端；新增 `koma` OAuth 前端（回环回调口令配对）与 `koma_sync_status/list/read/write`，把 Koma 设备快照存储 hosted 在 MCP（sha 乐观并发、≤1MB、schema 1），写入即内联合并进 lang ledger，MCP 渠道实时串联免桥接计划任务；koma 前端体限单独 2MB。Koma `GitHubSyncService` 已有 `client_factory` 注入，换 MCP 传输可全复用同步逻辑（见同步传输调研）。候选 server `92fb4ff2`/oauth `3afb55b9`/diagnostics `24ac2e4e`，koma 7/7、lang+候选 27/27、全套 347 项 0 失败。Koma 侧 `McpSyncClient`+设置渠道切换为下一步。未 commit/push、未触碰生产。
- 12-25 L1 语言知识库 + Koma 桥接（源码候选，未部署）：聊天随口记生词/短语/语法点（`lang_log`），开场 `i_context` 自动注入待复习词句让 AI 自然带入（`lang_review` + coaching），`lang_review_log` 按 used/recognized/forgot 更新 Leitner 排期（1/2/4/7/15/30/60/120 天）；复习不改 `updated_at` 防覆盖 Koma 闪卡进度。Koma 调研确认其同步合并任意 `devices/*.json` 快照，`tools/lang_bridge/` 伪装虚拟 Koma 设备实现收藏↔语言库双向打通（零 Koma 代码改动，私有仓库校验、指纹去重）。lang 13/13、bridge 4/4。未 commit/push、未触碰生产。
- 12-19 修复到点提醒/来电不开 App 不送达（`codex/reminder-delivery-20261219`，基线 `origin/v3-lab` 910e2ea0，独立 worktree）：根因是提醒只靠三星会冻结的 Dart alarm isolate 与后台被杀的 while-in-use 前台服务，manifest 声明的原生定时通知接收器从未被 `zonedSchedule` 接上，闹钟回调全用 release 被抑制的 debugPrint 且来电无论成败都标 done。修复：`NotificationService.scheduleReminderNotification` 用原生 `zonedSchedule` 在 dueAt+45s 宽限期排 OS 通知（来电 fullScreenIntent），创建提醒即接上，标 done 时集中取消兜底防重复、失败保留 pending 到点必达；`setupLogger` 仅在 `isReady` 后置位可重试，闹钟回调改文件日志；来电仅真正送达才标 done。39 项测试全过、改动文件 analyze 退出码 0。健康提醒等周期 tick 的前台服务常驻类型解耦/自启（第2点）涉活跃语音路径与历史崩溃，需真机后台长时观测单独评估，本轮未改。未合入 v3-lab、未装机（待授权）；主目录旧基线 WIP 未触碰。
- 12-16 修复纯文字聊天无回复（`codex/no-reply-fix-20261216`，基线 `origin/v3-lab` 83d55c41，独立 worktree）：真机日志证实模型猜字段名调 `watchout_lesson(add)` 反复 invalid_request 烧满 20 回合 loopDetection，且 thought 通道 `<visible_reply>` 回复被只读 textOutput 的恢复逻辑静默丢弃。修复：权威工具 schema 与四处提示词明确 add 必填 trigger+advice（防死循环，覆盖全语音引擎与文字聊天）；`PersonaReplySanitizer.extractVisibleReplyBlock` + `CompanionAgent` 改读 thought 标记块兜底恢复。76 项测试全过、6 文件 analyze 退出码 0；已按用户授权 hereIAmV3 release 覆盖安装到手机（RFCWC01PBKK），真机端到端回复待实测。主目录旧基线 WIP 原样保留。
- 12-12 CI 自检（修复在 `codex/ci-green-20261212`，待合入 `v3-lab`）：`v3-lab` 的 CI run `48834846005` 两个 job 红，均非本轮语音改动引入——白板 job 是「已保存」等待真实时间预算只有 500ms 的时序 flaky（已放宽到 2s），Windows job 是 runner 缺 unzip 导致 Flutter SDK 未装上（已在 job 前补 unzip 步骤）。复验 run `48844014007` 两个 job 均转绿（白板 1348 例全过；Windows 构建、4 个集成测试、31 项文件锁测试全过），整轮 10 个 job 全部 success，L1/L2 全绿。已按用户授权合入 `v3-lab`（远端快进到 `6ee22e9a`），新 CI run `48919257885` 收尾 success、10 个 job 全绿，修复在集成分支上确认生效。
- 12-12：设置页窄屏溢出修复——模型下拉、provider 名、音色区、位置上下文的长文案在 360dp 宽度下会 RenderFlex overflow，改成单行省略并补 widget 回归测试（`test/ui/settings/widgets/voice_playback_settings_page_test.dart`）。
- 11-22：合并 #124（时间金字塔 M2：周/月摘要生成器 + MCP `life_digest` 周期查询 + 快照周主线，待部署备用机）与 #125（GPT-Live Client Delegation 手机端接 `i_query` 与 COROS 只读工具，顺手修复 `i_mcp_query_tool.dart` 参数模式 bug）。
- 11-21：合并 #119（A1：App 内聊天接 i MCP 只读工具，补齐刷新失败保留策略单测，`v3-lab` 与现役生产 `app-mcp-20261110` 对齐）与 #123（移除 5 个未用直接依赖，将关键修复检查迁为 `test/guards/critical_fixes_test.dart` 并删除旧脚本）。
- 11-14：合并 #120（移除 DiceBear 卡通头像改本地首字占位）、#121（GPT-Live 后台委托联网搜索）、#122（云端助手读写飞书通用方案文档）、#105（CAM1 摄像头按需查看源码，尚未接入 MCP 候选，不影响生产）。
- 11-10：电脑端 Dev Room bridge 自启移除并停用（#115）；全项目排查（#118）：删除不可达的 Dart 文件和上游遗留的 GitHub 配置，设计稿素材移出 App 打包，CI 补上 i_core、Python 和 Windows 专用测试。
- 11-09：GPT-Live 通话页美化（#111）、通话入口合并与静音自动挂断（#113）、晨间摘要不再把旧待办当成今日安排（#116，#117 部署）。
- 11-08：设置里的旧 memex 功能清理 A（#110：模型用量、异步任务页、自定义 Agent、Skills）与清理 B（#114：Dev Room 与项目记忆）；记账 E3 上线（#106）；飞书笔记工具 N2 上线（#109）；日摘要 M1（#101）；GPT-Live 记录结束原因（#107）、删除 5 个旧人设字段（#108）。
- 11-07：催睡来电（#99）真机测试跑通；本机连续性网关 i bootstrap 退役（M6，#102）；饮食刷新报错修复（#90）。
- 11-05：臂带实时心率进 i MCP（HR1，#91），11-07 验收。
- 更早（10-22 至 11-03）：A1–A4 维护工具与 watcher、C1 来源标签、D1–D4 前端身份、D2 Sesame、F1 飞书学习导师、S1 床头哨兵、N1/N2 食物记录、三科每日学习流程，均已合并，过程见 DEVLOG。

### 进行中
- L1+K1 MCP 侧已部署（01-01，k1 内联候选，详见最近完成）；原待授权项中备用机语言目录与候选热换已完成，App Dart 白名单装机仍待授权：备用机建语言目录 + `lang.json`、热换候选 `92fb4ff2`/`3afb55b9`/`24ac2e4e`（会一并带入待热换的 W2.6）；MCP 渠道下 Koma 同步实时内联，无需 `HereIAm-LangBridge` 计划任务（GitHub 渠道仍可用桥接件）。App 语音链路需 Dart `i_query`/`i_action` 白名单加 lang 三工具后装机。**Koma 侧已完成并推送 GitHub `fd204eb`**：`McpSyncClient`（6 方法接口）+ 回环 OAuth 配对 + 设置页「同步渠道：林埃 MCP / GitHub」切换，经 `client_factory` 注入复用同步逻辑；备用机部署后即可切渠道配对联调。
- 手机 App 仍是 2026-11-08 那次安装（基于 426d95cb 加通话页修复，不含其后合入的 #110 及更晚改动）。当前 `v3-lab` 比那次安装多 66 个提交，包括设置瘦身、去 DiceBear、账本来源标签、`i_query`、GPT-Live 委托和 M2 摘要；这些都还没装进手机。
- 2026-12-07 本地未提交：全双工可在 GPT-Live 1.1、Gemini Live 4、MOSS Live 之间切换，人设按三家字段分开注入；设置页已修窄屏下拉溢出、加「测试连接」自检和 Gemini 音色选择。用户已装上这一版（12-08 用专用脚本覆盖安装，versionCode 113 / 1.0.30），但 Gemini / MOSS 两次尝试都没接通。12-08 自检拿到 `HTTP 402`，说明握手已到服务端、被计费/配额层拒绝（密钥有效，但账户余额、套餐或配额不覆盖这次连接），需到对应控制台核对余额与已开通的模型；自检已按状态码分类并附服务端响应体。12-11 换 key、给 MOSS 充值后 402 消失，自检两家都通过。
- 2026-12-12 MOSS 音色实测（未提交、已装包）：用户问能不能给 MOSS 设男声。自检加 5 次字段试探——`voice_id` / `voice` / `speaker` @ `moss-live-1.0`，以及 `moss-live-1.1` 的基线与 `voice_id`。结果 1.0 三个字段名与 1.1 的 `voice_id` 全被 `invalid_public_request` 拒掉，**MOSS-Live 音色确认由模型固定、换不了男声**；想换男声走 Gemini 预置音色（设置里已有选择器）。附带发现 `moss-live-1.1` 对本账户可用（基线通过），App 仍在用 1.0，待定是否切换。analyze 退出码 0，85 项单测通过，APK SHA-256 `7C9E38C2C69A468D3158E1D55ADDC007D8C98AEE29BBF927539A10F381967D34`。
- 2026-12-12 媒体层第二轮（已提交、真机复测通过）：12-11 那版真机日志显示 Gemini 音频已收到（10 块 76.8KB）但播放器卡死、仍然没声音；MOSS 逐块起播积压成卡顿。回放改成原生 AudioTrack 长流（`com.memexlab.memex/pcm_stream`，按真正播出的帧数对齐回执，旧逐块路径作兜底）；开麦改成不被别的音源打断（`record` 默认 `audioInterruption: pause`，旧回放抢焦点就会把录音暂停，这是「只有一轮」的第二个原因）并切到 `MODE_IN_COMMUNICATION` + `VOICE_COMMUNICATION`；Gemini 认出 `sessionResumptionUpdate` / `voiceActivity` / 空帧；补上行事件与麦克风现场日志。analyze 退出码 0，84 项单测通过；已覆盖安装（APK SHA-256 `8008535259FE0B10D4A11EDD1C5F09EA1DA6E85D7B94BFBB3DB7F7EEE5BE6534`），真机复测三通电话全部正常（解析失败 0、麦克风断流 0，Gemini 双向转写逐轮推进，MOSS 连续多轮且每轮回执正常），用户确认可用。
- 2026-12-11 媒体层修复（未提交）：两家接通后，Gemini 因二进制大帧被 4096 字节上限丢弃而全程没声音（已去掉上限并加回归单测）；MOSS 按上游要求重做播放回执（上下文按序配对、播完才回 `playback.completed`、缺 id 不回执），上游收不到回执两秒即停发，是「只一轮」最可能的原因；通话中现场与播放器块间空档写进应用日志。已覆盖安装（APK SHA-256 `A357CF6C2D9EB1BE43242A5E1A051A27D32C403A591592BCE500FEEA17E17284`），真机复测待做。
- 2026-12-11 真实拨号修复（未提交）：自检通过但真实拨号失败——应用日志证实 Gemini 整 15 秒接通超时、MOSS 0.4 秒被 `invalid_public_request` 拒；手机已存 Gemini 音色 `achird`，自检以前不带音色。MOSS 协议层改用自检验证过的形状（`attach_session` 带 `memory_scope: session`、`session.update` 用 `session` 字段）；Gemini 通话路径开始认二进制帧与字符串 `error`、接通阶段记录原始回执并写进超时文案、握手加 10 秒超时；自检改为对齐真实路径（带已存音色、验 `media.mode` + `mic_state`）。构建成功（APK SHA-256 `5B4D6BDFD091C0CABC504C075AAC8DFBE0D21C9F5231999B500AB5D1ADB844EC`），手机重连后已覆盖安装（versionCode 113 / 1.0.30）；真机接通待复测。
- 手机 App：从最新源码重装一次后，先验收不依赖实时语音接口的改动（App 内 `i_query`（#119/#125 修复）、去 DiceBear 头像（#120）、设置瘦身（#110/#114）、账本投影（#106）、Sesame / Antigravity 来源标签）；实时通话等额度和对端可用后再验收。
- 2026-12-10 Haru-122B（higurashi hosted beta）作为第四个全双工 provider 接入并提交：Realtime multipart 建呼叫 + REST 挂断、参考音频 WAV 归一、官方模板角色卡；真机通话成功、效果获用户认可。定案：hosted events 通道不送消息（纯语音无字幕）；中途停答与自动挂断为服务端停发（客户端上行与 ICE 健康），客户端加下行 30 秒 0 包报因收尾、静音看门狗无事件不判、6 秒 ready 兜底；同 label 多开 datachannel 会回归已禁止。语言会话级钉死、当前试用英语（`callLanguage`）。诊断日志仍全量，降级待确认；beta 额度开通日起一个月过期。
- 2026-12-11 Haru 收尾与转向：设置加"通话语言"显式下拉（zh/en，下一通生效）；取证证实 en 卡已发送但模型仍中文（hosted 不落实 language）；双声音定案为服务端两遍开场重叠（ready 时客户端不发任何东西）。用户决定放弃 hosted beta（回合混乱、中途停发、语言不生效），接入代码保留待官方修复。下一步试 Haru-4B 本地路线（Apache 2.0、约 12GB 显存 bf16 / GGUF 可上笔记本；开源 server events 通道正常），demo 先试、接 App 需开源协议兼容分支，未开。
- 记忆系统重构时间金字塔：M2（#124）源码已合入待部署备用机；M3（长期档案 + App 内查看页）与 M4 待开。
- 催睡来电：待整夜试跑后调阈值。
- 心率：夜间记录导出后对照 COROS 定判睡阈值（H1）。
- 摄像头按需查看 CAM2：CAM1 源码（#105）已合入但未接入 MCP server/候选，待硬件到货编译实测并做 CAM2 接入。

### 进行中（新增）
- 2026-12-29 Watch-out 关键事项原生追盯已上生产并装机（`v3-lab` 已含 `7c520c25`，生产发布分支 `codex/watchout-critical-prod-20261229` 已合入并删除）：备用机已热换 `watchout-9b569bfa-20261229-01`（`server.mjs` `bcb26771…`，39 项 pin 通过，status healthy）；生产 outline 已改 `lunch_check`（tier A、周六日 12:30、`food_lunch`、`critical:true`）、新增 `dinner_check`（周六日 17:00、`food_dinner`、critical）、新增每日 `bedtime_stretch`（23:10、critical）并从 `bedtime_winddown.sub_items` 移除拉伸；发现 MCP 把 `kind:"window"` 节点当规则丢弃，两个饭点节点 kind 已改 `checklist`；工作日仅 `bedtime_stretch`。手机覆盖安装 12-28 debug APK（410155062 字节），启动同步后落盘 36 条 watchout 原生通知计划（8 天睡前拉伸 + 2 个周末午/晚饭各 3 条阶段，12 条 call 全屏样式），`dumpsys alarm` 确认 RTC_WAKEUP 精确闹钟（今晚 23:10/23:20/23:30），权限、电池白名单与自动旋转状态正常。自然到点、杀后台/锁屏/重启/隔天及语音“已完成/推迟”写回仍待 L3/L4 实测。`snooze` 重排文案沿用首条正文等已知限制见 `RELAY_20261228_watchout_critical_native_call.md`。
- 2026-12-16 WIP 收尾（用户确认无其他进行中规划）：主目录未提交增量已收编进 `codex/integrate-voice-20261216`——新增阶跃 StepAudio 实时语音 provider（`step_audio_protocol.dart` + 测试，3.0/2.5/2.5 订阅三档）、同步加密/上传 `Isolate.run` 性能优化、设置页阶跃 key/音色与 MOSS voice_id UI、播放器与通话协议配套改动。`gpt_live_call.dart` 三方合并干净（StepAudio + 耳机 `audio_route` 修复 + `ensurePersisted` 并存）；安装脚本改 release 构建并保留 `am start`。验证：WIP 路径 analyze 无新增问题（4 项既有基线问题在未改动文件）、Dart 216 项全过。已按用户授权 hereIAmV3 release 覆盖安装到手机并 `am start` 冷启动正常（313MB，APK SHA-256 `2da0105509fac29c7891f7710463dad3a8a6477ef98f16ca30efa42dd0c04c2c`，无崩溃、自动旋转保持关闭）。主目录工作区原样保留；真机插拔耳机、MOSS 稳定性与阶跃通话待 L3 实测。
- 2026-12-16 分支整合 `codex/integrate-voice-20261216`（已按用户授权合入 `v3-lab`，远端快进 `42000572 → 927a331b`）：以 `codex/watchout-m2-20261213`（f49b163b，含 coach-plan/M2/M2.5/MOSS 防误挂断与日志/JNI 修复，已 push）为底合入 `codex/headset-route-20261216`（dd27799b，耳机插拔路由 + 安装脚本 am start，已 push），同基线 `origin/v3-lab` 42000572。冲突仅 `gpt_live_call.dart` 与两文档：通话写库 `ensurePersisted` 与 Android `audio_route` 扬声器路由并存。验证：相关路径 analyze 无问题、Dart 162 项全过、Kotlin 路由策略单测 7/7。已按用户授权 hereIAmV3 debug 覆盖安装到手机并 `am start` 冷启动正常（APK SHA-256 `30b865fdceeb96a207b6a7f468896b6402bb34dbf659bc6299532cc72f295255`；此前另一分支 monkey 装机开启的自动旋转已恢复关闭）。主目录未提交 WIP（StepAudio provider、同步 Isolate 优化、MOSS 音色/阶跃设置 UI 等）当时未纳入，后经用户确认已收编（见上方 WIP 收尾条目），主目录未触碰；真机插拔与 MOSS 稳定性待 L3 实测。
- 2026-12-16 通话中插耳机仍外放修复（`codex/headset-route-20261216`，提交 `54bbb4c2` 已 push，基线 `origin/v3-lab` 42000572，独立 worktree，未合入）：根因是 API 31+ `setCommunicationDevice` 显式钉住外放后插耳机不自动改路由。原生 `AudioRouteChannelHandler` 在 `setCallActive` 生命周期内注册 `AudioDeviceCallback` 跟随插拔（插有线/USB/蓝牙即切换、拔光恢复外放/听筒偏好、挂断清钉住），决策抽为 `CallAudioRoutePolicy`；GPT-Live/Haru WebRTC 扬声器控制 Android 统一走 `audio_route` 通道并补 `setCallActive`。Kotlin 单测 7/7、相关 Dart 96 例全过、analyze 无问题。已按用户授权 hereIAmV3 debug 覆盖安装到手机并冷启动正常（APK SHA-256 `c63e51c10a94c744fb0849fd9210bf71b043a22b2499237de58d6ce5d3ff9cab`）；此包基于最新 `v3-lab` 加本修复，通话中插拔耳机实测待用户确认。顺带修 `install_hereiam_v3.ps1`：原用 `adb shell monkey` 拉起应用，monkey 退出时无条件 `thawRotation` 把系统自动旋转开关打开（每次装机后自动旋转被开启的根因），改用 `am start -n` 启动 MainActivity。首次装机曾把手机上仅存于主目录未提交改动的 MOSS 1.1 / StepAudio 回退，已把主目录 WIP 原样搬入 worktree 叠加修复重装恢复（135 项测试全过，APK SHA-256 `94a576e217e5556004298d9128f8817c402739380819ebc891ff357553902897`）；该 WIP 沙箱副本已清理，后续以整合分支为准。
- 2026-12-13 随身林埃（Watch-out）M1 已上线验收并合入 `v3-lab`（PR `#129`）；coach-plan（`watchout_today(include_plan=true)` 私有 `plan.md` 带练，`server.mjs` 候选 `2fded8a6`）与 M2/M2.5 已随 `codex/watchout-m2-20261213` 提交并合入 `v3-lab`（见上文当前态）。

### 之后
- 随身林埃（Watch-out）M2–M4：M2 手机端三档提醒引擎 + 耳机/无耳机自适应播报 + 包名白名单情境触发 + 线控随口记；M3 `sherpa-onnx` 本地唤醒词（“宝贝 / 宝贝宝贝”）真机摸底与落地；M4 常驻通话旁路督导与外部编排。
- R1 shortcut-mail 关闭前 checkpoint，留到下次换包一起做；清理生产 STATE 里的旧 sidecar 需用户单独同意。
- 注销 / 重启强杀会话（问题 L）未修，重启后仍需手动拉起现役任务。
- 数据中枢 P1：旧 #19 已关闭，分支 `codex/hub-golive-src-20261007` 保留作参考。

### 长期边界
- 唯一仓库 `Ritou-Lynx/here-i-am`，集成分支 `v3-lab`；各设备按 [多设备协作说明](MULTI_DEVICE_GITHUB_WORKFLOW.md) clone。仓库公开，不写 SID、本机绝对路径、域名、凭据或私人内容。
- 合入 v3-lab、操作生产、动真实数据都要用户明确同意。生产长任务仍拒绝执行，活动诊断默认关闭。
- 真实数据库、账户、签名、原始设备回执不进入 GitHub。

## 历史归档

- [2026-10-23 之前的项目状态全文](archive/I_PROJECT_STATE_HISTORY_20261023.md)：schema6 切换全过程（10-06 至 10-22）、个人数据中枢 W0–W7、白板暂停、学习系统、GitHub 单一谱系恢复等。
- [Memory V3 旧交接提示词](archive/SESSION_HANDOFF_MEMORY_V3_20260703.md)：原仓库根目录 `SESSION_HANDOFF.md`，10-01 起已标为历史。
