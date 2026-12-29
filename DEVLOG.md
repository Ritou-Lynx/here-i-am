## 2026-12-29 Watch-out critical 强监督上生产并装机
- 备用机 `HereIAm-RestoredServices` 热换至 `watchout-9b569bfa-20261229-01`（基于 L1 `l1-41f1fab4-20261226-01`，仅 `server.mjs` 换为 `bcb26771…`），39 项 pin 与启动校验通过，status healthy，MCP 新 pid 13236，旧 L1 保留回滚锚点。
- 生产 outline：`lunch_check`/`dinner_check`（周六日 12:30/17:00，tier A，`food_lunch`/`food_dinner`，`critical:true`）和每日 `bedtime_stretch`（23:10，tier A，critical）；`bedtime_winddown` 移除拉伸子项避免重复监督。
- 额外修复：MCP 仅把 `checklist/timed/routine` 当定时节点，原 `kind:"window"` 的午饭等节点被当规则丢弃、从不进入投影；已将两个饭点节点改为 `checklist`。修复后用新 MCP 工具核对周末 3 个 critical、工作日仅睡前拉伸。
- 真机：`com.memexlab.hereiam.v3` 覆盖安装 12-28 debug APK（410155062 字节），启动同步产出 36 条 watchout 原生计划（8 天睡前 3 段 + 2 个周末午/晚各 3 段；12 条全屏来电样式），`dumpsys alarm` 见 RTC_WAKEUP 精确闹钟，今晚 23:10/23:20/23:30；通知/精确闹钟/全屏权限与电池白名单就绪，自动旋转保持关闭。
- 仍待实测：今晚自然触发、杀后台/锁屏/重启/隔天、全屏来电进林埃语音及语音写回完成/推迟；已知限制不变（通知音系统默认、无手动休息日、snooze 文案未刷新）。

## 2026-12-25 Koma 侧 MCP 同步渠道落地（已推送 GitHub `fd204eb`）
- 用户批准改 Koma（远端 AI 接入改动已推送，仓库最新）；MCP 备用机不在身边、候选暂不部署，GitHub 渠道保留作备用、不废弃。
- 新增 `backend/app/study/mcp_sync.py`：`McpSyncClient` 实现与 `GitHubRepoClient` 相同的 6 方法传输接口，底层 MCP streamable HTTP + OAuth；`GitHubSyncService` 经 `client_factory`/`config_getter` 注入复用同步/合并/指纹/设备身份，核心逻辑零改动。
- 渠道切换 `settings.sync_channel`（mcp/github）；`mcp_sync_config` 解析虚拟仓库 `here-i-am/koma-sync`+令牌使服务门控通过；`make_sync_client` 按渠道选传输。
- 回环 OAuth 配对（`127.0.0.1:47861/koma/sync/callback`）：动态注册 + PKCE S256 + 浏览器口令页 + 轮换 refresh；凭证存 `data_dir/mcp_sync_token.json`（不入 .env），401 透明刷新。
- API：通用 `/api/sync` status/test/run（活动渠道）+ `/api/sync/mcp` pair/pair/status/unpair；旧 `/api/sync/github/*` 保留为别名。设置页加渠道选择器、MCP 地址/设备/配对控件与实时配对进度。
- 验证：`test_mcp_sync.py` 8 项（传输映射/冲突与 not-found 错误映射/401 刷新/经服务的双设备整链路复用/PKCE/渠道选择/配对助手）+ 既有 GitHub 6 项全过；前端 `tsc --noEmit` 通过。已 commit+push origin/main（`6cf15cb..fd204eb`）。
- 待办：MCP 候选部署备用机（需授权、机器不在身边）后即可在 Koma 设置页切「林埃 MCP」并配对联调；here-i-am 侧 MCP 候选改动仍在 v3-lab 工作区未提交。

## 2026-12-25 K1 Koma 同步中枢（MCP 侧）+ 语言工具全前端开放（源码候选，未部署）
- 用户定案：同步不必绑 GitHub，改用 i MCP 做中枢；语言工具对全部已接入 AI 开放（不限 Claude/ChatGPT）。
- 全前端：`LANG_FRONTENDS` 与 attach 循环扩到 claude/chatgpt/gemini/antigravity/sesame/app 六前端；测试改为六前端均获 lang 工具与 i_context 注入。
- 调研：Koma `GitHubSyncService` 已内置 `client_factory` 依赖注入，传输层仅 6 方法；换 MCP 传输可 100% 复用同步/合并/指纹逻辑。见 `docs/development/RESEARCH_20261225_koma-sync-transport.md`。
- 新增 `koma_sync_tools.mjs`：`koma_sync_status/list/read/write` 四工具，模拟 GitHub devices/*.json 存储（sha 乐观并发、≤1MB、schema 1 校验），写入即经 `onSnapshot` 内联合并进 lang ledger（MCP 渠道实时串联，免桥接计划任务）。
- 新 OAuth 前端 `koma`：回环回调 `http://127.0.0.1:47861/koma/sync/callback`，口令配对，writeEnabled 时获 i.write；koma 前端请求体单独放宽 2MB（其余前端不动）。
- `chatgpt_candidate.mjs` 增 KOMA_PATCHES（server+oauth，mainline/legacy 双向字节精确）；新候选 server `92fb4ff2…`、oauth `3afb55b9…`，哈希钉更新。
- 验证：koma 7/7、lang+候选 27/27；全套 347 项 340 过 0 失败 7 既有跳过（含 diagnostics koma 分类、注册表冻结集合更新）。未 commit/push、未触碰生产。Koma 侧 `McpSyncClient`+设置渠道切换为下一步（Koma 仓库现已可改）。

## 2026-12-25 L1 语言知识库 + Koma 桥接（源码候选，未部署）
- 需求：语音聊天随口记生词/语法点，下次会话开场自动注入待复习词句让 AI 自然带入复习；与 Koma 收藏双向打通。Koma 远端有未推送改动，本轮零 Koma 代码改动。
- 调研：Koma 同步会合并私有仓库里任何 `devices/*.json` 设备快照（LWW+tombstone），MCP 伪装虚拟设备即可双向打通。
- 新增 `lang_tools.mjs`：`lang_log`/`lang_review`/`lang_review_log` 三工具，Leitner 阶梯 1/2/4/7/15/30/60/120 天，`i_context` 热注入复习块；复习不改 `updated_at` 防覆盖 Koma 闪卡进度。`lang.json` 开关，对全部已接入前端开放（见当日 K1 条目）。
- `chatgpt_candidate.mjs` 增 LANG_PATCHES（双向字节精确），新候选 server `92711ade…`（叠加 W2.6 源码态），哈希钉同步更新。
- 新增 `tools/lang_bridge/`：虚拟 Koma 设备桥接件（导入收藏/笔记→ledger，导出聊天词条→收藏页，指纹去重、私有仓库校验、令牌不入日志）+ README。
- 验证：lang 13/13、bridge 4/4、候选+food 18/18；全套 340 项 333 过 0 失败 7 既有跳过。未 commit/push、未触碰生产。
- 交接：`docs/development/handoffs/RELAY_20261225_l1-lang-koma.md`（部署步骤、App Dart 白名单后续、Koma 无需改动）。

## 2026-12-20 GPT-Live 语音模型升级至 1.2
- 新会话和设置页统一使用 gpt-live-1.2，沿用 WebRTC 纯语音、音色和工具委托。未启用视频。
- 相关 Dart 静态检查和 82 项 Flutter 测试通过。未安装、未使用真实账号拨测。

## 2026-12-20 Watch-out M2.6（每日体重趋势、聊天菜单精简与快捷声音面板、三层动态计划/短期排期/私教台账、行前清点提醒）
- 每日体重（`weight_log` + `weight_trend`）：i MCP 新增体重账本（支持记录/改上一笔/撤回上一笔/删除/撤销及 7/30 日均线与每日序列，04:00 跨日边界）并注入 `watchout_today.weight_summary`；`生活空间 → 健康` 顶部新增 `WeightTrendCard`（MCP 单一真源 + 本地 `SharedPreferences` 0ms 缓存、30 日折线、一键记录/改撤）。
- 入口与菜单减负：聊天右上角新增 `随身林埃` 直达看板；原 3 个独立朗读开关收拢为单一 `声音与朗读` 底部快捷面板 `ChatVoiceQuickSheet`（一键切朗读渠道、切全双工通话模型、跳语音详细设置）；`兴趣` 从聊天菜单迁入 `生活空间` 顶栏 Tab。
- 三层动态计划与私教课台账：新增 `watchout_plan` 支持通过对话直接修改/回滚 `plan.md`（按章节或全文）与 `outline.json`、管理带起止日期自动过期的短期阶段排期 `overrides.json` 及单日临时换项 `swap_today`，并内置多节康复私教课台账 `pt_ledger.json`（自动计课次/循环建议并生成飞书日记双写摘要）；`随身林埃` 看板新增进度与生效排期卡片。
- 日程联动行前提醒：`watchout_lesson` 新增 `linked_event` + `lead_minutes`（默认提前 `60/30/10` 分钟），当日存在匹配未跳过日程时自动在各提前节点播报装备清点，点通知「已完成」或跳过日程后自动止报后续节点。
- 整合时保留文字与语音工具的 trigger、advice 必填约束、聊天回复兜底和定时通知修复。本次仅合并源码，不部署或安装。
- 本地 Node 39 项、Flutter 134 项通过。相关路径 dart analyze 退出 2，两份原有界面的 13 条警告和 17 条提示与主线对照一致。

## 2026-12-20 整理远端分支并合入 Relay 只读冒烟脚本
- 已清理 97 个提交完整进入 v3-lab 的任务分支。保留有冲突、用途待确认和本机工作树仍使用的分支。
- 合入 #70 的 tools/relay_scripts/smoke/hello.ps1 和编码说明。Windows PowerShell 5.1 本地验证三行 JSON、中文和完成标志通过，未触发远端脚本轮。

## 2026-12-19 修复到点提醒/来电不开 App 不送达（原生定时通知兜底 + 闹钟可靠日志 + 投递失败不静默吞）
- 现象：用户设周五 09:00 来电提醒到点无通知；健康提醒等需先开一次 App 才推送。真机日志+源码定位：提醒只靠 android_alarm_manager 的 Dart isolate（三星后台冻结）与 while-in-use 前台服务（mediaPlayback|microphone，后台被杀、stopWithTask=true 不自启）；manifest 虽声明 flutter_local_notifications 原生定时接收器，但 lib 从无 zonedSchedule 调用，原生兜底根本没接上；闹钟回调全用 release 被抑制的 debugPrint，且来电无论投递成败都标 done，失败被静默吞。
- 修复一（可靠送达）：NotificationService 新增 scheduleReminderNotification，用原生 zonedSchedule 在 dueAt+45s 宽限期排 OS 通知（来电 fullScreenIntent），由原生接收器触发，不依赖 Dart isolate/前台服务存活；reminder_create 创建时即接上。markStatus/markProcessingDone 标 done 时集中取消该兜底防重复；失败保留 pending→到点必达。
- 修复二（可靠日志）：setupLogger 仅在 FileLoggerService.isReady 后才置位，失败可在下次闹钟重试；闹钟回调改用文件日志 _alarmLogger（ADB 可读），不再用 debugPrint。
- 修复三（不静默吞）：来电仅在 CallKit 或全屏兜底通知真正送达后才标 done，否则保留 pending 交原生兜底/前台重试。
- 验证：新增 notificationIdForReminder 4 例 + guards Fix6；notification/checkin/file_logger/planning_reminders/guards 共 39 项全过，改动文件 analyze 退出码 0。以 origin/v3-lab（910e2ea0）独立 worktree 叠加，主目录旧基线 WIP 未触碰。
- 范围与限制：本次治本用户设定的到点提醒/来电送达；健康提醒等周期 tick 仍寄居前台服务，其常驻类型解耦/自启（第2点）涉活跃语音路径与历史崩溃，需真机后台长时观测单独评估，未在本轮改动。未合入 v3-lab、未装机（待授权）。

---

## 2026-12-16 修复纯文字聊天无回复（情境教训工具参数缺失致死循环 + thought 回复静默丢弃）
- 现象：聊天界面纯文字输入后收不到回复。真机 release 日志（ADB 直读应用专属外部目录）证实 MiniMax-M3.1-Flash 反复以猜测字段名（content/text/title/lesson_text）调 `watchout_lesson(add)`，远端 MCP 每次回 invalid_request，烧满 20 回合触发 loopDetection；模型已把回复写进 thought 通道的 `<visible_reply>`，但恢复逻辑只读 textOutput，回复被静默丢弃。
- 修复一（防死循环）：权威共享工具 schema `i_mcp_action_tool.dart` 与四处提示词（companion skill / live_voice_persona / gpt_live_client_delegate）明确 `watchout_lesson(add)` 必填 `trigger`（触发情境）+ `advice`（教训正文），正文放 advice 不要用 content/text/title，缺字段会报 invalid_request；覆盖全部语音引擎与文字聊天。
- 修复二（兜底恢复）：新增 `PersonaReplySanitizer.extractVisibleReplyBlock`，只提取显式 `<visible_reply>` 标记块（绝不启发式剥原始推理）；`CompanionAgent._latestAssistantTextAfter` 在 textOutput 为空时改读 `msg.thought` 的标记块，loopDetection 收尾不再丢失已拟好的回复。
- 验证：新增 sanitizer 5 例 + guards Fix4/Fix5；i_mcp_tools / sanitizer / guards 共 76 项全过，6 个改动文件 analyze 退出码 0。已按用户授权 hereIAmV3 release 覆盖安装到手机（RFCWC01PBKK）；真机端到端回复待用户实测。
- 以 `origin/v3-lab`（83d55c41）为基线独立 worktree 叠加本修复，主目录旧基线 WIP 原样保留未触碰。

---

## 2026-12-16 WIP 收尾：StepAudio provider 与同步性能优化收编进整合分支
- 经用户确认无其他进行中规划，把主目录未提交增量收编进 `codex/integrate-voice-20261216`：新增阶跃 StepAudio 实时语音 provider（`step_audio_protocol.dart` + 测试，3.0 / 2.5 / 2.5 订阅三档路由）；同步加密与上传的 JSON 编码挪 `Isolate.run` 防大快照卡 UI；设置页补阶跃 key/音色与 MOSS voice_id 输入；播放器/通话协议配套改动与回归测试。
- `gpt_live_call.dart` 三方合并干净：StepAudio 路由、Android `audio_route` 耳机修复、`ensurePersisted` 写库三者并存。安装脚本采纳 WIP 的 release 构建并保留 `am start`（不碰自动旋转）；release 签名沿用本机 debug.keystore 材料，覆盖安装兼容。
- 验证：WIP 路径 analyze 无新增问题（4 项既有基线问题在未改动文件：2 deprecated info + 2 visible_for_testing warning）；Dart 216 项全过（gpt_live / live_voice / sync / 通话页 / 播放设置 / 守护）。主目录工作区原样保留未触碰。
- 已按用户授权构建 hereIAmV3 **release** 覆盖安装到手机（RFCWC01PBKK，313MB）并 `am start` 冷启动正常（进程存活、无崩溃日志、自动旋转保持关闭）；APK SHA-256 `2da0105509fac29c7891f7710463dad3a8a6477ef98f16ca30efa42dd0c04c2c`。至此手机包含全部已提交修复 + StepAudio 等 WIP 收尾内容；真机插拔耳机、MOSS 稳定性与阶跃通话属 L3 待实测。
- 已按用户授权合入 `v3-lab`：远端快进 `42000572 → 927a331b`（watchout M2/M2.5 + MOSS 防误挂断/转写 + 日志/JNI + 耳机插拔路由 + StepAudio 收尾），CI 随 push 自动复验。

---

## 2026-12-16 分支整合：watchout-m2 × 耳机路由修复合并（codex/integrate-voice-20261216）
- 背景：MOSS/watchout 修复与通话中耳机插拔修复分别在两条任务分支开发，手机上的 watchout-m2 包缺耳机修复。以 `codex/watchout-m2-20261213`（f49b163b）为底合入 `codex/headset-route-20261216`（dd27799b），两者同基线 `origin/v3-lab`（42000572）；`codex/watchout-coach-plan-20261213` 已完全包含于 watchout-m2。
- 冲突 3 处已解：`gpt_live_call.dart` 同时保留「挂断/断线先 `ensurePersisted()` 写库」与「Android 扬声器走 `audio_route` 通道 + `setCallActive` 钩子」；DEVLOG 与项目当前态保留双方记录。安装脚本自动合并为 debug + `am start`（不碰自动旋转）。
- 验证：相关路径 analyze 无问题；Dart 162 项全过（gpt_live / live_voice / watchout / file_logger / 通话页 / 看护设置面板 / 守护测试）；Kotlin `CallAudioRoutePolicyTest` 7/7。真机插拔与 MOSS 稳定性属 L3，待实测。
- 已按用户授权构建 hereIAmV3 debug 覆盖安装到手机（RFCWC01PBKK）并 `am start` 冷启动正常（进程存活）；APK SHA-256 `30b865fdceeb96a207b6a7f468896b6402bb34dbf659bc6299532cc72f295255`。此前另一分支装机用 monkey 又把自动旋转打开，本次已手动恢复关闭并验证 `am start` 不再触碰该设置。
- 主目录未提交 WIP（StepAudio provider、同步 Isolate 优化、语音设置 UI 等）是比本整合更新的增量，未纳入本次合并，主目录未触碰。未合入 `v3-lab`。

---

## 2026-12-16 MOSS Live 1.1 通话稳定性与转写修复 + Release 包 ADB 日志直读
- 防误挂断与保活：`MossLiveHandshake` 在真实通话接通后不再将非致命 `error` 一刀切判为断连（仅鉴权/额度/会话失效才中断，普通协议碰撞记警告保活）；MOSS/Gemini WebSocket 补 `20s` `pingInterval` 心跳；静音看门狗接入音频收发、麦克风人声峰值及 `call_timer` 读秒活跃态防误杀；解除 MOSS 控制事件 40 条日志上限；`build.gradle.kts` 禁用 AGP 增量 JNI 合并缓存防止打包陈旧 `libapp.so`。
- 转写防覆盖与退页必现：修复 `_onMoss` 漏重置 `_userTurnOpen`/`_modelTurnOpen` 导致同方连续两轮发言后句覆盖前句的问题，补齐 MOSS 1.1 `audio_transcript.delta/done` 与 `response.done` 文本兜底；`GptLiveCall` 在挂断、异常断线或退页时立即并发落库 `ensurePersisted()`，消除退回聊天页查库早于写库的空白竞态。
- Release 包 ADB 日志直读：`FileLoggerService` 在 Android 默认落盘至应用专属外部目录 `/sdcard/Android/data/<pkg>/files/logs`（对其他应用隔离、免额外权限、支持 USB `adb` 直读），自动脱敏凭据、`WARNING` 级立即刷盘，并在启动时自动将旧内部目录日志一次性迁移出来（真机已实测迁出并直读 14 天日志）。

---

## 2026-12-15 Watch-out M2.5 体验闭环（动态训练单防失忆状态机、吃一堑长一智主动归档与可视化管理）
- 动态训练单防失忆状态机：`watchout_item` 新增 `workout_start / workout_advance / workout_adjust / workout_undo / workout_end`（原子落盘 `workout_session.json`，04:00 跨日自动过期，整套完成自动打卡关联大纲节点），`watchout_today` 暴露 `active_workout` 并热注入 `i_context`；MOSS Live 1.1 `MossToolHarness` 捕获训练单进度锚点并在 `call_timer` 真秒表到点唤醒时自动喂回当前项/组与下一步要领，解决长语音通话、插话问答或重连后的组数失忆。
- 吃一堑长一智无感归档与手机端可视化：`watchout_lesson` 新增 `category`（情境提醒 / 外卖避雷 / 好吃复购 / 生活经验）与 19 类常用中文 App 别名 `app_names` / 触发词自动绑包名（新候选 `server.mjs` `1a950837`，`oauth.mjs` `ac7106c4`）；手机端同一应用冷启动命中多条教训自动合并单条播报防刷屏，`我的 → 随身看护` 新增「进行中训练单」与「吃一堑长一智 & 红黑榜」管理面板（查看/开关/删除/手动新增）；更新文字与全双工语音提示词，对日常吐槽踩雷、好吃复购、忘打卡或改地址主动落库。

---

## 2026-12-13 随身林埃 Watch-out M2（三档提醒引擎、自适应音频投递、通知闭环与 MOSS Live 1.1 原生工具秒表）
- 跨 Isolate 原子提醒引擎：新增 `lib/data/services/watchout/`（`watchout_models.dart` / `watchout_store.dart` / `watchout_engine.dart` / `watchout_companion_service.dart`），统一 04:00 日界，汇合大纲定时/清单节点、MCP 饮食 `absence_check`、临时待办 `due_at`、`every: "40m"` 久坐循环与情境教训（前台包名白名单冷却 + `time`/`days` 周期提醒）；实现 A（18 分钟升级 `CallkitService` 来电 + 一次性通话简报 + 每日/昼夜频控）、B（最多 1 次复提，永不来电）、C（单次轻提醒）及 `quiet`/`sleep` 静默回普通态合并摘要，接入 `CompanionTaskHandler` 前台服务心跳与线控语音完成钩子。
- Android 原生音频通道与自适应投递：新增 `WatchoutPlatformChannelHandler.kt`（同时挂载主 Activity 与常驻后台 Isolate 引擎，支持有线/USB/蓝牙耳机探测、`AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` 压低音乐播报及 `UsageStatsManager` 白名单包名命中）；`WatchoutDeliveryRouter` 按耳机压音播报 / 居家轻声外放 / 外出纯震动通知自适应路由，并支持通知栏“已完成 / 推迟20分钟”免解锁后台直执与“我的 → 随身看护（Watch-out）”设置面板。
- MCP 定时情境教训与 MOSS Live 1.1 原生工具秒表：`watchout_lesson` 新增轻量周期 `time`/`days` 并通过 `watchout_today.active_lessons` 下发；新增 `MossToolHarness` 接入 MOSS Live 1.1 原生 `i_query`、`i_action`、`coros_query` 与真秒表 `call_timer`（严格遵循两步回传握手与 `call_id` 幂等防重，读秒拉伸/平板支撑由 Dart `Timer` 到点触发 `response.create` 自然报时）。新 MCP 候选 `server.mjs` `930365da`（`oauth.mjs` `ac7106c4`）。
---

## 2026-12-16 通话中插耳机不再外放：原生路由跟随插拔（codex/headset-route-20261216）
- 起因：全双工语音通话中途插入耳机，声音仍走外放。根因：API 31+ 开 call 时 `setCommunicationDevice` 显式钉住内置扬声器，后插耳机不会自动改路由；WebRTC 路径（GPT-Live/Haru）还直接用 `Helper.setSpeakerphoneOn` 无条件强开外放。
- 原生：`AudioRouteChannelHandler` 在 `setCallActive` 生命周期内注册 `AudioDeviceCallback`——通话中插入有线/USB/蓝牙耳机即切换通信设备（选不中则清钉住交回系统），拔光外部输出恢复用户外放/听筒偏好，挂断 `clearCommunicationDevice`。决策抽为纯逻辑 `CallAudioRoutePolicy`（有线 > USB > 蓝牙优先）。
- Dart：GPT-Live/Haru 的扬声器控制 Android 统一走 `audio_route` 通道；GPT-Live WebRTC 补 `setCallActive(true/false)` 钩子。PCM（Gemini/MOSS）与半双工全局通话原已走该通道，自动受益。
- 验证：Kotlin 单测 7/7 过（`testHereIAmV3DebugUnitTest`，含主源码编译）；改动 Dart 路径 analyze 无问题；`gpt_live` + `live_voice` + 通话页 96 例全过；守护测试过。真机插拔属 L3，待用户实测。
- 已按用户授权 commit 并 push（`54bbb4c2`），hereIAmV3 debug 覆盖安装到手机（RFCWC01PBKK）并冷启动正常；APK SHA-256 `c63e51c10a94c744fb0849fd9210bf71b043a22b2499237de58d6ce5d3ff9cab`。此包基于 `origin/v3-lab`（42000572）加本修复，比手机上旧包新得多。
- 基线 `origin/v3-lab`（42000572），独立 worktree 开发，未合入；主目录进行中的 watchout 改动未触碰。
- 顺带修安装脚本：`install_hereiam_v3.ps1` 原用 `adb shell monkey` 拉起应用，monkey 退出时无条件 `thawRotation` 会把系统自动旋转开关打开（每次装机后手机自动旋转被开启的根因）；改用 `am start -n` 直接启动 MainActivity，不碰旋转设置。
- 重装纠偏：首次装机基于已提交 `v3-lab`，把手机上只存在于主目录未提交改动里的 MOSS 1.1 / StepAudio 等功能回退了。已把主目录未提交改动原样搬入 worktree（主目录未动）、叠加本修复重新构建覆盖安装（135 项相关测试全过），MOSS 1.1 恢复；用 `am start` 拉起后系统自动旋转保持关闭。APK SHA-256 `94a576e217e5556004298d9128f8817c402739380819ebc891ff357553902897`。worktree 工作区现含主目录 WIP 副本，只作构建沙箱，不提交；远端分支仍只含本修复。

---

## 2026-12-13 随身林埃（Watch-out）定稿与 M1 MCP 读写删改闭环上线（PR #129）
- 需求与路线图定稿：修订 `WATCHOUT_COMPANION_PRD.md` 与 `WATCHOUT_COMPANION_ROADMAP.md`，重排为 M1（MCP 闭环先行）→ M2（三档自适应提醒 + 有线/无耳机路由 + 包名白名单情境触发 + 线控随口记）→ M3（“宝贝/宝贝宝贝”本地唤醒词）→ M4（常驻通话旁路督导与外部编排）；心率臂带与床头哨兵降为纯可选挂件。
- 飞书日记写入、自动建档与删改闭环：新增 `notes_diary_tools.mjs`（`notes_append`，严格限定在日记文件夹内：04:00 日界追加并即时同步镜像，无当日日记时经 `folder_list` 防重后按“YYYY 年 M 月 D 日”自动新建，经 `docs +fetch --detail with-ids` 顶层 XML 块追踪实现跨前端共享 `undo_last`、支持 `delete_content` 按块/小节/短语删除其他内容及 `delete_doc` 将整篇日记移入飞书回收站、禁 `overwrite`）；支持 `event_date` 标记 `[补记 YYYY-MM-DD]`，并在 `notes_*` 与 `life_digest` 生成规则中按实际发生日归属。
- 主线大纲 v1、私有训练计划跟练与撤改闭环：新增 `watchout_tools.mjs`（`W/N/B` 动态锚点与 `wake` 平移、`days` 星期排期、`set_stage` 跨日进阶、`log_metric` 指标累加与周日 7 日均值/连续超阈值预警、`watchout_today(include_plan=true)` 按需读取私有 `plan.md` 全文与四条全双工语音带练规范 `coach_guide`、临时跟进与情境教训增删改撤、一次性通话简报及 `i_context`/`i_chat_turn` 热注入）；`life_todo` 补齐 `add/edit/reopen/undo_last`；`expense_log`/`food_log` 新增 `update_latest/void_latest`；Schema 移除可选联合类型并容忍 Sesame 空串占位参数。
- 多端权限、App 路由与候选：向 Sesame 开放全套读写工具；Core `expense_entries` 原地保留水位扩至 6 前端；手机端新增受控写入网关 `i_action`，打通文字侧提示词与 GPT-Live 语音通话前后台委托写入、MCP `HTTP 404` 会话自动重连及旧只读授权中文提示；`chatgpt_candidate.mjs` 新增 `WATCHOUT_M1_PATCHES`（server 候选 `2fded8a6`，oauth `ac7106c4`）。
- 验证与生产部署：备用机生产（`HereIAm-RestoredServices`）已完成 Core 6 前端升级、`watchout.json` / `notes_diary.json` 与 `life_digest` 上线并实测通过飞书日记读写与撤回；PR `#129` 已授权合入 `v3-lab`，随后补充私有 `plan.md` 语音带练接入（经 Taildrop 加密投递至备用机，新候选 `2fded8a6`）。

---

## 2026-12-12 CI 自检：两个红 job 都不是本轮语音改动引入，已在任务分支做最小修复
- 触发：`v3-lab` 推到 `58341e26` 后 CI run `48834846005` 结论 failure，`Flutter whiteboard + workbench (Linux)` 与 `Windows build + whiteboard integration` 两个 job 红。
- 判定：`fe05b900..HEAD` 的 6 个提交没有触碰白板 / 工作台 / 桌面 / 验收任何路径，也没碰 Windows 文件锁测试文件——失败不在本轮改动范围。
- 白板红是时序 flaky：`test/ui/whiteboard/card_rich_text_repository_screen_test.dart` 等「已保存」只给了 500ms 真实时间（50 × 10ms），CI 慢机上写富文本文件 + 提交 Drift 来不及；本地复跑 10 项全过。已把真实等待放宽到 2s（80 × 25ms），不动产品行为。
- Windows job 红是 runner 工具链缺 unzip：`subosito/flutter-action@v2` 在 Git Bash 解压 SDK 时 `unzip: command not found`（exit 127），SDK 没装上 → 后续 `flutter test` 找不到 flutter（exit 1），构建与 4 个集成测试被跳过。已在该 job 前加一步提供 unzip（优先 Git 自带，回退 Chocolatey）。
- 验证：改动路径 `flutter analyze` 退出码 0；该白板测试文件本地复跑 10 项全过；`ci.yml` YAML 解析通过。修复提交在 `codex/ci-green-20261212`，合入 `v3-lab` 待用户授权。
- CI 复验（run `48844014007`，SHA `043ac7e8`）：两个原红 job 都转绿。白板 job 1348 例全过、14 例按环境跳过，目标用例 ✅；Windows job 走 Chocolatey 回退装上 unzip v6.0.0（Git 自带的不存在）→ Flutter SDK 解压成功 → `memex.exe` 构建成功 → 4 个白板集成测试与 31 项文件锁测试全过。`v3-lab` 仍停在 `58341e26`，合入待用户授权。
- 整轮结论：run `48844014007` 收尾为 success，10 个 job 全部通过（含最后完成的 `Schema6 Windows lifecycle and backup`）。已按用户授权合入 `v3-lab`：远端 `v3-lab` 快进到 `6ee22e9a`（无 merge commit），新 CI run `48919257885` 在跑。
- `v3-lab` 新一轮（run `48919257885`，SHA `cba5b718`）收尾 success，10 个 job 全绿：两个原红 job 的修复在集成分支上确认生效——Windows job 的 unzip → SDK 解压 → `memex.exe` 构建 → 4 个白板集成测试 + 31 项文件锁测试全过；白板 job 1348 例通过、14 例按环境跳过。

---

## 2026-12-12 随身林埃（Watch-out）需求文档与路线图（纯文档）
- 起因：用户希望醒着时林埃一直在身边，能随口记录、到点唠叨、跟进待办，并能一句话接通语音聊天。讨论后定下的方向是：感知来自用户开口，提醒靠确定性规则，人格层不直接调工具，通话端点可以替换（自己的前端、Sesame、ChatGPT），外部 App 由三星日常程序拉起。
- 新增 `docs/companion-first/WATCHOUT_COMPANION_PRD.md`（场景、功能需求 F1–F7、麦克风交接状态机、非功能需求、复用资产、待决问题）和 `WATCHOUT_COMPANION_ROADMAP.md`（M0 真机摸底 → M1 睡前流程闭环 → M2 外部端点 → M3 耳朵 → M4 随口记录 → M5 活人感）。
- 未改代码，未构建；待用户确认 PRD 第 10 节的待决问题。

---

## 2026-12-12 MOSS 音色实测：字段全被拒，音色确实是模型固定的
- 起因：用户问 MOSS 能不能设成男声。协议层本来就没有音色项（`session.update` 只允许 persona + instructions），但官方文档另有「音色注册 / 音色设计」（产出 `voice_id`，标注供 TTS 用）。
- 实测做法：自检加 5 次字段试探（`voice_id` / `voice` / `speaker` @ `moss-live-1.0`，再加 `moss-live-1.1` 的基线与 `voice_id`）。上游对未知字段是整条拒绝，一次只能试一个字段名。
- 结果：`moss-live-1.0` 的三个字段名全部 `invalid_public_request`；`moss-live-1.1` 的 `voice_id` 同样被拒。**结论：MOSS-Live 音色由模型固定，换不了男声。**
- 附带发现：`moss-live-1.1` 对本账户可用（基线握手通过），而 App 现在用的是 1.0；1.1 是官方文档里的现役实时模型（语音 + 视频）。
- 验证：`flutter analyze`（live_voice）退出码 0；live_voice / gpt_live 85 项单测通过。已覆盖安装（APK SHA-256 `7C9E38C2C69A468D3158E1D55ADDC007D8C98AEE29BBF927539A10F381967D34`）。
- 想换男声走 Gemini 的预置音色（设置里已有选择器，手机上存的 `achird` 就是男声）。

---

## 2026-12-12 媒体层第二轮：回放换成原生 AudioTrack 长流，Gemini 认出三类帧
- 读完 12-11 那版真机日志：Gemini 音频这次进来了（10 块共 76.8KB），但播放器只播完 2 字节那一块就卡死，13 秒后报 30 秒超时——所以仍然没声音；MOSS 每块应 100ms、实际 134~328ms、队列积压到 12，`response.ended` 之后 17 秒再没有 `input.speech.started`。
- 根因同一个：每块单独起一次 MediaPlayer。改成原生 AudioTrack 长流（`com.memexlab.memex/pcm_stream`，USAGE_VOICE_COMMUNICATION，不抢音频焦点和音频模式），回执按 AudioTrack 真正播出的帧数对齐；旧逐块路径保留作无通道平台的兜底，且只在真要退回时才创建。
- 「只有一轮」的第二个原因在开麦配置：`record` 默认 `audioInterruption: pause`，别的音源一抢焦点录音就暂停，而旧回放正好会抢焦点——模型一开口麦克风就没了。改成 `none`，并把采集切到 `MODE_IN_COMMUNICATION` + `VOICE_COMMUNICATION`（系统回声消除才真的生效）。
- Gemini 协议层认出 `sessionResumptionUpdate`、`voiceActivity` 和空 `{}` 帧（不再算解析失败，真不认识的帧仍报出来）；不足两个采样的音频块直接回执、不进播放流。
- 补上行现场：发出去的每个协议事件（含回执）、麦克风块数/字节/峰值/断流，和收尾汇总一起写进应用日志——MOSS「只有一轮」下一通就能看出是回执没发出去还是麦克风停了。
- 验证：`flutter analyze`（live_voice）退出码 0；live_voice / gpt_live 84 项单测通过。
- 已覆盖安装（versionCode 113 / 1.0.30，firstInstallTime 2026-07-29 数据保留，APK SHA-256 `8008535259FE0B10D4A11EDD1C5F09EA1DA6E85D7B94BFBB3DB7F7EEE5BE6534`）。
- 真机复测（用户确认通话正常）：三通电话——Gemini 两通、MOSS 一通——解析失败 0、麦克风断流 0；Gemini 双向转写逐轮推进、音频块按序播完不再卡死；MOSS 连续多轮，每轮结束都回了 `playback.completed`（收尾统计发出事件 972），卡顿消失。

---

## 2026-12-11 两家接通后的媒体层：Gemini 大帧被丢没声音，MOSS 回执不合规只一轮
- 装包后实测：两家都能接通。Gemini 只出一行转写、全程没声音；MOSS 能听到回应，但只一轮、声音很卡。
- Gemini 根因：BidiGenerateContent 把 JSON 放在二进制帧里发，上一版给二进制帧解码加了 4096 字节上限，setupComplete 和第一条转写是小帧能过，带 base64 音频的大帧全被丢。去掉上限并补大帧回归单测。
- MOSS 回执按上游要求重做：上下文按到达顺序配对音频帧，播完一块回 `playback.chunk.completed`；`playback.completed` 改成「收到 `response.audio.done` 且这一轮音频真的播完」才回（以前一收到 done 就回，等于骗模型说用户已经听完）；缺 run/turn/chunk id 的上下文不回执（上游会判 `invalid_public_request`）。上游收不到回执两秒后就停发（`playback_timeout`），这是「只一轮」最可能的原因。
- 通话中现场写进应用日志：帧类型/大小/前 16 字节、MOSS 事件名与报错、音频块大小与采样率、解析失败的帧、收尾汇总；播放器记录每块应有时长、实际时长和块间空档，用来定位卡顿。通话中失败现在也写日志。
- 验证：`flutter analyze`（live_voice）退出码 0；live_voice / gpt_live 79 项单测通过。
- 已覆盖安装（APK SHA-256 `A357CF6C2D9EB1BE43242A5E1A051A27D32C403A591592BCE500FEEA17E17284`，versionCode 113 / 1.0.30）；真机复测待做。

---

## 2026-12-11 真实拨号修复：MOSS 改用上游新写法，Gemini 接通阶段带出现场
- 装包后实测：自检两家都通，真实拨号都失败。应用日志证实 Gemini 整 15 秒后才退出音频会话（就是接通超时），MOSS 0.4 秒被 `invalid_public_request` 拒绝。
- 手机 shared_prefs 里已存 Gemini 音色 `achird`；自检不带音色，所以「音色不被接受」只在拨号时暴露。
- MOSS 协议层改成自检已验证的形状：`attach_session` 带 `memory_scope: session`，`session.update` 内容放 `session` 字段（旧的 `data` 写法被上游整条拒绝）。
- Gemini 通话路径：二进制帧也按 UTF-8 解成消息（以前静默丢掉），字符串形态的 `error` 也认；接通阶段记录原始回执，握手加 10 秒超时，超时/断开文案带出「握手没完成 / 服务端没回 / 回了但不是确认」加回执和音色。
- 通话路径以前会丢掉「确认到手后、开麦前」收到的拒绝（带着死会话继续跑），现在记下并在 `_start` 抛出；MOSS 失败文案带出卡在哪一步。
- 自检对齐真实路径：Gemini 先按已存音色试，被拒再试默认声音并明确报「音色被拒、拨号会失败」；MOSS 不再换写法重试，改为继续验 `media.mode` + `mic_state(enabled:false)`。
- 验证：`flutter analyze`（live_voice）退出码 0；live_voice / gpt_live 78 项单测、守护测试 3 项通过。
- 构建成功（APK SHA-256 `5B4D6BDFD091C0CABC504C075AAC8DFBE0D21C9F5231999B500AB5D1ADB844EC`）；首次安装时手机已从 USB 掉线，重连后覆盖安装成功（versionCode 113 / 1.0.30，firstInstallTime 2026-07-29，数据保留）；真机接通待复测。

---

## 2026-12-11 自检改成能看原始回执，MOSS 换写法重试，并装上这一版
- Gemini「连上了但没等到会话确认」和 MOSS「invalid_public_request」都已是协议层问题，402 在换 key、充值后消失；模型名 gemini-4-live 经官方文档核对无误。
- 自检拆成 Gemini / MOSS 两条独立路径：超时区分「一条消息都没回」和「回了但不是确认」，后者带原始回执（最多 3 条）；非文本帧也记录，不再悄悄丢掉。
- MOSS 自检报出是哪一步被拒并附原文，并按两种写法依次重试（现有 `data` → 社区的 `session` + `memory_scope`），成功时说明用的哪种；密钥、余额、网络类失败不重试。真实通话路径和协议层未动。
- 验证：`flutter analyze`（live_voice）无问题；live_voice / gpt_live 76 项单测通过。
- 构建安装：首次因 Gradle 连不上 dl.google.com（直连 DNS 被污染）失败；给构建命令注入本机代理 127.0.0.1:7890 后成功，覆盖安装 versionCode 113 / 1.0.30，APK SHA-256 `C460C57AD924B41D4962029B59B3D40DA4D7C25D5330ADBB1F2A1CC47AFA5D52`。
- Gemini / MOSS 真机接通仍未验证，等自检回执。

---

## 2026-12-11 Haru 收尾：语言显式选择、双声音定案服务端双开场、用户决定放弃
- 设置加"通话语言"下拉（zh/en，存 LiveVoiceSettings，下一通生效）；_startHaru 读取传入 HaruDuplexCall（卡模板 + session.language）；en 卡加"人设可为中文但必须说英语"显式约束；17 项单测过。
- 取证日志证实 call language=en 与英文卡已发送、模型仍全程中文 → hosted 不落实 language / 内容侧语言带跑，客户端排除。
- 双声音定案：音频流在 pc connected（1–2 秒）即 flowing，UI 计时到 6 秒兜底 ready 才走；ready 时客户端不发任何东西（onLive 空），"第二遍开场"为服务端行为，两遍开场重叠即双声音。
- 用户决定放弃 Haru beta：中文 ASR 差、回合混乱、语言不生效、会话中途停发、双开场。接入代码保留（9cca8b5c），官方修好后可重接；录制已停；收尾改动（语言选择/取证日志/en 卡）未 commit 待授权。
- 验证：analyze 0、17 项 Haru 单测 + 守护测试过、构建覆盖安装真机。
- 阶段性提交收尾批：语言下拉、取证日志（call language/card head、10 秒 stats）、en 卡显式约束与单测。明日计划：Haru-4B 本地路线（412 开机跑 bf16 开源 server，或笔记本 speech.cpp GGUF），demo 先试手感；接 App 需开源协议兼容分支（/api/session 路，与 hosted v1 不同），待做。

---

## 2026-12-09 Haru 真机诊断：events 通道静默、静音看门狗误判、多通道回归回退
- 真机日志证实：hosted 的 events DataChannel（negotiated id=4）open 但全程不送消息，无字幕是服务端行为；音频 track 独立可用，通话效果用户认可。
- 早前"沉默 10 秒被挂"实为本地 5 分钟静音看门狗：无事件则转写恒空、被判整通没人说话而到点挂断。GptLiveCall 空闲 tick 加保险：Haru 一条事件都没收到时不做静音判定。
- 曾同 label 多开 negotiated 0–4 想接住事件：回归（Dart 回调全哑、模型几分钟后停答），已回退单 id=4；协议注释标明同 label 多开禁止。
- 保留诊断日志与 6 秒 ready 兜底；"聊两三分钟模型停答"待后台全量 logcat 录制复测，区分服务端停流与客户端断链。
- 全量 logcat + 10 秒链路采样定案：停答时上行包与麦克风电平正常、ICE rtt 65–95ms，下行包数归零约 45 秒后服务端拆链 → hosted 服务端停发/中断，非客户端接入或网络问题；切后台后麦克风未被静音（REC 电平正常），后台关联属巧合。
- 新增下行静默看门狗：上行在发且下行连续 3 个采样（30 秒）0 包 → 报"服务端停止发送音频"收尾，不再干等 ICE 自断；analyze 0、守护测试过、构建覆盖安装真机。
- 语言改会话级钉死：`HaruLiveProtocol.callLanguage='en'` 试用英语，角色卡换官方 en 模板（lead/字段头/情境英文化，含催睡段）；zh 卡去掉"跟随用户换语言"改为本次只用中文。开源实现语言只体现在卡模板、hosted 另有 language 参数，均不支持对话中自由切换。16 项 Haru 单测过、构建覆盖安装真机；经用户授权提交（仅 Haru 相关路径）。
- 验证：改动路径 `flutter analyze` 无问题（退出码 0）；守护测试 3 项过；回退版构建覆盖安装 SM-S9110 并拉起。

---

## 2026-12-09 安装含 Haru hosted 接入的构建
- 用 `scripts/install_hereiam_v3.ps1` 构建并覆盖安装到 SM-S9110：`hereIAmV3` debug，versionCode 113 / 1.0.30，APK SHA-256 `840772A65AD784303420417E6A3B338A50C8F98439BB180893378133A970E1A9`，App 已拉起。
- 守护测试 3 项通过；Gradle 206.8s，只报既有 NDK/KGP 警告。Haru 真机接通仍未验证：需要先在设置里填 Key、选/录参考音频。

---

## 2026-12-09 按 hosted 官方文档校准 Haru 接入（Realtime multipart + REST 挂断）
- 用户贴出官方 Endpoints 与 Character/voice 文档：base 改 `https://api.higurashi.ai/v1`（Bearer）。呼叫走 Realtime 路 `POST /v1/realtime/calls`：multipart 四 part（sdp、session、reference_audio、reference_card，音频在 session 后、文本 part 无文件名），201 body 是 answer SDP、Location 头给呼叫 id；挂断改 `POST .../hangup`（204/404/503 都视为已结束），不再发开源服务端的 session.end。
- 参考音频硬要求 WAV 单声道 24kHz 16-bit：新增 `haru_reference_audio.dart` 纯 Dart 归一（PCM/float 解码→混单声道→线性重采样→超长按尾部裁）；设置页选择器限 wav，新增「录一段」用 record 直录合规 WAV（24kHz 单声道、180 秒自动停）。
- 通话前先 `POST /realtime/reference-audio-limits` 拿时长/体积/人设字数上限，角色卡按 persona_max_chars 裁剪；自检改 `GET /realtime/defaults`（验密钥和租户权限，不建呼叫不占额度）。
- session 只发 instructions（中文角色卡）+ language=zh，model 省略用平台默认；带 reference_audio 时不发 voice/character（文档 Constraints）。Live 路与租户角色/音色库不实现：随呼叫克隆用不到。
- 验证：改动路径 `flutter analyze` 无问题（退出码 0）；15 项 Haru 单测（含 multipart 结构、Location 解析、WAV 归一）+ 21 项回归全过（退出码 0）。events 通道仍沿用开源 negotiated id=4 约定（hosted 文档未另述），待真机验证；未构建安装。

---

## 2026-12-09 全双工通话接入 Haru-122B（higurashi hosted beta）
- 新增第四个全双工模型 Haru 122B（`haru-122b-a10b-preview`）。本地 4090 跑 122B 已证实不可实时（cuBLAS 回退 64.6s/帧），改走官方 hosted API。
- 传输选 WebRTC 而非官方 WebSocket：WS 路要 Ogg/Opus 封装和原生 Opus 库，WebRTC 让已有的 flutter_webrtc 原生编解码，零新增依赖。信令按开源服务端：上传参考音频 → 建会话 → offer/answer，events 通道（negotiated id=4）收 session.ready/text/error/session.done。
- 新增 `haru_live_protocol.dart`（REST+信令+事件解析）与 `haru_duplex_call.dart`（通话引擎，回调面与 PcmDuplexCall 一致）；GptLiveCall 增加 haru 分支，静音/扬声器/释放/空闲挂断共用原有收尾。
- 人设渲染成官方中文角色卡（lead+字段头，≤4000 字），通话规则和催睡「先开口」收进【情境】；Haru 只回模型文本、没有用户转写，也不接受文本插话，转写按 2 秒静默切轮。
- 设置页加 Haru 密钥（可空，兼容自建无鉴权）、服务地址（默认 platform.higurashi.ai）、参考音频选择（file_picker，3 秒–3 分钟单人，通话前上传，音色靠它克隆）；「测试连接」走 GET /api/ready，不建会话不占额度。
- 验证：改动路径 `flutter analyze` 无问题（退出码 0）；新增 9 项 Haru 单测 + live_voice 既有 21 项回归全过（退出码 0）。hosted 平台真实鉴权/协议未确认（文档在登录后的控制台），按开源协议+可配置地址/Bearer 实现；未构建安装，真机未验证。

---

## 2026-12-08 连接自检认出 HTTP 402（计费/配额）并读出服务端拒绝原因
- 手机上「测试连接」返回 `HTTP status code 402`：握手已经到达服务端，是服务端在计费/配额层拒绝，不是网络或参数问题。
- 自检改为按 HTTP 状态码精确分类：402 归「账户余额或额度不足」（新 stage `billing`），401/403 密钥、400/404/429 被拒、5xx 服务端；不再靠文本里含不含数字去猜。
- 握手被状态码拒绝时，用同一地址和密钥再发一次普通 HTTP 请求，把服务端响应体（截到 300 字）附在原因后面；不带会话动作，不建立会话，不触发按连接时长计费，读不到就跳过。
- 真实通话路径共用同一套说法，402 也会显示中文原因。
- 验证：`flutter analyze lib/data/services/live_voice test/data/services/live_voice` 无问题（退出码 0）；live_voice / gpt_live 59 项单测通过，含 4 项新的状态码分类测试。未重新构建安装，手机上仍是 12-08 那一版。

---

## 2026-12-08 安装含全双工改动的构建
- 用专用脚本 `scripts/install_hereiam_v3.ps1` 构建并覆盖安装到 SM S9110：`hereIAmV3` debug，versionCode 113 / 1.0.30，APK SHA-256 `05507FCFF07B1B7C098275D67A128B544198074A3B698CF772E1686B9288B0D7`，App 已拉起。
- 构建前关键修复守护测试通过；Gradle 只报既有的 NDK 版本和 KGP 迁移警告，不影响构建。Gemini / MOSS 接通仍未验证。

---

## 2026-12-07 全双工设置页：修窄屏溢出、加连接自检和 Gemini 音色
- 设置页四个下拉（模型、引擎、GPT-Live 声音、后台助手）改成占满可用宽度并省略超长文字。320dp + 1.5 倍字号下复现出「RenderFlex overflowed by 150 pixels」，修复后不再溢出。
- 同一处写法顺手修到另外四个设置页：模型服务（类型下拉）、模型配置编辑、图像生成、位置上下文；Agent 模型分配和任务模型分配本来就有宽度约束，只确认未改。
- 全双工通话新增「测试连接」：用输入框里还没保存的密钥只做握手，不占麦克风；MOSS 走 attach_session → session.update，Gemini 走 setup，失败按域名/密钥/参数/超时给中文原因。
- Gemini Live 4 增加音色选择：现拉 Google 预置音色列表（`GET /v1beta/voices?type=prebuilt`），选中写进 `generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName`；MOSS 上游不接受音色参数，页面写明原因。
- 没接通就失败的通话现在也会写进「上次通话」，之前这类尝试不留痕迹。
- PcmDuplexCall 接不通时自己收干净音频会话和连接，底层异常统一翻成中文。
- 验证：改动路径 `flutter analyze` 无问题；live_voice / gpt_live 55 项单测与设置页布局测试通过。Gemini / MOSS 真机接通仍未验证。

---

## 2026-12-07 全双工通话可换 GPT-Live 1.1 / Gemini Live 4 / MOSS Live
- 设置 → 语音播放里增加全双工模型。默认 GPT-Live 1.1（`gpt-live-1.1`；`gpt-live-1` 将于 2027-06-01 停用，会话接口不变）。另可切 Gemini Live 4（`gemini-4-live`）和 MOSS Live（`moss-live-1.0`），密钥分开存。
- 林埃身份仍用聊天那一份。GPT-Live 把身份和通话规则合成 `instructions`；Gemini 写进 `systemInstruction`，最近聊天单独作为对话轮次；MOSS 只把身份放进 `persona.prompt`，规则放进 `instructions`，不传音色。
- Gemini / MOSS 走 WebSocket PCM，还没在真机上打通过。手机上的包仍是 11-08 那次安装，这次改动也还没构建。

---

## 2026-11-22 M2 周/月摘要与 GPT-Live 客户端工具委托（#124、#125）
- #124（时间金字塔 M2）：`tools/life_digest/` 新增周摘要（`weeks/YYYY-Www.json`，周一 05:00 汇总上周日定稿，支持补跑）与月摘要（`months/YYYY-MM.json`，每月 1 日 05:30 汇总）；`tools/i_remote_mcp/life_digest.mjs` 的 `life_digest` 扩展 `period=day|week|month` 查询，开场快照在 600 字预算内附带近期周主线；候选 server 哈希更新为 `e03998c9`。Node 套件 350 通过、0 失败，CI 全绿。待部署到备用机生产。
- #125（GPT-Live 客户端委托接工具）：支持 `delegation: {type: "client"}`，通话中接住 `session.delegation.created` 后由手机端 `GptLiveClientDelegate` 复用 App 聊天模型调用只读工具（`i_query` 10 项 + COROS），经 `session.commentary.append` 喂回语音转述；设置默认改为「手机端助手」（保留 OpenAI Responses 联网与不委托）；顺手修复 #119 中 `i_mcp_query_tool.dart` 缺失 `parameterMode: ToolParameterMode.object` 的问题。定向单测 57/57 通过，CI 全绿。

---

## 2026-11-21 合并收尾与状态补记（#119、#123 及 11-14 批次）
- #123 已合并：从 `pubspec.yaml` 移除 5 个未用直接依赖（`cupertino_icons`、`fl_chart`、`google_generative_ai`、`photo_view`、`timezone`；`pubspec.lock` 清除 4 个无用包、2 个转为传递依赖，其余版本零变动），将 `scripts/verify_critical_fixes.ps1` 的 3 项关键修复检查迁为正式测试 `test/guards/critical_fixes_test.dart` 并删除旧脚本，CI 与 `scripts/install_hereiam_v3.ps1` 及相关文档同步更新。
- #119 已合并：补齐 `shouldClearIMcpAuthorizationAfterRefreshError` 刷新失败保留策略单测（8/8 通过）与状态文档措辞修正；`v3-lab` 与现役生产任务 `HereIAm-iCoreSchema6-app-mcp-20261110`（`0a58eb1b`）重新对齐。
- 补记 11-14 已合并但未记入 DEVLOG 的 PR：
  - #120：移除上游 DiceBear 卡通头像，统一改用本地暖色圆形首字占位，通话页头像/背景淡入，启动异步清理旧 `avatar_*.svg` 缓存。
  - #121：GPT-Live 通话新增 Responses 后台委托（默认 `gpt-5.6-luna`，带 `web_search`，设置可选“不委托”）。
  - #122：新增云端助手读写飞书通用方案文档（`docs/reference/FEISHU_CLOUD_ASSISTANT_GUIDE.md`，dot 试点达标）。
  - #105：CAM1 床头哨兵按需看一眼（`tools/i_remote_mcp/camera.mjs` + 哨兵端 + ESP32 云台固件）已合入源码，尚未接入 MCP server/候选补丁链，生产不受影响；后续接入留待 CAM2 与硬件实测。
- 待：OpenAI API 额度恢复并从最新 `v3-lab` 重装手机 App 后，集中真机验收 #119/#120/#121 及此前积压改动。

---

## 2026-11-10 A1：App 内聊天接 i MCP 只读工具（PR #119）
- i MCP 新增只读前端 `here_i_am_app`：精确回调 `http://127.0.0.1:47859/hereiam/i-mcp/callback`，开关 `I_REMOTE_MCP_APP_ENABLED`（默认开），令牌只签 `i.read`，不加载凭据、不配对、不改策略。工具表仅 10 个只读工具：notes_recent/search/read、life_digest、study_today/source/progress、heart_rate、food_day、expense_day；无 i_chat_turn 等写入/聊天工具（App 自己就是时间线）。
- 候选构建器在 NOTES 之后加 `APP_PATCHES`；server `0a58eb1b`、oauth `358f9fe6`、diagnostics `1aab8df7`。脚本轮 `tools/relay_scripts/app_mcp/a1-deploy.ps1` 从 n2-notes 切到 `HereIAm-iCoreSchema6-app-mcp-20261110`，停服 68 秒，n2-notes 停用保留；云端复核 Claude 端 notes_recent 正常。
- App：`IMcpService`（独立 `i_mcp` 令牌文件，401 续期一次；断网/5xx 刷新失败保留令牌，仅 400/401/invalid_grant 清除）、设置页「林埃数据（i MCP）」连接页（粘贴地址+口令，WebView 拦截回调）、林埃工具 `i_query`（客户端白名单、20000 字截断）及提示词小节。
- 待：从本分支装 App，连接一次后在聊天里问日记验收。GPT-Live 通话接工具另做。

---

## 2026-11-10 排查第二轮：按待审清单处理未评论的项

- 设计稿素材（两张主题图、开屏 gif、玻璃纹理原图等 5 个文件）从 `assets/images/` 移到 `docs/design/assets/`，不再打进 App；删除 3 个没有引用的图标。`pubspec.yaml` 的 branding 资源只保留实际加载的一张 logo。README 和设计原型里的路径同步修改。
- CI 新增 `icore-windows` 作业，在 windows-latest 上跑 shortcut_mail_relay 测试（25 项，此前不在任何 CI 里）。另外三组 Windows 测试试过后仍不进 CI：runtime_pin 要求固定路径下某一个确切版本的 Node；runtime_upgrade/r3 要求新建目录的所有者是当前用户，托管 runner 以管理员运行时所有者是管理员组；migration_m3/supervision 有一项给 PowerShell 启动只留 5 秒，托管 runner 超时。
- 删除旧版重复的 `shared_life_memory_tools.dart` 及其测试（现役的 `LifeMemoryQuery` 在 `character_tools_factory.dart`）。白板、工作台、Dev Agent bridge 按用户意见保持暂停，不删。
- 删除上游 Memex 遗留的 GitHub 配置：PR 规则预检工作流与脚本、issue 模板、labels.yml、i18n issue 正文；PR 模板改成本项目实际使用的四段。`.gitignore` 去掉与事实不符的 keystore 例外，`.claude/skills/` 不再被忽略。
- 补记下面 11-08 至 11-10 几个已合并但没写 DEVLOG 的 PR。

---

## 2026-11-10 全项目排查：补 CI 覆盖、删死代码、更新状态文档

- CI：`bridge-node` 作业补上此前从未在 CI 运行的测试：i_core 领域存储 / 服务端 / 活动等 21 个平台无关测试文件（373 项）、`tools/relay_scripts/life_digest_update`、PR 规则检查与 linai_tts 的 Python 测试（38 项）。需要 Windows 的 i_core 测试（shortcut_mail_relay、migration_m3/supervision、runtime_upgrade/r3、runtime_pin）仍不在任何 CI 里。
- 删除 77 个不可达的 Dart 文件（约 2.3 万行，旧 Memex 卡片模板、旧设置页等）：从 5 个入口和全部测试出发按 import / export / part 都到不了，条件导入的 `_web` 文件保留。删除后导入图无缺失目标。
- 删除 `wear/`（只剩生成文件和 gradle wrapper 的残片）和一次性脚本 `scripts/merge_w6.sh`（所指分支早已合并）。
- 文档：`I_PROJECT_STATE.md` 的生产、最近完成、进行中更新到 11-10（原先停在 10-24，现役任务写的还是 n2-food）；总指挥交接文档开头加 11-10 更新（分工、relay、脚本轮）；阅读指南去掉已删除的 Dev Room / 本机网关入口。
- 本环境装不了 Flutter，Dart 侧靠 CI 的全量测试和 Windows 构建验证。未处理、需要用户决定的项目列在 PR 说明里。

---

## 2026-11-10 补记：11-08 至 11-10 已合并的 PR

- #110 清理 A：删除模型用量、异步任务页、自定义 Agent、Skills（29 个文件，约 6400 行）。
- #114 清理 B：删除 Dev Room 与项目记忆（59 个文件，约 1 万行）。#115 随后移除电脑端 Dev Room bridge 的自启并停用。
- #111 GPT-Live 通话页界面美化；#113 通话入口合并，GPT-Live 静音自动挂断。两者合并时的冲突按“结束卡片 2 秒后用路由安全方式退出”处理。
- #116 修复晨间摘要把历史待办当作今日安排；#117 用脚本轮部署该修复并重生成当天摘要。

---

## 2026-11-08 GPT-Live 挂断后返回通话前页面
- 修复服务端结束后 maybePop 被旧 PopScope 状态拦截、停在“已挂断”的问题。
- 终态统一在下一帧退出；手动挂断先等待收尾，接通后连接失败也自动退出，连接前错误保留提示。
- 分开挂断中与离页标记，重复通知/操作只退出一次；被其他页面覆盖时只移除通话路由。
- 验证：旧逻辑的服务端结束场景复现失败；修复后 6 项 widget 回归与 16 项既有协议测试共 22 项通过；相关 Dart 静态分析无问题。
- 与远端 88b60b71（含 #109/#110）整合后，22 项专项测试与静态分析再次通过；通话页源码与已安装候选一致。
- 修复与回归测试纳入 v3-lab，合并保留其他来源提交；正式本机工作区待同步。
- 已安装产物基于 426d95cb 加本修复（不含随后合入的 #110 设置清理）：hereIAmV3 debug 构建、覆盖安装与冷启动通过，手机 APK 哈希一致，原聊天数据库文件保留。
- APK SHA-256：`2fa96e4e3c9fa2fc5dfe774f13132a59bf0e3d2ca8b46acadc46ef64f3748cc0`（`build/app/outputs/flutter-apk/app-hereiamv3-debug.apk`）；真实通话返回页面待用户确认。
- 构建复用匹配的 47 项 Android 插件注册生成文件与原调试签名，使用独立缓存和现有网络代理；未改依赖约束或签名身份。

---

## 2026-11-08 N2：飞书笔记接进 i MCP

- 接 N1 的家里副本。新增三个只读工具 `notes_recent`、`notes_search`、`notes_read`（模块 `tools/i_remote_mcp/notes_tools.mjs` 已随 #101 进 v3-lab），Claude、ChatGPT、Gemini、Antigravity 可用，Sesame 不开放。i_context 不加笔记段，近况交给日摘要 M1。
- 候选构建器在 EXPENSE 之后加 `NOTES_PATCHES`，legacy server 原样内嵌 notes_tools；MCP 状态目录有 `notes.json`（`notes-config-v1`）才开放。notes_tools 里 JSON-schema 的结尾锚点改成 `NOTES_END` 常量（构建器不允许内嵌源码里出现 String.replace 的替换模式）。server 候选哈希 `4b1014e0`（叠在 E3 记账 63acb514 之上），云端测试全部通过。
- 部署脚本轮 `tools/relay_scripts/notes/n2-deploy.ps1`：只换 MCP 候选，从 e3-expense 切到 n2-notes-20261108，失败退回。合同见 docs/development/handoffs/RELAY_20261108_n2-notes-mcp.md。

## 2026-11-08 E3：记账上线（换 Core 包 + MCP 候选）
- 部署 PR #106，脚本 tools/relay_scripts/expense/（e3-inspect 只读、e3-deploy 部署），按 N2 顺序从现役 m1-digest 切换。
- 新 Core 包 release-78e11df7（manifest ded493e5，v3-lab #98 合并点，只差 personal_data_domains.mjs、runtime_child.mjs）；本机 git.exe 都是硬链接，包 CLI 拒收，脚本按 prepareRelease 原样自建（逐字节一致）后用 verifyRelease 核对。
- 现役任务 HereIAm-iCoreSchema6-e3-expense-20261108（server 63acb514），停服 93 秒；Core 启动回执 expense provisioned（writer、phone 原地扩权限，未发新令牌）。旧 m1-digest 停用保留。
- 待：从 v3-lab 重装 App 验证账本投影。

## 2026-11-07 E1/E2：其他 AI 端记账（expense_log）

- 用户 11-07 让继续做记账 MCP（方案见 11-06 记账审查文档）。第一版只记支出。
- Core：新增 `expense_entries` 领域（hooks `expense-v1`）。不发新凭证：饮食开通过的 Core 启动时、或饮食开通后，自动注册该领域，并给饮食的 MCP 写入主体和手机读取主体原地加上 expense 权限，token 不轮换。回执写 `expense-receipt-N.json`。
- MCP：新增自包含 `tools/i_remote_mcp/expense_tools.mjs`（expense_log 增改撤、expense_day 当天合计，北京时间自然日）。生产候选 `EXPENSE_PATCHES` 原样内嵌，stateDir 同时有 `expense.json`（`{"format":"expense-v1"}`）和 `core-food.json` 才开放；Claude、ChatGPT、Gemini、Antigravity 可用，Sesame 不开放。server 候选哈希 `63acb514`（叠在 M1 日摘要 bde3ff9f 之上）。主线 server 未接（生产只跑候选）。
- App：饮食连接顺带挂 `expense_entries`（同一凭证、同一 transport，失败不影响饮食状态）；每次前台同步后投影进共同账本（expense 行，id 由 Core 记录 id 生成，characterId `system:core_expense:<端>`，不参与去重）。只在 Core 版本号变了才重写，用户在 App 里改/删的行会保留；撤销或删除的记录会移除对应行。
- 还没有部署：需要换 Core 包、换 MCP 候选并写 expense.json（脚本轮），之后重装 App。

## 2026-11-07 笔记副本加 19:20 同步；N2 读笔记模块

- 日摘要白天版定在 19:30（M1），给 `FeishuNotes-Mirror` 加每天 19:20 触发器，脚本轮 `tools/relay_scripts/notes/n1-add-1920.ps1`。合同见 docs/development/handoffs/RELAY_20261107_notes-1920-sync.md。
- 新增 `tools/i_remote_mcp/notes_tools.mjs`：notes_recent / notes_search / notes_read 三个只读工具，以及给家里任务直接用的 notesByDate（日界 Asia/Shanghai 04:00）和 notesContextLines（i_context 用，约 200 字，只列标题）。还没接进 MCP 候选，要等 #91、#93 合并后再接。

## 2026-11-07 M6：退役本机连续性网关（i bootstrap）

- 记忆重构 M6。用户电脑上 9 个文件里的残留已经清掉（11-07，经脚本轮，PR #97 已关闭）：Codex、Claude Code、Hermes、OpenCode 里的本机 `i` MCP 条目，`i-continuity` 指导块，Codex 的 `i-realtime-voice` 语音块，以及 Claude 的 `mcp__i__i_bootstrap` 权限。改前的原文件都在本机做了备份。远端 i、思源/FlexNote、`~/.i` 没动。
- 仓库：删掉 `tools/i_continuity_gateway/` 下的网关服务、安装器、指导文本、语音上下文、多设备同步、探针和注册脚本，同时去掉 AGENTS.md 里的 i_bootstrap 规则。保留 `identity.default.json`（远端 MCP 的默认身份）和账本/注册表模块（DevRoom 项目记忆收尾还在用，随 M5 删）。相关文档已标成退役。

## 2026-11-07 N1 家里安装脚本轮

- 用户 11-07 完成 `drive:drive:readonly` 授权。新增脚本轮 `tools/relay_scripts/notes/n1-install.ps1`：核对家里同步文件是已知版本，备份后装 cli.mjs 和 notes_mirror.mjs、config 加 notes.folders，试跑一次，再注册 Interactive 计划任务 `FeishuNotes-Mirror`（每 30 分钟，:10/:40，wscript 隐藏窗口，日志在工具目录 logs）。合同见 docs/development/handoffs/RELAY_20261107_n1-notes-install.md。
- notes_mirror 加 `--max-minutes`（默认 20）：第一次文档多时超出预算的记为 deferred，下次接着拉，避免被任务时限杀掉而写不出 index.json。

## 2026-11-05 HR1：臂带实时心率进 i MCP

- 用户 11-05 同意 HR1（合同 docs/development/handoffs/RELAY_20261105_hr1-heart-rate-mcp.md）：戴着臂带时手机把心率实时推到家里电脑，Claude、ChatGPT、Antigravity、Sesame 都能用 `heart_rate` 按需读（now / range / night），Gemini 不开放。
- MCP：新增 `tools/i_remote_mcp/heart_rate.mjs`。监听只绑 127.0.0.1:47866，只经 `tailscale serve --https=8447` 访问，靠 `Tailscale-User-Login` 名单鉴权，手机不存 token。逐秒数据只在内存里留最近 15 分钟；每分钟汇总写进状态目录 `heart_rate/`，保留 14 天。只有状态目录里有 `heart_rate.json` 时才启用。候选构建器在 STUDY 之后加了 `HEART_RATE_PATCHES`，legacy server 原样内嵌 heart_rate.mjs，server 候选哈希改为 `77a8dd30`，云端 233/233 通过。
- App：前台服务新增上传器，每 5 秒批量推送一次；队列最多攒 10 分钟，失败按 5 秒到 60 秒退避，只上传时间和 bpm。地址从 Core 同步地址推出（同一台电脑的 8447 端口），设置页可以手动覆盖或关闭。Kotlin 纯逻辑 8 项单测和 Dart 28 项测试在云端通过。
- 部署（11-05，#91）：第 1 轮只读检查通过；第 2 轮切到新任务 hr1-heart-20261105（server 77a8dd30），停服 65 秒，8447 经 tailnet health 200。原分支被本机旧 #56 工作树占用，所以从 #89 改到 #91。
- 装 App：#91 的安装轮撤回，HR1 合进 GPT-Live 装机分支（#86），一次装好两边改动（新版安装脚本会修复 pub 缓存里残缺的 jni 包）。
- 验收（11-07）：用户戴臂带，云端 Claude 调 `heart_rate` now 拿到 live=true、距今 1 秒的读数，range 返回逐分钟曲线（每分钟约 60 个样本）。

## 2026-11-05 N1：飞书笔记副本（日记、工作文档给 i MCP 用）

- 用户 11-05 要让飞书里的日记和工作文档成为助手能自己调用的上下文，选了“副本 + i MCP 工具”方案（不排除任何内容，副本要增量、同一篇只保留一份）。这是第一步，只负责把文档拉到本机。
- 新增 `tools/feishu_tutor/sync/notes_mirror.mjs`：只读列出配置的顶层文件夹（含子文件夹）的 docx，按 token 一篇一个文件，比对修改时间增量拉取，改过的原地覆盖，飞书删了本地也删；列表全部成功才写，某文件夹突然 0 篇时报错不删。白名单加只读的 `drive files list`（`folder_list`）。与 feishu_sync 共用登录，sync 锁存在时跳过。
- 还没装到家里：需要用户补一次 `drive:drive:readonly` 授权，再用脚本轮注册每 30 分钟的计划任务。N2（i MCP 的 notes 工具和 i_context 近况）另开。

## 2026-11-04 ST1 部署完成
- #88 第 5 轮切到新任务 st1-study（server a0bd0491），云端已能调用 study_today / study_source / study_progress / study_result。第 1–3 轮失败的经过和根因（强制收尾后，就绪等待把崩溃恢复期间的临时标记当成失败）见 docs/development/handoffs/RELAY_20261103_st1-deploy.md。

## 2026-11-03 ST1：远程 MCP 加学习工具

- 用户 11-03 批准 ST1 合同（docs/development/handoffs/RELAY_20261102_st1-study-mcp-tools.md）。这一轮让 Claude 和 ChatGPT 能直接读今天的学习单、笔记和学习进度，练完把【学习结果】写回学习目录的 inbox。
- 新增 `tools/i_remote_mcp/study_tools.mjs`，提供 study_today、study_source、study_progress（只读）和 study_result（只在 inbox 新建文件）。只有 MCP 状态目录里有 `study.json` 时才加载；Gemini、Antigravity、Sesame 不开放。
- 候选构建器在 FOOD 之后加了 `STUDY_PATCHES`，legacy server 原样内嵌 study_tools.mjs。server 候选哈希改为 `a0bd0491`，其余文件不变。云端 223/223 通过。
- 还没有部署。合并后另写部署脚本轮：生成候选、写 study.json、按 N2 流程切换任务。

## 2026-11-01 学习导师：三科学习单与 ChatGPT 练习链接

- 用户要把每日学习扩到日语、英语、数据分析三科，每天 1.5–2 小时，先建框架再练习，练习用 ChatGPT 智能 UI 的互动题。方案（Claude Doc）用户已认可。
- 新增 `tools/feishu_tutor/examples/subjects-three.md`：三科的学习日、每日上限、目标（日语 2027-07 N2、2027-12 N1；英语冲雅思 8；数据分析服务运营/产品工作和 2027-02 春招）、阶段和路线。
- STUDY_AGENTS：学习单按科目分节、各科分别按上限挑点；“路线驱动建点”允许定时运行为当天选中的路线点直接建账本行（每科每天不超过新学上限）；每科写练习提示词并用新的 `study/practice_link.mjs` 生成 `chatgpt.com/?q=` 链接，失败就退回提示词引用块。
- 同步脚本、白名单和三张表结构都没改；新科目只需在飞书“科目”字段加选项、config 的 subjects 加名字。合成测试 80 过 9 跳过（新增 3 项链接测试）。

## 2026-10-31 N2 食物上线（生产）

- 第 1 步（只准备、不停服）：从 v3-lab `42ecf688` 打新 Core 包（manifest `9897fb41`，相对现役只改 4 个库存文件）、N2b MCP 候选（server `f42f291f`）、换包配置与 fixed prepare XML，零写入预检通过。
- 第 2 步：先用 Claude 写的脚本让 Codex 运行，后改走脚本轮（PR #71、#73，`mode=write`，用户点 👍）。期间修了两处维护工具：
  - #69：现役链经多次 C1 后，源任务 XML 是计划任务自己导出的格式（RegistrationInfo、默认值、Enabled=false、登录触发器用户写成账户名），换包绑定校验只认模板原文。改为只在源端接受这种导出，其余叶子必须完全一致；目标端仍逐字节比对。
  - #71：一条 22 天前被强杀、没有退出回执的旧会话记录，其 PID 被 session 0 的 svchost 复用，`OpenProcess` 被拒，活会话定位整体抛错（挡住 close-input、switch、provision）。改为“拒绝访问且进程快照显示属于其他会话”时视为失效。
- 10-31 15:17 起按 D1b 顺序执行：关闭会话 → 停用 d2b 任务 → 批准换包计划 → 离线换包 → 登记 P（`HereIAm-iCoreSchema6-n2-pkg-20261031`）→ C1 切 N2b 候选到 P′（`HereIAm-iCoreSchema6-n2-food-20261031`）→ 切换 → 开通食物领域（writer、phone 令牌）并把 MCP 食物凭据经内存管道写入 → 重启一次。停服约 97 秒 + 35 秒。
- 云端核对：i MCP 在线，出现 `food_log`、`food_day`；`food_day` 读今日返回空列表与零累计。
- 坑：watcher 按评论时间只处理最早一条未完成指令，未批准的旧 write 轮会堵住后面；watcher 不清理已关闭 PR 的 worktree，复用分支前要先删（用不带 --force 的 `git worktree remove`）。
- 剩余：三端真人验收食物记录；手机 App 重建安装后自动领取 phone 令牌，看饮食页。

## 2026-10-25 D2b 部署与 Sesame 验收

- 从 v3-lab `129ec194`（#64 合并，含 #62 的 N2a 源码，Core 未换）生成候选，六文件哈希与审核一致（server `12fc40a9`、oauth `e2c88aca`、diagnostics `5303ef6d`、writeback `a7a6f95d`，mcp、i_memory_read 不变），切换到 `HereIAm-iCoreSchema6-d2b-mcp-20261025-129ec194`（中断上限约 45 秒，d2a 任务停用保留）。
- 坑 1：用 Set-Acl 复制对照候选的 ACL，报缺 `SeSecurityPrivilege`（连审计规则 SACL 一起写）。改用 `GetAccessControl('Access')` 加 `SetAccessControl` 只写 DACL 后规则到位，但子目录仍未受保护；写入前再调用 `SetAccessRuleProtection($true, $false)` 才通过。
- 坑 2：读取策略第一次用 PowerShell 5.1 序列化写回，JSON 被写坏（膨胀到上万行）。按字节恢复备份后，改用 node 解析、只改 `auto_share_origins` 加 `sesame`、自检后写回。以后改生产 JSON 一律用 node。
- `pair-core --frontend sesame` 配对成功。Sesame 添加 `/mcp`：`/register` 201（`callback_class: sesame`）、`/authorize`、`/token` 200，之后 MCP 请求 200；Sesame 接受 `token_endpoint_auth_method: none` 加 PKCE。
- 用户真人验收：Sesame 里 `i_context`、`i_chat_turn` 正常，手机 App 能看到这条记录（显示 “Sesame” 要等 App 重建）。

## 2026-10-25 D2a 部署；D2b：接入 Sesame 前端（PR #64）

- D2a（#55）部署：从 v3-lab `84980161` 生成候选，切换到 `HereIAm-iCoreSchema6-d2a-mcp-20261024-84980161`（中断上限约 41 秒，d4 任务停用保留）。第一次登记报 `protected_root_required`：候选根目录是受保护的，但 `runtime` 及其两个子目录继承了父目录 ACL；照 D4 候选对应目录的 ACL 补上后通过。部署提示词已改为逐级保护子目录。
- 用户在 Sesame 重新添加 `/mcp` 后，诊断记录 `callback_shapes: ['https://sesameai.app/api/oauth/external-mcp/callback']`（主机名由用户确认），`ua_family: python-httpx`。
- D2b 合同 docs/development/handoffs/RELAY_20261025_d2b-sesame-frontend.md，照搬 D4：精确回调、`sesame` 身份、开关 `I_REMOTE_MCP_SESAME_ENABLED`（未设即开）、独立凭据、工具集与 Antigravity 相同、App 来源标签“Sesame”，构建器 `SESAME_PATCHES` 排在 SESAME_PROBE 与 FOOD 之间。
- 第 1 轮（d16b5ed）实现完整，但 3 项旧测试把 `sesame` 当作“未知前端”夹具，现在它成了已知前端，这几项失败。Claude 把夹具名改成 `unknown_frontend`，并在 callback_shape 测试的分类表里加上 sesame。云端 263/263；候选 6 个文件、`changed_files: 5`。
- 风险：本服务只签发 `token_endpoint_auth_method: none` 并要求 PKCE；Sesame 是服务端发起 OAuth，能否接受要到验收时才知道。

## 2026-10-24 S1：床头哨兵 App（PR #58）

- 催睡来电改走摄像头方案：闲置小米手机放在床头，本机判断用户是否还醒着，醒着就通过 ntfy 推送到三星，三星“模式与例程”再拉起 Sesame（Call Charlie）。用户白天实拍两张，屏幕冷光和睁眼、闭眼都看得清。
- 合同 docs/development/handoffs/RELAY_20261024_s1-bed-watch-camera.md。新增独立工程 `tools/bed_watch_android/`（Kotlin，CameraX + bundled ML Kit）：每 60 秒分析一帧，最近 4 帧里有 3 帧醒着就推送一次，之后冷却 10 分钟；可开“今晚放行”。图像不写盘、不上传，日志只记 7 个数字字段。
- relay 4 轮。前 3 轮被拦下，都是环境或平台问题，每次都改了合同：协议规定 relay 里不能构建 APK，改成只跑 JVM 单测；PATH 上没有 gradle，改用本机缓存的 Gradle 8.14；缺 java，只在当前进程里把 JAVA_HOME 指向 Android Studio 的 JBR；Android 15 不允许开机直接启动相机前台服务，改成开机只发一条“点一下恢复监测”的通知。第 4 轮交付了 22 个文件。
- 本机联网编译第一次失败：预览页里的字段名 `overlay` 和 ViewGroup 的 `overlay` 属性重名，被后者遮蔽，Claude 改名为 `readout`（181e2d0）。云端用 Robolectric 提供的框架 jar 复现了这个错误，修复后编译通过。用户本机随后 `testDebugUnitTest assembleDebug` 成功，36/36，debug APK 约 48 MB，未安装。
- 已知限制：在监测窗口里相机一直开着，只是每 60 秒取一帧，整夜可能发热，真机试跑后再看要不要改成按次开相机。云端无法访问 Google Maven，CameraX 和 ML Kit 部分只能在用户本机编译。

## 2026-10-24 D2a：诊断记录未知 OAuth 回调形状（PR #55，探测 Sesame）

- 起因：催睡来电方案（Here I Am 判断没睡 → 三星例程拉起 Sesame）要让 Sesame 经 i MCP 拿上下文。用户在 Sesame 添加 `/mcp`，现役日志显示 Sesame（python-httpx）走标准 DCR，但 `/register` 400、`callback_class: other`。Sesame 没有公开回调地址。
- 合同 docs/development/handoffs/RELAY_20261024_d2a-sesame-callback-probe.md，经 relay 由 Codex 实现（2 轮）。`diagnostics.mjs` 新增 `callbackShape`：只记协议、主机、端口与路径段形状，非单词段记 `{长度}`，query/fragment 只记占位；仅 `other` 类注册写 `callback_shapes`。注册、白名单、OAuth 行为不变。
- 第 1 轮 blocked：Gemini 测试旧断言禁止日志出现未知回调的主机与路径；第 2 轮按新口径放开这一处，其余脱敏断言保留。
- 云端 245/245；候选六文件、改动 5 个，只有 diagnostics 结果变化。未部署。

## 2026-10-24 N1：食物记录源码（PR #59，默认关闭）

- 用户想在 Claude / ChatGPT / Antigravity 发食物照片或描述，由前端模型识图估算，写进 Here I Am。设计稿已和用户定完 10 点：照片不经服务端、不留存；数据源零操作（个人库、营养标签、菜谱拆解、USDA 兜底）；Gemini 不给。
- 发现个人数据中枢领域在生产上从未启用，所以 N1 只做源码。用户选“走数据中枢，食物作为首个上线领域”，上线另立 N2。
- 合同 docs/development/handoffs/RELAY_20261024_n1-food-log.md，3 轮（第 3 轮修 Flutter 新测试的 4 项失败）。第 1 轮 blocked：引擎要求 delete 为第 3 级 actor，前端写入用的是 `agent_inferred`；裁决不改 Core，撤销改为 patch `voided:true`。
- 新增 `tools/i_core/food_domains.mjs`（`food_entries` 领域，合计由 Core 校验）、MCP `food_log`/`food_day`（可选 `food` 配置块，独立令牌，本地 04:00 日界）、App 只读“饮食”今日页（生活空间新 tab）。构建器加只作用于 mainline 的补丁组，六文件候选与 `48bd91e` 逐字节一致。
- 云端复核：Node 全量 677 项，新增测试全过；11 项失败（PowerShell/SMTP、activity 并发计时）在 v3-lab 基线上同样存在。CI 全绿（`6e79b02`）。

## 2026-10-24 F1：飞书学习导师（PR #51）

- 先实测（用户本机，lark-cli 1.0.98）：个人或豆包账号下的自建应用授权被平台拦截（21001）。改在自建的免费团队租户里后，文档 Markdown 往返、多维表格增改、筛选、建视图都能做。计划任务调用 CLI 只有在 danger-full-access 下才能跑通（DPoP 在 restricted token 下报 20140）。结论写进 docs/reference/FEISHU_NOTES_RESEARCH_20261021.md 第 10 节。
- 用户决定：定时任务拆成两段，确定性同步脚本读写飞书，Codex 用 workspace-write 关网，只处理本地文件。
- 合同 docs/development/handoffs/RELAY_20261024_f1-feishu-tutor.md，经 relay 由 Codex 实现（2 轮）。新增 `tools/feishu_tutor/`：`feishu_sync.mjs` 只能拼出白名单里的 9 个 CLI 操作，拼不出 delete、config、auth；outbox 的 5 种动作先整批校验再写；按快照判断冲突，不覆盖手机上的改动；写入期间文件放在 inflight，不明确的写入留待人工核对。
- 第 2 轮安全返修：同步代码、配置和 runner 放进独立的工具目录，Codex 的可写目录只有学习目录（目录互相包含时拒绝运行，含 junction）；配置里不能把 CLI 设成脚本；残留锁报 stale。
- 三张表：账本（沿用 10 个字段）、练习记录（只增不改）、收件（手机和 Gemini 的错点手动加）。dot 改读写 `feishu-study`。现役 siyuan_tutor 未改。
- 云端 `node --test tools/feishu_tutor/sync/*.test.mjs` 71 项通过（另有 7 项 PS 用例在 Linux 上跳过；Codex 在 Windows 上 78/78）。未连真实飞书，未建计划任务，未迁移旧账本。

## 2026-10-24 #49 与 D4 部署到生产；重启导致停机一次；Antigravity 验收通过

- #49（Gemini 回调允许下划线）合并后按部署段 5 从 d1d3 任务登记并切换到 `HereIAm-iCoreSchema6-d3fix-mcp-20261023-084be21d`（工具副本、凭据、读取策略不变）。Gemini 随后能添加，但对话里工具调用不生效，疑似 Gemini 侧问题，未继续排查。
- D4（#50，Antigravity 前端）合并后按段 6 部署：v3-lab `48bd91e` 生成六文件候选（改动 5 个），update-mcp-source 从 d3fix 任务登记 `HereIAm-iCoreSchema6-d4-mcp-20261023-48bd91ed` 并切换（不加 NoRollback）；读取策略加入 antigravity（先备份），配对 antigravity，重启。两次中断约 39 秒、31 秒。d3fix 任务停用保留。
- 段 6 中途电脑重启：开机后现役 d3fix 会话以 0xC000013A 退出，线上服务停摆，直到手动 `Start-ScheduledTask` 拉起。这是注销/重启强杀的老问题 L，仍未修；重启或注销后要检查并手动拉起现役任务。
- 段 6 其他卡点：relay 有轮次在跑时部署前置检查报 `relay_round_in_progress`，等轮次结束后重跑；候选 `runtime` 目录 ACL 是继承来的，登记报 `protected_root_required`，照上一个候选目录的 ACL 设成受保护后通过。
- Antigravity 真人验收（10-24）：配置写在 `.gemini\config\mcp_config.json`，`mcp-remote` 授权成功；第一次“读不到上下文”是因为 Antigravity 没重载配置，仍在跑本机连续性网关。完全重启后 `i_context` 与 `i_chat_turn` 均成功。
- 同日用 v3-lab 重建 App（`install_hereiam_v3.ps1`，debug 包覆盖安装、保留数据），C1 来源标签真人验收通过；Gemini 工具调用问题用户决定不再跟进。
- 执行中的教训（已写进部署提示词）：Codex 临时脚本不要 dot-source 或 import 维护脚本（会清空 `-TaskName`，报 `task_name_required`）；新候选目录要受保护 ACL。

## 2026-10-23 D1+D3 部署到生产；Gemini 回调模式补下划线

- 部署（用户逐段同意，Codex 在本机执行）：工具副本换为 `<OUT>\tools-dddff0f1`；v3-lab `dddff0f` 生成六文件候选（改动 5 个），update-mcp-source 登记新任务 `HereIAm-iCoreSchema6-d1d3-mcp-20261023-dddff0f1`，switch-login-task 切换（不加 NoRollback，中断约 40 秒）；两种非法回调注册均 400。读取策略加入 gemini_web，配对 gemini_web，重启约 67 秒。Claude、ChatGPT 真人验收通过。
- Gemini 添加应用时提示“服务器拒绝了 Google 重定向网址”。实际回调为 `/r/user_bound_custom-mcp-<编号>-<主机名，点换成下划线>`，D3 的路径模式只允许字母、数字和连字符。本次把下划线加入模式（oauth.mjs 与候选构建器两侧补丁），去掉把下划线当作非法的旧断言，加实测形状的合成样例与注册测试。云端 231/231。
- 执行中的教训（已写进部署提示词）：Codex 的 shell 是 pwsh 7，调 5.1 必须用 `-File`；维护工具每步一行 JSON，要按行解析；不要自加观测器或包装函数。
- 待办：合并后重新生成候选，再走一次 update-mcp-source 与切换，然后 Gemini 真人验收。

## 2026-10-23 relay 飞书 / Bark 通知（PR #41，重做旧 #17）

- 旧 PR #17/#19/#23 经用户同意关闭：#17 写在 A4 之前，与 watcher 冲突，在本 PR 按合同 docs/development/handoffs/RELAY_20261023_relay-notify.md 重做；#19 分支保留，待 D1/D2 后拆分重做；#23 路线已被 R1/D1a/D1b 取代，不重做。
- 经 relay 由 Codex 实现（2 轮），云端审核，`node --test tools/agent_relay/` 105/105（含原有 67 项）。
- 新增 `relay_notify.mjs`（飞书机器人、可选 Bark；第 2 轮按用户决定由 PushPlus 改为飞书，各 10 秒超时，失败隔离）。watcher 在资格过滤前扫描全部接力 PR 的 `done` / `to-human`，watcher 的 failed 回帖也会提醒；顶层 `notified` 去重，全部通道失败最多重试 3 次；首次启用只记基线。
- token/key 从日志、回帖、Codex 提示词与 stdout 日志中脱敏。新增 `--test-notify`。
- 合并后由用户建飞书群机器人取 webhook（可选 Bark key），填本机 `.state/config.json`，运行 `--test-notify` 验证真实送达。

## 2026-10-23 D3：MCP 接入 Gemini 网页端 gemini_web（PR #44）

- 调研 docs/reference/GEMINI_REMOTE_MCP_RESEARCH_20261023.md：消费者版 Gemini 支持自定义应用（远程 MCP），限美国、英文、个人账号、开 Keep Activity；用户实测能添加。
- 合同 docs/development/handoffs/RELAY_20261023_d3-gemini-frontend.md，经 relay 由 Codex 实现（2 轮，第 1 轮因候选测试固定 4 个改动而 blocked，合同修订后放开），云端审核。
- `oauth.mjs` 新增 `FRONTEND_CALLBACK_PATTERNS`：Gemini 回调只认两台 Google 中转主机的规范 https 地址加 `/r/user_bound_custom-mcp-` 前缀；注册最多 8 个，过滤无效项后至少留一个，混入 Claude/ChatGPT 回调则拒绝；忽略 Gemini 附带的 client secret，仍为 public client。
- 开关 `I_REMOTE_MCP_GEMINI_ENABLED`：未设即开、`0` 关（用户决定，因为 update-mcp-source 不能改环境变量）。工具集同 ChatGPT，独立凭据 `core-frontend-gemini_web.json`，未配对时 `frontend_not_paired:gemini_web`。
- `diagnostics.mjs` 新增 `callback_class`、`callback_count`、`gemini_kept_count`，不输出回调原文。App 来源映射加“Gemini”。
- 候选仍六文件，改动 5 个（新增 diagnostics，保留 CRLF）。云端复跑 230/230。
- 未部署。合并后按 update-mcp-source 换源码、`pair-core --frontend gemini_web`、真人验收（每步单独同意）。

## 2026-10-23 项目状态文档瘦身

- `docs/development/I_PROJECT_STATE.md` 改为“当前状态 + 历史归档”两部分，只写现状；原全文按原样移到 `docs/development/archive/I_PROJECT_STATE_HISTORY_20261023.md`，相对链接改为从归档目录出发。
- 根目录过时的 `SESSION_HANDOFF.md`（Memory V3 旧交接）移到 `docs/development/archive/SESSION_HANDOFF_MEMORY_V3_20260703.md`，本机路径改为占位。
- 总指挥交接表 C1、D1 行改为已合并。只改文档。

## 2026-10-23 D1：MCP 前端身份注册表，未知回调与身份默认拒绝（PR #40）

- 合同 docs/development/handoffs/RELAY_20261023_d1-frontend-registry.md，经 relay 由 Codex 实现（3 轮，前两轮因既有测试与新规则冲突而 blocked，合同修订后放开指定断言），云端审核。
- 原问题：非 ChatGPT 回调一律归为 `claude_web`，路由也是“否则走 Claude”；放宽回调就会记错来源并拿到 Claude 写权限。
- `oauth.mjs` 新增 `FRONTEND_CALLBACKS` 注册表；注册要求全部回调属于同一已启用前端；授权码、refresh、access 校验遇到未知或缺失身份时拒绝。旧令牌（无 `frontend`）只在 client 回调全部属于同一已启用前端时沿用该身份。删除 `I_REMOTE_MCP_EXTRA_REDIRECT_URIS`（生产未使用）。
- `server.mjs` 按前端显式选处理器，未知身份 401。`chatgpt_candidate.mjs` 新增补丁组，候选仍六文件、改动 4 个。
- 用户决定：App 显示名继续用映射表，不改读 Core；新增测试校验注册表、写回定义与 App 映射表三者一致。
- 云端复跑 221/221；候选 result_sha256 前 8 位 server `7fd7c66e`、oauth `319b91f2`，其余四个不变。
- 未部署。合并后按 update-mcp-source 流程换 MCP 源码（每步单独同意）。

## 2026-10-23 C1：App 聊天时间线按来源设备显示 ChatGPT / Claude（PR #38）

- 合同 docs/development/handoffs/RELAY_20261023_c1-chat-source-label.md，经 relay 由 Codex 实现（1 轮），云端审核。
- 调研发现 v3-lab 的聊天界面原本不读 `originDeviceId`；旧的“网页端”标签只在未合入的 b3 分支上。
- 新增 `chat_message_source_label.dart`：映射表 `frontend:claude_web`→Claude、`frontend:chatgpt_web`→ChatGPT，其他 `frontend:*`→“网页端”，非 frontend 来源不显示。手机聊天屏和桌面聊天视图都显示，标签不进入消息内容和复制选区。
- 以后加 Sesame、Gemini 只需在映射表加一行；是否改为读取 Core 登记的设备显示名，留到 D1 再定。
- 新增三组 widget 测试；CI 全绿（Windows maintenance job 首次 20 分钟超时被取消，重跑通过，与本改动无关）。
- 未构建、未安装。合并后由用户用 v3-lab 构建 App 替换现装版本，并真人验收。

## 2026-10-23 生产维护工具副本换为 3baf72d（A1–A3）

- 用户同意后，由 Codex 在本机执行，未停服。新副本为 `<OUT>\tools-3baf72d`：313 个文件，逐文件 `git hash-object --path` 与目标树一致，与 worktree 逐字节一致；五处 ACL 抽查都是受保护、当前用户所有，且不含 Users。
- 预检：48 项 INVENTORY 在 302a62c0..3baf72d 之间无差异；现役 P′ 的 Action 和 login/MCP 配置都没有引用旧副本；三个任务的状态、定义和 SDDL 前后不变。
- 六个维护入口的哈希与 3baf72d 的 CRLF 检出一致，已在云端复核。
- 第一次预检时，Codex 在 pwsh 7 下调用 `Get-Schema6LoginBinding`，误报 `login_core_port_invalid`（ConvertFrom-Json 把数字读成 Int64），按规则停下。改用纯文本检查并统一使用 PS 5.1 后通过。
- 没有重算任何 register/prepare 配置。旧配置钉的是旧副本，以后登记时从新副本重新生成。

## 2026-10-22 A3：close/register 透出内部错误码，换包生成器产出受保护的 backup 配置（PR #36）

- 合同 docs/development/handoffs/RELAY_20261022_a3-error-codes-backup-acl.md，经 relay 由 Codex 实现（2 轮），云端审核。
- 错误码：`close-schema6-session.ps1` stderr 改为 `approved_session_close_rejected:<code>`；两个 register 入口的失败 JSON 和私有回执增加 `reason`，校验器失败时另记 `validatorReason`；两个 Node 校验器的失败 JSON 增加 `reason`。内部码过白名单 `[a-z0-9_]{1,64}`，不符合的记为 `unclassified`。公开码和退出码不变。
- backup ACL：`generate-package-switch-configurations.mjs` 写出 backup 配置后，在 Windows 上把它设为受保护的私有 ACL，并按登记入口的同一规则复核（子进程超时 60 s）；失败报 `configuration_generation_backup_acl_rejected`。内容和哈希不变。
- `safe_switch_session.ps1` 的诊断分支改为只匹配 `;` 之前的码。
- 新增 `test_fixtures/release_schema6/maintenance_error_codes.test.mjs`，第 2 轮把它选入 Windows runner。Hosted Windows maintenance 434 项测试中 427 通过、0 失败，含 CI-only 真实夹具用例；R1 NoRollback 未复现返回 2。
- 只读结论：`update-mcp-source.mjs` 已用显式私有 ACL，没有同样的继承缺口（允许 Administrators），本次不改。
- 生产仍用 D1b 的工具副本；换用新副本由用户决定。

## 2026-10-22 A4：relay watcher 自己解析 codex 路径，安装脚本直接注册 headless 任务（PR #35）

- 合同 docs/development/handoffs/RELAY_20261022_a4-watcher-codex-path.md，经 relay 由 Codex 实现（第 1 轮在 #34，#34 合并时只带了合同，代码在 #35 续做），云端审核。
- watcher：新增可选配置 `codexSearch`（root/dirPattern/relativeExe）和 `codexPath`，查找顺序为 search → path → PATH。候选必须是普通文件、不是链接、不在主仓库或 worktree 下，Windows 上必须是 .exe；`codexSearch` 在候选中取 exe 修改时间最新的（本机 codex 目录名是散列）。
- 解析在领取评论之前完成；找不到时返回 `codex-not-found`，不加反应、不回帖、不改 state，下次轮询重试，不再浪费一轮。`result.json` 记录 `codexSource`/`codexDir`。
- 安装脚本：Action 改为 `conhost.exe --headless powershell ...`，不再把 codex 目录写进 PATH；移除 `-CodexPath`（传入时报错并提示改法）；新增只读 `-ShowAction`。
- 云端复跑 relay_watcher + relay_core 测试，67/67 通过；Codex 本机只读确认选中的是正在使用的 codex 目录。
- 未迁移：本机计划任务仍为旧 VBS 方式，合并后由用户手动迁移（见合同“需要真人的部分”）。

## 2026-10-22 A1+A2：stop 的 sidecar 规则与启动闸门统一，ready 失败报真实原因（PR #33）

- 合同 docs/development/handoffs/RELAY_20261022_a1a2-closed-files-ready.md，经 relay 由 Codex 实现，云端审核。
- A1：`Assert-Schema6ClosedFiles` 只拒绝 `i-core.sqlite-wal/-shm/-journal`；其他顶层 sidecar 只记 `stop.closed_files_other_sidecars`；relay lock 被占用报 `relay_lock_held`。与 close 入口规则一致，不再与启动闸门冲突。
- A2：宿主窗口已消失时 `Open` 最多等 10 秒进程退出，退出则返回 null；新会话已有 session-exit 立即报 `new_session_ended_before_ready`；ready 的任何失败附 `;child_error_code=<值>`。
- R1 时期的 switch-login-task 旧版哈希钉子改为新基线 9756d2c9。
- CI 全绿。其中 R1 换包后 NoRollback 的真实会话用例在一次 lifecycle 运行中返回 2，同一提交另一运行与重跑均通过，原因未定位（夹具输出被脱敏）。
- 已知小尾巴：`safe_switch_session.ps1` 的就绪失败诊断分支仍按旧消息全等匹配，因后缀不再触发；只影响测试诊断输出，留待下次顺手改。
- 未部署。生产使用需按 D1b 做法从受保护的 tools 副本运行，由用户决定时机。

## 2026-10-22 D1b 完成：schema6 Core 换包上线，ChatGPT 与 Claude 分来源写入

- 按主合同 docs/development/handoffs/RELAY_20261012_core-release-r1.md 第 0–9 步执行。现役任务为 P′（d1a-mcp），旧任务和 P 处于停用。
- 停服从 10-17 23:29:57 起，到 10-22 14:47:47 恢复，共 4 天 15 小时 18 分。第 8 步为加载新凭据重启了一次，中断 44 秒。
- 第 7 步曾两次失败：
  - 第一次：维护脚本 stop 不允许 STATE 顶层存在任何 sidecar，旧 shortcut-mail 日志库 08-30 起残留的 -wal/-shm 被拦下。
  - 第二次：对这个日志库做 checkpoint 后，状态树指纹与 marker 不符，启动闸门判为 recovery_required。
  - 处理：从备份按字节还原这三份文件，状态树回到 873c6c06 后直接启动 P′。数据没有丢失。
- 第 8 步为 chatgpt_web 配对，claude_web 凭据不变；读取策略加入了 chatgpt_web。
- 第 9 步真人验收通过：ChatGPT 和 Claude 各写一轮，App 中分别显示来源。
- 后续改进项：
  - stop 的 sidecar 检查范围要与启动闸门统一；
  - close/register 入口应透出内部错误码；
  - ready 检查碰上宿主退出时，应返回 null，不能直接抛出 window_mismatch；
  - shortcut-mail relay 关闭时要确认 checkpoint；
  - relay watcher 应自行解析 codex 路径。
- L（注销强杀复现）暂停；保留做法：注销前先手动停服。

## 2026-10-11 iCore 阶段 A 接力合同（云端审核、Codex 执行）

- 云端审查结论：失败主因是错误被通用 catch 吞掉、attempt 先于只读检查消耗、每次小修触发整条哈希/审批链重建；另有两项未排除 P0（ACL 规则自相矛盾、任务按预测字节比对且发生在包切换后）。
- 新增合同 docs/development/handoffs/RELAY_20261011_icore-stage-a.md：A1 入库与错误可见、A2 先只读后消耗+干跑+先改任务再切包、A3 统一 ACL+语义比对+按实际读依赖生成前置；阶段 B–E 门槛。
- Codex 轮次提示加止损：同一验证连续两次失败即 blocked；禁止生产入口、真实任务与新审批材料。
- 生产切换仍暂停，原窗口自然过期，不发起第四次调用。用户已定：D1 允许 Administrators；D2 现在恢复旧服务供 Claude 使用：已只启用并运行 10-08 cleanclose 登录任务一次，Claude 调用成功、未见弹窗；ChatGPT 仍被来源/回调白名单拒绝，留到阶段 E。
- A1 第 1 轮（PR #23）blocked：r08 改为私有覆盖层打包、清单 48→85 项。裁定恢复 git 打包、删除覆盖层、本机配置移出包，测试只调期望与夹具。
- A1 第 3 轮仍 31 失败，其中 26 个源于 r08 把审批哈希写进登录/会话/备份运行时；改道：PR #23 不合并，A1b 只从 v3-lab 迁入 ChatGPT MCP 配置切换路径（云端 Linux 全量 0 失败），A2' 在 v3-lab 运行时上重写精简控制器。
- A1b（PR #24）完成：10 文件与快照字节一致，17/17 检查通过；取代 #22。#21 ChatGPT 兼容复核通过。下一步本机只读诊断 10-09 chatgpt 任务失败与闪窗原因，再写 A2' 精简切换。
- R1 只读诊断：chatgpt 与 cleanclose 任务只差 login.json；10-09 只跑过 1 次、6 分钟后干净关闭，否定“失败重启循环”推测；502 与服务未运行一致；闪窗候选改为每 3 分钟的 AgentRelay 任务（未证实）。下一步 S1：只启用 chatgpt 任务、注销再登录试运行，可同法回滚，不写代码。
- S1 实测：注销强杀旧会话→登录时自动恢复因探针超时中断并锁存；确认 commitStarted=false 后移走锁存重跑，Core/MCP 起来，公网 200，ChatGPT 连接成功。注销不是安全停服，后续切换先正常关闭。
- 三端互通、停 AgentRelay 后无闪窗；遗留 ChatGPT 写回标 claude_web。后续合同见 docs/development/handoffs/RELAY_20261011_safe-switch-frontend-id.md：A 安全停服+带回滚切换、B 按 OAuth 回调绑定写回身份、C 部署、D 收尾。

## 2026-10-11 iCore 切换云端独立审查交接

- 按用户授权发布独立审查分支，基于维护提交 d146c51a；不修改生产候选。
- 整理三次入口失败、ACL/父目录/COM 身份阻塞、r08 离线证据与未验项。
- 附 93 份脱敏程序快照、源码双哈希和云端审查任务；排除真实配置、数据库、凭据和原始回执。
- 确认远端 v3-lab 已含 PR #20；源码合并不等于部署。生产 Run 仍为 0，继续暂停。
- 入口：docs/development/icore-cloud-review-20261011/README.md。

---
## 2026-10-09：ChatGPT MCP 兼容源码候选，未激活

用户授权睡前继续无需真人的准备；从 v3-lab@3ce7aacc 隔离开发，严格开关、稳定精确回调、issuer 声明及受限 CORS，保留 Claude/B3 权限和幂等语义。旧只读令牌拒写提示改为中性客户端指引。
最小候选只改旧 server/oauth 和一条 mcp 提示，另三项库存逐字节保持；不夹带主线 W3。真实 HTTP/合成 SQLite 与实际候选复用验证，新增必跑 Windows CI；结果及授权节点见 [兼容交接](docs/development/handoffs/CHATGPT_MCP_COMPATIBILITY_20261009.md)。
本轮不改现役 Core/MCP/任务/隧道/原库/手机，不合并；deploymentReady=false。既有 Core 已换包，待新候选的 ChatGPT 实际连接及真人关机验收，不能继承旧候选 Gate。下方仍待部署/已取消备份等条目按各自历史时点理解。

---

## 2026-10-08 — PR20历史布局认证反向计划返修
- 复审新增P1：原绑定器只允许历史布局作为from，无法生成返回原精确配置的维护反向计划。
- 反向计划显式绑定原批准正向计划及对应事件，双端Core和backup/login/MCP/task四附件必须精确交换。
- 每次重读原正向材料并按原方向重验完整库存，十项保全仅随这条已绑定的逆映射还原，不开放任意删项。
- prepare保留反向证明到持久计划，登记复核沿用同一校验；MAC、当前栈和无业务写入见证仍由原Native入口认证。
- 补旧布局→新布局→原布局计划生成、持久读回与拒绝场景，最终结果按精确head的本机测试/CI和维护补充审批单签收。
- 本轮不改固定48项、manifest或精确生产配置/XML/SDDL，沿用2c01候选；维护head与运行包来源提交分列。
- 返回旧端恢复已保留的原任务，不使用仅允许新48项目标的RegisterOnly；不覆盖旧任务。
- 现役、原库、任务、ACL和手机不动，不重复已通过的完整备份；deploymentReady=false，推送后等待复审。
---
## 2026-10-08 — PR20历史备份布局与保全库存返修
- 维护层严格识别真实旧端：v4九文件加manifest，当前schema6完整库存仍在candidate/release配置命名空间。
- 新端完整保留旧v4十项的原路径/hash，独立命名空间；未知增加、缺项及附件/策略漂移仍拒绝。
- 新增参数化候选配置生成器；写前检查完整四附件、固定48目标及输出隔离，不读库/独立密钥，不注册/启动。
- 补合成旧布局、逐项保全、后续标准端、生成器串联及创建前拒绝测试；最终结果按本轮候选材料和精确head CI签收。
- 纠正历史pending和10/09重复备份状态，10/08实际备份/还原已完成；不重复执行。
- 只改维护源码/测试/文档；新候选重新生成精确配置链，48运行字节逐字复核，deploymentReady=false并等待复审。
---
## 2026-10-08 — PR20合并主线与提前完整备份
- 用户批准clean-close方向，换包仍停审；仅merge最新v3-lab，不rebase/force-push。
- 保留双方DEVLOG/项目状态与MCP参考文档；现役设置、任务、原库和运行包不改。
- 精确运行48项按新head核对；旧c539候选保留，若新manifest元数据改变则重建并重新签收。
- 今晚完整九类加密备份到本机/T9并真实隔离还原，动态custody捕获前后check；明晚重复安排已取消。
- 备份还原与新head完整CI均通过后才准备精确生产配置/XML/双SDDL/父SD，交审批，不执行换包。
- 真人验收分别记录入口与六终态；无入口先查window station/desktop及任务运行方式，不扩复杂关闭流程。
- 后续修改运行字节的PR单独开，与预检、文档、ACL分开；本轮沿用用户指定PR20闭合合并。
---
## 2026-10-08 — 笔记工具 MCP 参考知识库
- 新增 docs/reference/（README 对比与选型、SIYUAN_MCP、FLEXNOTE_MCP），供人和 Agent 查阅。
- 思源：内核 /mcp 的协议、Bearer 与 OAuth 2.1 端点、暴露策略默认全放行及能力 ID、30 个工具逐动作读写与外发属性、数据库写法、思源 Agent 作为 MCP 客户端；依据 v3.8.6 源码。
- FlexNote：专业版、仅本机 39125、Codex 走 stdio 桥接、只读模式、仅当前空间、不能删卡；依据官方博客与发布记录。
- 每条事实标注源码/官方/实测/约定/未核实；纯文档，未构建。
---
## 2026-10-08 — clean-close 与同schema6换包源码准备
- 现役已上线、开机后手机/claude.ai正常；clean-close仍是唯一未过真人项，本轮不部署/合并。
- QUERY/END入口同步flush、END内终态；晚到worker封口，完整30秒预算与严格路径/租约检查保留。
- 新48项候选支持真实Native换包、断点续行与无业务变化反向；原47包及Core业务/MCP/Node不改。
- 新增受绑定WM_CLOSE、双端配置/备份库存校验和CREATE即disabled的同版本登记入口。
- 原Prepare与派生登记XML分别审批；维护闭包与关闭/Native/head/floor/event链严格互绑，不冒称MAC重验。
- 本机361项末次359通过/2权限项留CI；首轮3个旧HEAD缺文件用例在3e68b0e4提交后3/3复验通过。
- 新登记3/3通过89.200秒，本机未创建任务；首轮CI维护96/96实际COM通过，最终CI按最新head签收。
- 首轮CI身份链被旧47计数夹具挡在Apply前；仅夹具精确库存修正+实际PS负例5/5，不改运行48字节。
- 只读系统/raw容量诊断本机留存；10/09 20:00 T9九类加密备份与真实还原安排不等于已完成。
---
## 2026-10-08 — 真人正常关机清停未过，登录自动异常恢复在线
- 本人直接正常关机、无提示/强制操作；旧六份终态回执全缺，不能确认clean-close或30秒总耗时。
- 登录任务自动新会话，schema6/原node及Core/MCP端口健康；本次kind=automatic_crash_recovery、head gen2。
- raw DB/WAL/SHM密文保全与head/floor/event/ready元数据链匹配；不独立重算MAC或冒称全库复验。
- 关机前六条测试消息/事件保留，ledger268 committed，pending/rejected零；新自动backup_completed成功。
- 已证实ENDSESSION返回后才排队发布exit回执的竞态，但不足解释六份全缺，根因仍待查。
- 当前保留新Core在线，只向前修；不再关机/换包/改任务，切换未完成，待复核。
- 证据见SCHEMA6_REAL_SHUTDOWN_ACCEPTANCE_20261008.md；手机/MCP/上传器/47862范围不扩大。
---
## 2026-10-08 — 真人关机前最终签收
- 本人选择现在；09:08:35真实i_recall成功，09:11最终只读基线通过，同代钩子/进程/T9与固定候选正确。
- 核对脚本UTC类型转换误判已查明纠正，运行包/生产检查不改；无正文最终回执留证。
- 准备由本人正常关机再登录；尚未发生关机终态或自动启动，四项仍2/4，不能宣布切换完成。
- 10/2记忆卡快照滞后仅列后续待查，不扩大当前部署范围。
---
## 2026-10-08 — 手机与claude.ai真人写回通过，关机登录仍待
- 精确25e4b4fd最新CI八项及Policy共九项全绿。
- claude.ai用户/回复Core7064/7065、账本committed；精确ID/事件关联各一行，pending/rejected为0。
- 手机用户/回复Core7066/7067、ack7067；本人确认已看到回复，无异常。
- 同一MCP已成功i_chat_turn/i_recall；仅留无正文元数据，短时副本已关闭删除。
- 两客户端Gate通过；正常关机clean-close、开机登录自动启动待本人时间选择，切换未完成。
- 证据见SCHEMA6_CLIENT_HUMAN_GATES_20261008.md；不改生产配置/服务/任务/手机，只向前修。
---
## 2026-10-08 — R03备份ACL已修，首份T9备份与真实还原通过
- 精确a8d1源码push/PR各8项及Policy全绿；Hosted维护63/63、生命周期294/294，零失败/跳过。
- 仅已批daily文件protected本人/SYSTEM，真实exit0与固定Assert通过；内容/owner/六锚/固定47不变。
- 原固定工具手动Automatic九类130文件，本机/T9双份一致，481348984字节，27.184秒。
- 从T9新隔离目录真实还原+只读Core，exit0、19.940秒；schema6/node/7设备/35表计数指纹一致，5业务403。
- 外围首轮记录变量问题已纠正重做，保留两次证据；完整核对使用Node深层回执，固定包不改。
- 599条路径审计唯一ACL失败已精确消除；日常动态恢复链/任务快照与PS深层JSON另记后续。
- Core/MCP持续健康；手机/claude.ai本人答稍后，今晚真人关机→登录仍待，切换未完成，只向前修。
- 现场证据见SCHEMA6_R03_FIRST_POSTWRITE_BACKUP_20261008.md；仅补文档到PR20，不合并/不换包。
---
## 2026-10-08 — R03单文件备份ACL源码与全路径审计
- 本人已确认仅本人/SYSTEM的单文件保护方案；原配置内容、六锚和固定47运行字节不改。
- 新维护入口同柄绑定身份/单链接/原字节及owner，预写DACL快照，DACL-only修改，失败精确恢复。
- 独审修正回执歧义：落盘仅非终态checkpoint，成功须终态stdout与真实exit0共同成立。
- 首版专项/相邻37/37；最终专项2/2、35合成断言，新增写后失败/最终核验失败恢复实跑通过。
- 全路径只读审计599条/506唯一路径，仅daily配置确定ACL失败；无新增ACL修复范围。
- 日常静态清单遗漏当前恢复链，首份手动备份补齐；日常内容变更另提审批。
- 本提交等待精确HEAD完整CI；未执行目标ACL、备份或真人关机，不合并。
- 手机/claude.ai已叫人、本人答稍后测试；关机验收今晚，备份修后优先立即执行并真还原。
---
## 2026-10-08 — r03已接管schema6，备份ACL阻断停审
- a85精确源码完整CI八job全绿，维护61/61、生命周期292/292、真实提升→普通Prepare串联通过。
- 新完整只读演练零失败、六批准锚全实核不变；r03冻结/144项Apply/正式Prepare/CREATE严格回读通过。
- 实际获批交互式任务启动，固定包原raw加密、副本4→5→6、原址替换和独立head generation1已完成。
- Core schema6及同会话同字节MCP健康；legacy_b3唯一、47862保留、PR10关闭、debug邮件503禁用。
- 首轮自动备份worker_failed；纯ACL断言证实配置文件继承三ACE与备份严格规则不符。
- 原144之外的单文件DACL拟议方案已列精确hash，尚未实施，按偏差停审另请批准。
- 原库已替换/head已推进，只向前修；四真人Gate暂停，切换未完成，T9完整备份/真实还原仍待。
- 现场结构/哈希回执见handoffs/SCHEMA6_R03_EXECUTION_20261008.md；无正文/密钥写入交付。
---
## 2026-10-07 — 修正Hosted合成权限披露数组
- 34582e23两个Hosted维护验收通过；真实身份链准确拒绝inheritedReadOnlyPrincipals嵌套空项。
- 根因为fixture对return ,$items再次@包装；仅移除多余@，保留完整外SID披露与严格生产检查。
- 新回归从实际pipeline AST取表达式，PS5→JSON→生产policy/JS核0/1/2外SID，原嵌套形状继续拒绝。
- 主窗身份数组/观察器/静态专项6/6通过、0跳过；真实全链仍等新HEAD的Hosted结果。
- 新入口独审26文件闭包/六锚/全套演练/owner/新锁/回退门未见阻断；必须从正式C工作树生成。
- 固定47与批准XML/SDDL无修改；未新演练/冻结/注册/进场。
---
## 2026-10-07 — 真实普通身份已读回ACL，保留Prepare断点证据
- cf9b121e双Hosted矩阵定位DefaultDacl差异：不加本人允许项9次失败，加入后9次启动成功。
- 真实提升Apply144/16→sameSID普通身份→ACL回执读取均通过；Prepare仍拒绝prepare_node_rejected。
- 维护58/59通过，唯一空JSON源于fixture Console绕过PS successstream，已改Write-Output，保留原断言。
- 仅合成fixture新增只读Node probe及原PS AST断点观察，保留两个真实Node阶段exit/stdout/stderr，不改source/pins。
- 主窗观察传输+身份契约5/5；worker预检定向2/2，源码hash/断点移除/原返回值验证通过。
- 完整真实Prepare链仍待新CI，固定47/生产维护逻辑无新增diff；未进场或改现役。
---
## 2026-10-07 — Hosted受限token启动证据与夹具窄修
- 6647私有桌面安全/恢复/关闭全部真实通过，但普通child仍0xC0000142，未通过完整串联。
- 新增18组只退出的cmd/Node/PS诊断，逐项记录default DACL、token内核SD与真实child身份。
- CREATE_SUSPENDED先核sameSID/owner/非提升/Medium再恢复；超时和异常须确认退出，不动态选通过变体。
- 固定测试候选只设置新受限token默认DACL及新process/thread SD，不改父token/既有桌面ACL。
- 本机普通cmd最小启动真实通过；Hosted提升→普通仍待新CI，不继承有限证据。
- 22:35只读重核固定47项与六批准hash全一致，settings仍protected；运行包无需重建。
- 未新演练/冻结/正式进场，CI全绿后才按已有条件授权继续。
---
## 2026-10-07 — Hosted真实普通子进程初始化修订
- befcad08实际管理员BA默认owner/High通过144项Apply及本人owner读回；普通子进程0xC0000142退出，整链未通过。
- 仅测试夹具新增随机私有Medium窗口站/桌面，核安全描述与父状态恢复，不改宿主桌面ACL或生产检查。
- 串联缺回执先记录exitcode，防路径错误掩盖初始化失败；新真实job保持必跑。
- 在线副本三case改真实普通身份包装，本机最终3/3通过（15.40/11.90/12.81秒），原断言全部保留。
- 身份static3/3、C#编译/PS解析通过；本机普通创建命名窗口站按OS权限拒绝，未UAC，真实修订待Hosted。
- 固定47与批准六hash不变，未新演练/冻结/现场；新CI全绿前不进场。
---
## 2026-10-07 — 最后一次切换准备：跨身份owner全链闭合
- 用户截止10/09 18:00四真人Gate，失败停止；pending库存/提交边界仍按受审规则处理。
- 统一维护回执/锁/目录/日志本人owner、私有DACL与持柄读回，旧证据不修写。
- 独审补目录原子创建与源码同柄执行；固定47运行字节及六批准hash未变。
- Hosted新增强制真实管理员BA默认owner→144项Apply→同SID普通固定Prepare→安全COM往返。
- Prepare后16阶段表和本机预验证完成：固定47/46源码、PS5内存COM与编译、恢复9/9。
- 主窗最终维护57项55过0失败2本机特权未执行，79.491秒；新增20原生断言过，Hosted双token待实跑。
- r02证据保留；新r03必须先准确CI全绿、新ID全套只读零失败后条件进场。
- 已安排10/09 18:00截止检查与20:00T9完整加密备份/实际恢复；未来执行仍待签收。
---
## 2026-10-07 — settings前置通过，r02 Prepare拒绝并完整退回
- dd39129c源码CI15全绿：Hosted维护54/54、Windows285/285均无失败/跳过，才执行现场。
- 单settings目录关闭继承保留ACE成功，owner/三配置字节/子ACL不变；原DACL和全部回执保留。
- 新只读演练100.711秒全过，模板逐字/PR16副本72replay和1grant/结束复核通过。
- 六批准hash及实时父SD未变，按预授权进r02；冻结与144项Apply成功。
- 正式Prepare因管理员生成的ACL回执owner为Administrators而非本人拒绝；未临场改owner重试。
- 已真实Rollback全144原owner/DACL/继承，独立核原四件身份/hash、外部审批、旧包和库存。
- 恢复两原任务定义/权限，Core→MCP启动；21:28:57 schema4/单实例/完整树/三端口及MCPmetadata通过。
- 原库未迁移替换、head未推进、新任务未注册/启动；未切换，真人四Gate未执行，暂停待审。
- settings获批前置保留且不可清理；r02已消费，须新正式ID；回执writer修复仅提案、本轮不做。
- B PR19源码/此前CI绿结果不变，未纳入A固定47候选或部署；交接见SCHEMA6_SETTINGS_ACL_AUTHORIZATION_20261007。
---

## 2026-10-07 生产 settings 单目录 ACL 前置
- 目标：按本人新授权，先交付实际入口/合成测试并等 PR20 CI，再处理唯一 settings 目录继承。
- 仅保留原ACE并保护DACL；不改 owner/配置字节或子权限，不触原库/任务/服务。
- 加固成功后新ID完整只读演练；零失败及全部原批准hash不变才使用 r02 条件预授权。
- 新入口独审通过；主窗维护54项52过0失败2特权opt-in，新增2项含37原生断言通过；待Hosted全绿才执行。
- 现场尚未执行；管理员及真人设备节点仍叫本人，现场失败停审。
---

## 2026-10-07 — R02只读修订完成，发现生产配置目录ACL缺口
- 映像PID/创建时间/完整路径/hash绑定，系统TI映像可多链接；数据/配置/发行包仍单链接。
- PreflightOnly独立ID全检，新空输出目录和新窗口protected DACL衔接修复，旧证据保留。
- 源码62104abd CI15绿，维护52/52与Windows283/283均0跳过；本机维护50过0失败2特权未跑。
- 三轮只读拒绝：输出初始化已修、输入空数组已修，最新被生产login父settings未protected阻断。
- 目录不在原144范围，固定Prepare同样拒绝；精确单目录补齐/回退方案未执行。
- 正式r02未用，旧Core/MCP Running/schema4，零人为停机；未到在线副本，不声明预演全过。
- 固定47与获批XML/SDDL/login不变，未合并、部署、注册、改现役ACL或操作手机/隧道。
- B PR19最终cf2f6d57三套CI已核绿并暂停，16项运行变化留未来包/入口评估。
- 交接：docs/development/handoffs/SCHEMA6_READONLY_PREFLIGHT_20261007.md；暂停待审。
---
## 2026-10-07 — PR18合并，r02冻结前系统映像预检停止
- 用户精确批准XML/双SDDL/父SD/manifest/login；15项CI重核后PR18普通合并ea388345。
- 合并字节与候选47项/维护22项一致，沿用获批包，未改变Core/MCP/启动器字节。
- 用户确认NTFS T盘；144项ACL/16外owner及旧任务定义/权限/单实例均与基线一致。
- conhost为System32/WinSxS双硬链接，原受审Pin只读实测file_identity_rejected；独审确认无合法配置绕过。
- 按失败规则停在冻结前，r02未使用，无停服/Apply/注册/库迁移替换/head/手机操作，人为停机0。
- 生产task-approval…\settings标为不可清理；换包时才迁正式配置目录并重绑审批。
- 交接：docs/development/handoffs/SCHEMA6_CUTOVER_EXECUTION_20261007_R02.md；B独立PR19不取消。
---
## 2026-10-07 — 任务模板与继承权限分别锁定
- 用户已接受Unified=true/非保护DACL；仅源码、合成测试、CI及新候选，最终XML/SDDL另交本人批准。
- 固定47项仅Prepare XML模板变化，会话启动器/Core/MCP运行字节不变；旧候选不再复用。
- 配置/审批v2、准备回执v3，分别锁input/expected/父SD/算法/只读明细，各入口前后核父SD。
- 独审将外SID读与执行收紧为00120089纯读，执行/写/删除/改权限与未知位全部拒绝。
- 保留原strict比较、CREATE-only、持柄pin、冻结与ACL门槛；新增独立继承及模板真实AST/COM内存测试。
- 本机专项14过/0失败/1不执行的真实任务CREATE；69内存断言通过；Hosted单次安全COM往返接入新policy。
- 新候选c9662439/manifest3b7e210b核47项仅模板变化；精确XML4bc64357/双SDDL审批包准备，外SID只读继承0。
- 本机整组278项276过0失败2项opt-in未执行，Hosted已实跑；PR单项关闭失败补合成诊断，只修测试live删除竞态。
- 伪造stop保留、合法close重复和完整回执/125秒/重启断言仍在，47项运行字节不增加变化；最终CI见PR18。
- CI另暴露Flutter旧崩溃夹具冷启动计时缺口，只修测试并补慢启动/失败清理回归，两整文件81项通过；最终CI见PR18。
- 未冻结/停启现役、Apply现役ACL、生产Prepare/注册/替换/head或操作手机；B在PR19继续。
- 交接：docs/development/handoffs/SCHEMA6_TASK_SECURITY_REVISION_20261007.md。
---
## 2026-10-07 — 四组本机任务兼容实测闭合，切换仍未放行
- 用户授权最多4组真实COM探针；禁用/无触发/安全cmd动作，从未Run。
- CREATE前固定所有输入和期望，protected保留P，unprotected独立推导父继承；不由actual回填。
- 4次CREATE/回读/绑定删除，最终0遗留；约1.121秒，无清理失败或结果不确定。
- 缺省和显式false均注册为true；protected均丢P，严格比较正确拒绝。
- unprotected与预先期望一致，仅合并已有规则允许的同SID/flags冗余OWNER FR。
- 旧任务完整快照/父SD稳定，Core/MCP各1实例和三端口原PID保持，零人为停机。
- 私有review-only XML/SDDL提案准备，未改原批准文件/生产配置，不能注册或放行。
- 待用户接受显式true、分别绑定input/expected及父SD的修订方向；之后仍须新候选/CI/最终本人批准。
- 固定47项和生产比较未改；诊断fixture/记录仅本机，未提交推送；B继续独立源码任务。
---
## 2026-10-07 — PR16合并，Core切换停在只读兼容性首关
- 先启动独立B源码窗，P1记一下优先；A不等B完成。
- 用户授权普通合并PR16至v3-lab@72905f6f；原受审head09ea2914的15项CI全绿。
- 固定47项实际库存与合并源码逐字相同，允许复用1552e251候选，没有重写manifest。
- 本机只读COM核批准XML：缺省Unified内存false稳定，但不能证明注册后的语义；原批准记录未绑定SDDL。
- 严格门槛不放宽，未调用新窗口入口、冻结、停服务、Apply ACL、Prepare/注册或替换原库。
- 原两任务Enabled/Running各1实例、三端口仍在；本轮人为停机0，旧锁/回执保留。
- 具体受限合成兼容演练方案列现场记录，需补充授权；生产XML/SDDL变更仍交本人批准。
- B在独立分支复验notes/领域36项通过，继续补手机正式连接/授权；未宣称P1已交付。
- 现场记录：docs/development/handoffs/SCHEMA6_CUTOVER_REENTRY_20261007_R02.md。
---
## 2026-10-07 — 现场维护源码入库与单次窗口闭合
- 继续PR16同分支；仅指定私有脚本源码、合成演练及文档，不进场、不把PR16合入主线。
- 参数化freeze/新窗口/ACL/owner wrapper/Prepare/RegisterOnly，现场路径、SID和批准锚不入库。
- 新窗口CreateNew锁/回执，旧证据字节保留；独占guard串行化，WindowId统一8–80。
- 执行前持柄验源；v2冻结证明、全项ACL回执、taskPath及候选/配置外锚完整衔接。
- 独立Prepare持锁前后核任务/raw身份和内容，最后才发布成功回执；Register仅CREATE并真实COM回读。
- 主窗修空hash验源绕过、journal误配输出/错误回执、Register候选验源后执行时隙；全库存持柄至finally，未改固定47项runtime或生产门槛。
- 本机真实COM仅一次CREATE、回读、删除，始终禁用/无触发/零实例；首轮默认值差异拒绝如实保留。
- 首轮108项104过/2夹具失败/2未执行；修ID夹具及PS5.1模块路径后最终108项106过/0失败/2未执行，168.206秒。
- 远端272各271过/1 COM失败；快速匿名诊断证实夹具漏父ACL继承，改CREATE前独立预算期望（本机专项6过1未执行），生产比较不放宽。
- 清单补本次入口/r02预留ID、PR16在线判据、ACL后pending保全再审与向前修界限。
- 批准XML的Unified/SDDL兼容性须停服务前核，不因安全合成任务通过宣称生产已注册。
- 为消解主线PR15的两份文档冲突，将v3-lab@0a24cac2合入隔离分支，两边历史保留；未操作Relay。
- 精确提交远端全部CI登记同PR正文/Checks，绿后暂停；PR16合入主线与进场另行授权。
---
## 2026-10-07 — SHM原因合成证实，在线预检窄修复
- 从v3-lab@1552e251开codex/schema6-online-shm-preflight-20261007，仅源码/合成验证/文档，不重进现场。
- 固定release四组各三次通过：空闲独立writer捕获和只读SELECT均只改SHM offset104的aReadMark，DB/WAL字节/大小/身份稳定。
- 两组无存活writer对照分别记录sidecars新建和SHM头部恢复；不据合成结果反推原现场具体字节。
- 私有驱动在线比较形成maintenance源码：DB/WAL全字节与身份、journal存在、SHM存在/大小；诊断SHA保留。
- 主窗67/67、0失败/跳过（103.954秒）；含17项guard和Git新包3项适配器，另固定release3/3，原schema4不迁移。
- 首跑新adapter误对系统硬链接PS调用plainPath，沿固定lifecycle入口模式修正；生产路径函数和固定47项runtime未改。
- strictClosedPath/NativeLease/ACL/离线raw原样SHM保存及冻结原件全字节证明均保留，rawStable只表示在线policy。
- ACL清单补144项含16旧owner的parent→child加固、全项恢复与readback；pending库存漂移不得盲退。
- 新私有一次性现场入口/依赖锚尚待受审构建，不重用旧CLI/锁；草稿PR精确CI全绿后暂停审核，不合并部署。
- 证据见SHM_REPRODUCTION、CUTOVER_EXECUTION与ACL_SEQUENCE_REVIEW；JSON登记Git LF及Windows原CRLF两摘要，值逐项相同。
---
## 2026-10-07 — 现场副本预检拒绝，按清单安全退回
- 本人批准最终XML及管理员预检；合成临时文件SeRestore/外SID owner往返和readback通过，生产ACL未Apply。
- 新预检回执owner归一只改该新文件；维护helper三处COM单值Count修复经PS5.1/空单双实例/全只读预检和独审。
- 10:33旧任务冻结并停MCP；在线只读捕获前后仅SHM hash变化触发raw_input_changed_during_capture，DB/WAL hash不变。
- 无before字节，不能认定为锁页/read mark，也没有忽略SHM或放宽固定生产门槛。
- 10:34按已授权失败分支恢复旧任务定义/启用/原触发与重试及同字节旧MCP；Core原PID/schema4全程未停。
- 整次52.423秒；停止意图至端口/任务恢复确认31.753秒，未连续HTTP采样，不冒充精确停机或新会话关机Gate。
- 10:36独立核两任务四组XML语义/SDDL完全恢复、各一实例、三端口和MCP元数据HTTP200通过。
- 未迁移/替换原库、未Apply ACL、未Prepare/注册新任务、无生产head；隧道/手机/PR10/47862配置未动。
- 本次暂停；曾提出停机后快照设想，后由用户要求先证实SHM原因取代，未实现/执行。
- 拒绝/退回回执留私有维护根；公开交接见SCHEMA6_CUTOVER_EXECUTION_20261007，真人四Gate未开始。
---
## 2026-10-07 — PR14获准合并与切换准备（现场尝试前快照）
- 用户授权PR14合入v3-lab、合并提交重建及现场④–⑥；口令/U盘/XML/真人重启与客户端Gate由本人操作。
- PR14实际合并1552e251c18c4554d425a0051ea7452e4904bb40，合并树与审核head aba12d60逐字相同；正式副本仅快进。
- 合并后47项固定候选manifest 6ae8f970a08ee8f21f8c78ba8846273144101cbdd8d3a2cb0530d5a3daf6b1ff，库存/ACL核验通过。
- 固定Core烟测23.095秒；同字节旧MCP真实请求/清停/独占/下次登录读回通过，完整关闭4.822459/4.804819秒。
- 现役只读一致副本4→5预检exact72 replay/1 grant通过，原四件前后摘要一致、旧表digest保全；5→6隔离验证通过。
- 准备新独立DPAPI两钥、空custody/control、未激活Core/MCP配置和六文件同字节MCP快照；未生成生产head。
- 原Core state和i_memory输入ACL待切换前保全收紧；跨项目.i不改，独立身份快照未来原投影变化需显式刷新。
- 合并提交6项CI全绿；本人T盘NTFS/口令绑定通过，116项九类加密镜像及T盘真实只读Core还原通过（44.098秒）。
- 目前0停机，原库未迁移，任务/线上配置/手机未改；16项旧owner需可回退的管理员维护，最终XML/真人Gate待本人。
- 现场执行状态见SCHEMA6_CUTOVER_EXECUTION_20261007；真人四Gate未完成，不宣称切换成功。
---

## 2026-10-07 — Agent Relay 真实 PR 冒烟通过（PR #15）

**结果**：Claude 云端发指令 → 本机 watcher 3 分钟内接单 → Codex 执行 → watcher 提交推送回帖 → 回帖唤醒云端 Claude 审阅，全程无人工搬运。作者白名单（Ritou-Lynx）与脱敏生效。
**轮次**：第 1 轮 failed（运行 watcher 的 relay worktree 占用了 PR 分支，已改 detached）；第 2 轮 done（6fe7efb，只新增 SMOKE.md）；第 3 轮返修 done（422790d：脱敏不再误隐藏 URL，done/blocked 回帖不附 stderr；50/50 测试，云端复核通过）。
**已知**：Codex 启动时连不上本机未运行的 MCP 服务会打印 rmcp 报错，不影响执行；运行 watcher 的目录不得检出任何 PR 分支。
**未完**：合入 v3-lab 待用户决定；合入后 watcher 改从停在 v3-lab 的主仓库运行。纯 Node/文档，未构建 App。

---

## 2026-10-07 — Agent Relay 本机安装验证完成

**安装**：校验后的 gh 2.102.0 已放固定用户程序目录；当前用户的 GitHub/Codex 登录有效，Node spawn(shell:false) 实际直启两个 exe 均退出 0；三个标签已创建。
**配置**：主仓库保持干净 v3-lab；运行脚本与忽略配置保留在专用 relay worktree，PR worktree 根在主仓库外。
**任务**：显式传入 GhPath/CodexPath，当前用户 Interactive/Limited、PT3M、IgnoreNew；实际启动后回到 Ready，LastTaskResult=0，日志“无待处理”。修正 Windows PowerShell 外部程序中文解码后再次真实通过。
**证据**：本机忽略目录保留安装回执、脚本/执行器哈希与任务日志；公开交接只记录结论。真实 PR 接力尚未触发，现在可由用户通知 Claude 冒烟。

---

## 2026-10-07 — Agent Relay 按 COMMIT 行提交

**实现**：按 8877a50 新规格由 watcher 提交工作区改动，双段提交信息与 SKIP_PROJECT_STATE；COMMIT 缺失/空白/“无”使用本轮默认值，删除 dirty 状态，暂存/提交失败停止推送。
**验证**：48 项假 run 测试通过，覆盖提交职责与原有保护；计划任务准确传递失败退出码并保留本机日志。
**后续**：先正常推送本轮实现，再执行用户授权的固定 gh、本机配置与任务安装；真实 PR 冒烟由用户通知 Claude 发起。

---

## 2026-10-07 — Agent Relay watcher 实现与离线验证

**交付**：`tools/agent_relay/` 零依赖 watcher、纯函数、配置示例、目录测试入口及当前普通用户的 3 分钟计划任务脚本。
**保护**：白名单/PR 条件、串行锁与崩溃防重放、仓库与历史归属、脏工作区、无 force 的推送冲突处理、通知补送、超时清理阻断及完整内容脱敏。
**验证**：12 项清单扩展为 39 项假 run 测试，Node 24.14.1 / 22.23.3 均通过；Codex 0.160.0 help 已对齐；官方临时便携 gh 2.102.0 的只读 dry-run 返回“无待处理”；PowerShell 语法通过。
**边界**：同一 `claude/wonderful-carson-a26i9d` 分支提交推送；未注册计划任务或运行真实接力，未改 App/生产数据。本机持久配置、标签及真实 PR 冒烟留待第二、三步。

---

## 2026-10-07 — Agent Relay：Claude 云端规划审阅 × Codex 本机执行

**决定**：Claude 仅能用网页端，故不建工作台前端、不以 Slack 为总线；以 GitHub PR 评论为交接通道，Claude 云端会话订阅 PR 被唤醒，本机 watcher 轮询指令并调用 `codex exec`。
**交付**：`tools/agent_relay/` 协议（标签、评论标记、4 轮上限、公开边界）、watcher 实现规格与 12 项测试清单、每轮 Codex 提示词模板、README（预期效果与交给 Codex 的安装提示词）；`.claude/skills/agent-relay/SKILL.md` 为云端 Claude 操作手册。
**未完**：watcher 由 Codex 按 BUILD_BRIEF 实现并本机安装；标签创建、计划任务与真实冒烟待执行。纯文档，未构建。

---

## 2026-10-06 — PR14 CI私有端口结果竞态收尾
- 同一分支/草稿PR14，未查询或操作现役/原库/任务/手机，不合主线不部署。
- 保留0ddb PR事件Linux Bridge失败，activity wrongBinding的测试race误判无结果。
- 仅测试辅助改立即绑定退出/错误、真实退出后同步取队列，仍要求exit0且恰好一条结果。
- 补生产线程晚消费、零结果、非零退出、两结果含false四回归，30/30相邻检查全绿。
- 47库存不变，46源文本与Git/已测候选逐字一致；662整组和容量/原生烟测证据不冒充666整组。
- 新提交推同PR；全部精确head CI绿后暂停等审核，不重跑旧失败掩盖。
---

## 2026-10-06 — PR14 MCP持柄冲突与会话启停
- 同一候选分支/草稿PR14；只读指定旧源码，全合成测试，不碰现役/原库/任务/手机。
- 六模块入口adfc8812…保持原字节，真实OAuth/initialize/i_recall复现未托管持柄的offline_probe_failed。
- Core ready后启MCP；关机先停止派发/MCP树、活动备份，再认证清停，共用30秒而不放宽门控。
- Core异常先停旧MCP再恢复/重拉；所属Job真退出/句柄释放和DB独占均实际验证。
- 自然9/7/0拒绝成功，owner强停124区分；无Tick四例、真实CLI端口冲突/配置拒绝补回归。
- 新8组合+4夹具协议入最终整组；主窗最终662tests/661pass/0fail/0cancel/1既有大小写文件系统skip，1,077,611.5668ms；没有新增skip/屏蔽。
- 最大3秒MCP宽限：10倍完整关闭6.215872秒，50倍12.084255秒；Core分别2.524/8.343秒。
- 异常到Core/MCP实际请求可用28.819973/82.936273秒，恢复后关闭6.224536/13.782012秒。
- 47库存，28MJS+17PS语法过；46源文本Git过滤保持已测字节，旧MCP6源码哈希匹配。
- 固定源69e801536b738f39c1d8009f6d153597f3f75a9f、47库存manifest bd3f6c6d125faf1fde869554038cf5b83725125f8a49fa531fac3c0203d4bc80；46源文本+固定Node逐字匹配。精确Core烟测21,696ms通过；实际旧MCP开库/3秒grace/clean close/独占/新登录读回联合烟测61,569.510ms通过，完整关闭4,815.501ms、再次关闭5,513.863ms，旧MCP停止3,037ms。候选不部署。
- 现场另授权停用旧MCP任务并纳会话；⑥.4必须MCP先处理请求再真人关机/开机四Gate。
- 未管理读者仍待授权现场排空；NTFS/不格式化、邮件off/47862/legacy_b3与新机绑定缺口不变。
- 仅推同PR，精确新head全部CI绿后暂停；不合v3-lab、不部署。
---

## 2026-10-06 — PR14 大容量防回退与切换清单验收
- 同一codex/core-deploy-readiness-20261006；全程不碰现役Core/MCP/隧道/原库/任务/手机，不合主线不部署。
- 逐行floor改固定摘要，完整认证receipt/op重建物化承诺；旧前缀仍全扫，回退/改写/缺行拒绝。
- 200k记录多revision/删除/purge与六种损坏344.350秒过；floor2213→2674B，FK关闭/恢复拒绝且head不前进。
- 四只读线程与临时64MiB缓存，去重完整校验；原生证明每phase仍新challenge/MAC/真实句柄，无过期缓存。
- 10倍关闭/恢复/每日备份3.118/25.729/11.865秒；50倍9.014/70.049/51.587秒，原30秒钩子预算不变。
- 旧35.512/11.062/10.515秒超标证据保留；完整native Job/clean回执通过，非局部adapter时间。
- 主窗650tests/649pass/0fail/0cancel/1既有大小写环境skip，885951.5865ms；相邻95/95。
- 固定源aa42e93a/46库存：Node28+PS16语法过，manifest a04432cf…；真实固定包启动/清停/Job/锁烟测23526ms过。
- 现场④–⑥：NTFS U盘非NTFS停下由用户决定格式化，i不格式化；口令与任务本人操作。
- 合并另授权→合并提交重建→切换另授权；立即真关机四Gate；邮件off/47862保留/legacy_b3唯一。
- ARSO本机不确定与验证方法写明；新电脑口令备份新建现役Core列下一轮缺口。
- 只更新同一草稿PR14，新精确head全CI绿后暂停审核；前轮绿色不充当本轮回执。
---

## 2026-10-06 — PR14 自动运行与电脑外备份主窗验收
- 同一PR14/base90f23ce1；只在合成环境验，不碰现役Core/MCP/隧道、原库、任务和手机。
- 首开四文件加密、副本回放/迁移、独立custody与完整行/操作认证已整合。
- 隐藏会话正常关机认证清停、超时不造clean、异常后自动检查恢复。
- DPAPI+scrypt/AES-GCM口令备份，默认每天/30天，可配置外部密文镜像；Tailscale私钥按决定排除。
- 固定源9553cd2b整组604tests/603pass/0fail/0cancel/1既有环境skip，六类演练全过。
- 新43库存manifest 08cc28a2e694f663…；Node25+PS16语法/独立真实启动清停烟测68,500ms过。
- 生产stdin BOM真实PS5.1红→绿，三编码两帧/失败恢复；相邻38/38与本组新回归通过。
- 白板save屏障5/5、相邻195/195；plainPath/ACL逐字保留、生产timeout不改。
- CI临时模块搜索可恢复作用域14/14含23状态；1060两次Windows151/151、13checks全绿，原10s门槛通过、目录/registry还原。
- 最终新交付152项Windows、不同SID口令真实还原和全部checks以同PR精确head回执登记；全绿后暂停，不合并不部署。
- 失败与旧beed证据保留，真实OS关机/实体换机/生产网络和手机Gate仍另计。
---

## 2026-10-06 — PR14 CI 复核返修与自动运行续作
- 保持 codex/core-deploy-readiness-20261006；用户仅通过此前备份/真实还原/退回说明，暂不合并或部署。
- 两次 Windows CI 的短 TEMP 别名及 elevated 默认 owner 根因限定在夹具/CI 修复，生产检查未放宽。
- 白板空标题/H1 失败改为等待真实保存回执，验证保存阻塞时编辑器不关闭；精确5/5、相邻195/195。
- Node原四套件86/86及真实短路径/链接测试3/3；精确远端检查随本提交等待，不提前宣称绿色。
- 自动关机/登录恢复、旧v4副本接管、口令包与每天备份继续在隔离合成环境实现；不触碰现役/原库/任务/手机。
---

## 2026-10-06 — schema6 生命周期与恢复工程
- 从已合入PR13的v3-lab@90f23ce1隔离，整合固定Windows Job/guardian、认证清停和原址重开校验。
- 恢复只接受真实持锁能力；库外认证最新head拒绝旧DB/旧回执/旧floor一起回退。
- 完整旧运行清单AES256GCM流式加密验证，backup/recovery独立DPAPI保管，不写明文密钥或归档。
- 固定包从同一真实Git提交读34项库存；默认单legacy_b3上传器、jobs/activity关闭；新增Windows专项CI。
- 主窗最终211/211、0失败/跳过；34项精确候选烟测50.534秒，进程/Job/锁闭合。
- 旧v4首次非优雅停止/SQLite恢复需独立adoption接线；方案已写入runbook，本轮仍拒绝无凭据接管。
- 新增认证后隔离还原和Core只读监听；九类52项密文实际恢复，6库全部表/52文件一致。
- Tailscale机器身份拒读、旧v4首接/关机/生产自启仍缺；调试邮件可先关闭，影响已写一页操作单。
- 本轮整包/真实还原后推草稿PR暂停审核；现役Core/MCP/47862、原库与主力手机未改。
---

## 2026-10-06 — PR13 授权源码合入
- 用户确认后普通合入 PR13：v3-lab@90f23ce1；五类精确head检查全部成功。
- 已测head为3ec7b1d6；合并树与已测树完全一致，正式源码副本仅快进且工作区干净。
- Linux全套2852过/0红/20既有跳；Windows构建/集成通过，本机502项通过的源码未变。
- 合并回执单独留在原codex任务分支；无追加主线提交、线上部署、手机安装或原库升级。
- 下一步仍为补齐生产supervisor/恢复floor/完整运行配置保全，再取得部署及真机独立授权。
---

## 2026-10-06 — PREDEPLOY 审计后兼容修复
- 核实 B3 与正式副本同根、与 D 私人旧谱系可达提交零交集；敏感路径/字面凭据筛查后推同名备份分支。
- PR12 精确 head 五类 CI 通过后普通合入 v3-lab@64aea693，手机与服务仍保持原候选。
- Drift61/62 逐字采用 B3，保留旧迁移；后续从63起，真实62副本两次打开且140表数据/列保全；隔离候选重开/恢复只读门槛同步62。
- schema6 源码保全受限 transcript、当前 credential grant 和72 replay；手机每轮仅选 B3 或 PR10 上传路径。
- 补回毫秒/序号聊天排序及真正新增 feed 的 UI 通知和既有 backlog 调度，不产生回复或新 outbox。
- 捕获收支卡投影到现有账本；同源修订复用行，删捕获清属主行；day_get 按独立读权限返回标题。
- 47862 保留到真实 captures 闭环 Gate；消费者切换用来源 adoption、短租约与 fencing，旧 worker 不能再写。
- Core 真副本4→5→6保全身份/旧表/grant/72绑定，原始手机/Core/外置授权已有本机加密且恢复校验的备份。
- 固定 schema6 包装仅离线候选与只读预检；生产 supervisor、独立恢复 floor 和部署/真机 Gate 仍分开。
- 白板离屏/旧layout夹具保留原预算并验证真实命中，最终本机Flutter再次502/502、Node组合167/167；重建APK与同B3签名核验通过，失败历史和PR精确head检查见[主窗验收](docs/development/handoffs/POST_AUDIT_SOURCE_ACCEPTANCE_20261006.md)，未安装或部署。
---

## 2026-10-06 — 数据中枢并行源码与 W7 存储前置
- 从8dde12b3隔离派发W3领域MCP、W4记一下、W5今天/本周；主窗顺序整合共享入口。
- W7用逐记录/修正/操作kv行替代整块JSON，事务迁移保留ID/op/回执；删除本机记录清目标修正文。
- 切shadow/core前持久退役该域本地判重，冷启动Organizer与Finance共用事务旗标。
- 强化Windows OS-kill夹具，验证实际SQLite写入VM的终止回执，避免只杀CLI壳。
- 另开用户指定只读调查；报告仅提交独立分支，现役Core功能和B3手机DB兼容缺口单列。
- 复核修正暖启动锁页下录音、空捕获引擎清提醒、账户重建旧DB引用，补真实页面和双SQLite连接回归。
- 另修后台草稿丢失和SQLite竞争后不能重试；保留文本/ID、手动重录、无改行写锁先行。
- 最终Flutter235/235、Node172/172；新模块分析无问题，共享旧43条诊断增量0；同套Node接入CI。
- 合成UI截图已验；Kotlin任务成功，完整Android APK在JNI/CMake环境阶段失败，未产出安装包。
- 当前为任务分支源码候选，完整CI按PR回执；未合入主线、部署、升级原库或安装手机。
---

## 2026-10-05 — PR9/PR10 用户改卡与捕获生命周期返修

**改卡**：以本轮真实用户消息 sync_id 绑定 user_via_agent 授权；缺授权明确失败，日程勾完成后委托撤销可成功。
**捕获**：同源新版本更新原卡ID；明确删除清未改产出，用户改卡保留并提供中文提示；提取竞态及投影/FTS/ledger/ack同事务。
**验证**：Flutter组合118/118（新改卡7、生命周期19）、Core业务14/14、相关分析无问题；合成SQLite重开及既有9个OS-kill边界通过。
**前置**：W3切i_remember前合入；W4侧键生活事实按ADR12交Organizer；W7按记录存储、未归类与切换前关闭启动去重写入规划。
**边界**：按记录存储/去重退役仍待实现；保护卡来源原话保留，自动审批拒绝额外清空后已停止；未操作真实库/服务或安装手机。
**交接**：[主窗验收](docs/development/handoffs/PR9_PR10_REVIEW_FIXES_MAIN_ACCEPTANCE_20261005.md)。

---
## 2026-10-05 — 手机领域基础与真实 Core 互通验收

**源码**：基于W1合并及W2 PR#9已验a00112e8；通用outbox/副本/cursor/开关、companion队列、actor更正、显式capture消费与召回接线。
**复核**：修复wire毫秒、canonical数字、稀疏merge回执/目标存活、正文/provenance清理及旧回执/完成后merge目标版本下限；未改旧强断言。
**验证**：主窗114/114，含9个真实OS-kill SQLite边界和AppDatabase事务；相关分析无问题，19源码测试前后守卫一致。
**互通**：实际Dart/Node HTTP 5/5，含接受后丢响应、两页snapshot、丢merge回执、完成后新入队base7→8及永久墓碑；21源码绑定。
**边界**：默认空配置/phone，不启用业务或改运行库；页面、全部业务adapter、模型触发、影子对账/回滚和真机Gate尚未完成。
**下游**：W3领域MCP、W4捕获页/入口、W5今日/本周页按约定可并行源码实现；现役MCP/Core部署须先对齐并保全固定v4功能。
**交接**：[手机基础主窗验收](docs/development/handoffs/W7_FOUNDATION_MAIN_ACCEPTANCE_20261005.md)。

---
## 2026-10-05 — W1 合入与 W2 四业务域源码验收

**主线**：42旧失败修复PR#7合入38ed6b88；W1 PR#8五类head检查全过，普通合入dc29fd5e，合并树等于已测树。
**W2**：四业务域、版本绑定hooks、服务端派生时间、最小派生引用及受控本机adoption；notes/WI导入默认dry-run，业务注册默认off。
**验证**：四根递归42文件653过/0红/1原有平台跳，135源码守卫一致；真实Core HTTP业务测试通过。
**既有诊断**：保留首轮570项中1叶子+1父级守护失败；只补断言消息并原文重建，补消息后定向4/4，未改生产守护或放宽断言。
**边界**：未导入真实业务数据、启用领域、升级原库、切换服务或安装手机；固定v4功能、旧传输receipt/周日映射仍需另验。
**下游**：W7基础独立源码互通验收；W3/W4/W5可并行实施，运行MCP对齐为部署前置。
**交接**：[W2主窗验收](docs/development/handoffs/W2_MAIN_ACCEPTANCE_20261005.md)。

---
## 2026-10-05 — W1与42组合复验及最终副本链

**源码**：42修复提交6895e86b、PR#7；W1从同基线组合，原两个工作副本保留。
**验证**：全部递归31文件507过/0红/1原有跳，pin夹具专项7/7，前后源码守卫一致，生产pin和W0权限负例保留。
**授权演练**：按最终组合13源码重新取得真实schema4只读一致副本，受控派生空activity5→6通过；八表/身份/replay保全，加密备份/明文清理完成。
**边界**：原库仍4、服务运行；没有生产切换/原库升级/凭据签发/手机安装，真实activity历史及固定v4功能兼容另验。
**下游**：W2核对业务schema与受控导入/校验；W7-0独立实现通用outbox和真实caller；客户端A18/A20待实际验收。
**交接**：[组合主窗验收](docs/development/handoffs/W1_COMBINED_MAIN_ACCEPTANCE_20261005.md)。

---
## 2026-10-05 — 分派主窗验收与授权副本链演练

**42旧失败**：原修复副本主窗260过/0红/1既有跳；移植到当前v3-lab同16文件262过/0红/1既有跳，保留W0两项frontend负例，无新增skip/屏蔽。
**其他包**：WI独立12/12；WL指令/链接通过；W6修正active→待办确定映射；MCP修正EOL文本/精确字节表述、独立125/125，线上切换未执行。
**授权/方法**：现役库只读核实schema4；用户明确追加批准一致副本4→5→6，RO事务/backup API快照、受控空activity派生、正式副本适配器通过。
**保全**：原八表DDL/行/序号、node/cursor/replay元数据保留；自动加密备份验证、明文清理完成，原库仍4且Core/MCP运行。
**边界**：只验数据库内容保全，现役transcript/replay功能和已有真实activity历史未验；未提交/合入候选、切换服务或安装手机。
**下一步**：先集成42修复，再W1组合复验与PR；W2接通用框架，W7-0/W4/W5可按约定假实现并行，W3先完成MCP对齐。
**交接**：[分派验收](docs/development/handoffs/DISPATCH_ACCEPTANCE_20261005.md)、[副本链](docs/development/handoffs/W1_R01_REAL_COPY_VALIDATION_20261005.md)。

---
## 2026-10-05 — W1 确认后实现与主窗验收

**结果**：用户确认接口约定；领域引擎、范围主体、冲突/判重/合并、墓碑/清正文、认证快照/ack、离线迁移/备份清理和手机 companion 授权已形成候选。
**复核**：补领域独立序号、判重关联正文清理、历史操作完整权限、影子保留、同步缓存限额、身份/schema/role锁存；旧路由正文时序回归已修。
**验证**：新专项111/111；W0同18文件344过/0红/1既有跳；源码语法、diff与链接核查。客户端A18/A20留W4，真实schema5副本R01待独立授权。
**主线**：W0 PR#5及happy整枝PR#6已普通合入v3-lab@6508f1ab，PR#6五项head检查成功；W1隔离diff未提交/合入/部署。
**并行**：W6获批聚合/四域映射交付；MCP保全/候选通过，实际Core固定v4带transcript/replay须先保功能，远程MCP切换待该窗授权。
**交接**：[W1实现](docs/development/handoffs/W1_DOMAIN_IMPLEMENTATION_20261005.md)、[派发](docs/development/handoffs/PERSONAL_DATA_HUB_DISPATCH_NEXT_20261005.md)。未读取真实副本、升级运行库或安装手机。

---
## 2026-10-05 — W1 接口草案与两窗独立派发

**产出**：[W1 接口约定](docs/development/I_CORE_DOMAIN_CONTRACT.md)覆盖记录/操作、权限、冲突、删除清理、同步恢复、领域开关、schema 升级和合成验收矩阵，标待用户确认。
**复核**：独立协议审核后补齐 merge 第三条引用记录的权限/版本/回执、外部 purge 状态转换及 413/409 优先级；链接和文本检查通过，未运行代码测试。
**并行**：用户要求的 W6 剩余项与 MCP 对齐两窗已创建并有 active 回执，所有权与授权边界见[新派发](docs/development/handoffs/PERSONAL_DATA_HUB_DISPATCH_NEXT_20261005.md)。
**决定**：W1 开始约定阶段；任务卡规定用户确认后写代码，W3/W4/W5/W7-0 仍待接口定稿。真实数据只读计数与运行切换均未执行。
**整合**：W0 PR #5 已合入，happy 整枝候选 PR #6 的检查和远端完成状态分别记录，不将候选等同部署。

---
## 2026-10-05 — i_core 42 项旧失败主窗验收

**目标**：逐项修复旧失败并在当前 v3-lab 隔离副本验收，保留 W0 已合入权限负例。
**结果**：原修复副本主窗 260 过/0 红/1 既有跳；当前 6508f1ab 同 16 文件 262 过/0 红/1 既有跳；未新增 skip 或屏蔽。
**边界**：公开合成 schema4 夹具不等于缺失旧二进制兼容；R3 固定源码字节/生产守卫保留，未动现役服务或真实库。
**交付**：[主窗验收](docs/development/handoffs/I_CORE_TEST_DEBT_MAIN_ACCEPTANCE_20261005.md)，用户已确认继续提交/PR/集成；合入回执另记，W1组合及运行发布另验。

---
## 2026-10-05 — W0 已合入、happy 整枝集成与 W1 启动

**结果**：用户确认后，PR #5 已普通合入 v3-lab@85849794（head cb2a6c8c）；本次从此基线普通合并 happy-einstein@5447c5c4 的全部历史与规划文档。
**整合**：保留 W0 源码、合成测试和 42 项旧失败清单；DEVLOG 两线记录同时保留，修正 ADR 重复表格及已确认删除规则的旧文。
**决定**：用户最新指令解除 W1 暂缓；W1 先交接口约定，按任务卡确认后实现；W6 决定已确认，剩四域映射、授权只读计数、本机核实。
**并行**：另开 W6 与 MCP 对齐窗口；运行目录两处旧 Core、三处已保存补丁须重新核实，更新前保全运行源差异。
**验证**：本次仅文档变更；检查 diff、链接、冲突标记和项目状态，源码树相对 W0 不变。W0 的 42 项旧债继续由独立窗口修复，其候选尚未合入。
**边界**：未部署、未迁移或读取真实数据，未安装手机；本候选远端合入以 PR 回执为准。
**交接**：[整枝集成](docs/development/handoffs/HAPPY_BRANCH_INTEGRATION_20261005.md)。

---
## 2026-10-05 — W0 收尾与 i_core 旧失败独立修复

**目标**：按用户新决定收尾 W0，逐项说明 42 项基线失败，保存运行差异，另开修复窗口。
**源码**：两处运行 Core 为旧版；三处通用补丁归属 2004d3b8 / 6ab0278a / 05112dde，选择性收入 W0 和合成测试，保留前端权限保护，无新增 transcript/schema。
**验证**：当前接口 344 过/0 红/1 既有跳；递归 353 过/42 红/1 跳，本轮补丁复测也与基线的 42 条失败名称逐项一致，新增失败为 0；不报全绿。
**旧债**：42 项清单已落文档/JSON；独立修复任务 01a10b3e-cb9f-7ed0-9476-a81cc05ffdd5 已启动，逐项修代码或更新过时测试，不跳过、不屏蔽。
**决定**：W1 明确暂缓；WI/WL 保持现有独立进度。W0 新候选复验后转 ready，再请求合入，不自动合并或部署。
**交接**：[W0](docs/development/handoffs/W0_INTEGRATION_20261005.md)、[运行更新](docs/development/handoffs/W0_RUNTIME_UPDATE_20261005.md)、[旧失败清单](docs/development/handoffs/W0_BASELINE_FAILURES_20261005.md)。

---
## 2026-10-05 — v3-lab 基线测试对照

**目标**：按用户要求在 v3-lab 单独复跑 W0 同套验证，并核对规划下一步。
**本机**：远端 f605d501 首跑216过/43红/1跳；完整顺序复跑217过/42红/1跳，失败清单与W0逐项相同。额外快照断言隔离及顺序均通过，首跑统计保留。
**CI**：v3-lab 独立运行37282048605四组全通过；Flutter2568过/20跳，Windows集成4/4、文件锁31/31。未合入或部署。
**下一步**：W0 测试债和运行一致性仍需收口，当时顺序为合入后派发 W1；已由用户最新决定覆盖为 W1 暂缓，不自动释放。
**交接**：[基线对照](docs/development/handoffs/V3_BASELINE_TEST_COMPARISON_20261005.md)；日志留本机，既有工作树与真实数据保留。

---
## 2026-10-05 — 个人数据中枢 ADR 全部确认并同步改文

**用户确认**：ADR 第 1.3 节七条冲突按推荐处理，第 11 节其余决定按推荐；ADR 状态改为已确认。
**改文**：PRODUCT_ROADMAP（宿主是随身笔记本、W4/W5/W7-0 例外、手机作为指定执行者、§7 新增生活数据领域行）；CORE_SYNC_DATA_INVENTORY 改"单一执行者"；B3 §3/§7、QUICK_CAPTURE 标注被 ADR 替代的部分；总规划第 2 节现状表更正；新增 Gate 1A-0 生活领域附录（冻结的 32 行未改）。
**下一步**：W0（PR #5）与本分支合入 v3-lab 后，派发 W1 先交接口约定；W6 剩余的映射表、只读统计和本机核实需在电脑上做。只改文档。

---
## 2026-10-05 — 个人数据中枢 ADR 第二轮：用户三项决定与 W6 合并

**用户决定**：i_core 留在随身带去上海的笔记本（除睡觉外常开），不上云；手机生成的林埃回复写入 i_core；i_remember 记录迁入 i_core。
**W6 合并**：用户发来的 W6 草案与交接收进 `data-authority-preflight/`；ADR 新增第 12 节逐项对照。采纳分类三步、收支收窄、睡眠多来源、一次只切一个领域、切换前冻结、切换后优先往前修；冲突规则保留字段级合并，加连带字段组，删除/恢复/合并不自动合并。经期移到睡眠之前。
**冲突**：ADR 第 1.3 节给 C1–C7 每条写了推荐处理，仍待用户确认后由 W6 改文。只改文档。

---
## 2026-10-05 — 个人数据中枢 ADR 与任务卡修订

**目标**：按用户确认的三条原则（i_core 唯一权威；思源只管成篇文字；手机 AI 处理留在手机、数据以 i_core 为准），想清楚个人数据中枢怎么做。只写设计，未改代码、未动数据。
**产出**：新增[个人数据中枢 ADR](docs/development/PERSONAL_DATA_HUB_ADR_20261005.md)：以代码为准的现状盘点，宿主可用性、可变记录同步、执行位置、权限、迁移顺序、规划与"记一下"六组决定，每组 2～3 个选项和推荐；[总规划](docs/development/PERSONAL_DATA_HUB_PLAN_20261005.md)的 W1、W2、W5、W6、W7 卡按 ADR 改写，W3、W4、W8 的受影响处列在文首。
**关键发现**：手机上林埃的回复不进 i_core；记忆卡删除是硬删除、编辑不更新 updatedAt、`user_corrections` 无写入方；i_remember 记录的手机拉取端未实现；i_core、i_remote_mcp、隧道都在同一台电脑，电脑一关三者同停。
**推荐要点**：宿主先留电脑、到上海实测后再定是否搬常开主机；i_core 分配版本 + 字段级合并，用户修改优先，两个用户冲突进待处理；30 天墓碑；先建记一下、规划，第一个搬家的手机数据是收支；三种"记一下"并成一个收件箱。
**边界**：与 PRODUCT_ROADMAP 第 77/80/92 行、CORE_SYNC_DATA_INVENTORY、B3 决定 2 有冲突，列为待拍板，未改原文。ADR 第 11 节共 20 项待用户拍板；W6 本机草案和 WI 本机文件未推送，未能对照。基线 codex/w0-integrate@842a3e9。

---
## 2026-10-05 — 个人数据中枢首批派发与本地交付

**目标**：读取 053000d 总规划，按依赖同时推进 W0、WI、WL、W6。
**W0**：从远端 v3-lab@f605d501 按序普通合并三个指定分支，源码候选 9b23d511；文档冲突保留各线记录。当前 API 316 过、1 跳；递归历史套件 42 红，未报全绿。
**WI**：本地文件存储与安装工具已交付，主窗复跑 12/12；首次本机空初始化通过，今日单诚实标待补充，真实排程待事项和容量。
**WL**：学习导师模板、可用学习块和结果接口已复核；先学后测、只学未测、考官/录音规则闭合，未安装到学习目录。
**W6**：权威决定草案及 17 项待确认表已交付，核对链接与关键源码事实；未迁移数据。
**边界**：三个独立包仍为各分支本地 diff。运行 MCP 磁盘五个源码哈希与 W0 不同；未部署。用户已明确允许上传，codex/w0-integrate@842a3e9a 已推送并创建草稿 PR #5；CI 四组全通过，Flutter 全量 2568 过、20 跳，Windows 集成 4/4、文件锁 31/31；v3-lab 未合入。
**后续**：W0 合入后 W1 先交约定；约定确认才释放 W3/W4/W5；W7 等 W1 和 W6 决定。详见[派发表](docs/development/handoffs/PERSONAL_DATA_HUB_DISPATCH_20261005.md)。

---
## 2026-10-05 — 思源规划助手：动态配额与队列

**目标**：用户不画待办、每天空闲时间不确定，需要一个能随时调整的个人规划系统。
**做法**：新增 `tools/life_planner/`。规划数据只放思源"规划"数据库；手机用 Tasker 一键语音捕获进思源，dot 只负责过单、记事、收工；Codex 负责分诊、出今日单、本周账、周复盘和 Mermaid 全局地图。
**动态调整**：所有事按块计量（深块、长块、语音块），每条主线每周定下限和目标；今日单是排好顺序的队列，只有定时的事才写钟点。容量按"用户说的 > 两周实际中位数 > 默认值"取，中午、傍晚各刷新一次。下限保不住、或连续两周没到下限时，交给用户拍板；欠账只滚一周。
**统筹**：新增[总规划统筹交接](docs/development/handoffs/LIFE_PLAN_COORDINATION_20261005.md)，把教招、日语纳入配额，并约定学习线接口：规划助手写 `study-quota.md`，学习导师每天准备"可用学习块"。
**边界**：仓库里只放模板，真实计划只放在本机；未改 `tools/siyuan_tutor/`；思源关联字段、手机端内核访问、Tasker 语音识别均未实测。

---

## 2026-10-04 — 思源学习导师首次实测修订

**实测**：dot 已连电脑、读对学习单、写入 inbox；首次通话除语速外顺畅，语速调慢后一两分钟内回弹。
**修订**：`TUTOR_RULES.md` 新增全程慢速规则（短句、日语句子说两遍、被提醒后保持到结束）与结果里的逐条纠正；`STUDY_AGENTS.md` 链接改为思源块引用 / Markdown 链接，入账时把纠正写进学习记录。纯文档，未构建。

---

## 2026-10-04 — 学习系统：思源学习导师 + dot 语音带练

**决定**：思源作知识库与学习账本，FlexNote 只做可视化，dot 作语音带练前端（过渡期 Tasker 模拟来电）；不追求 all-in-one，学习单不经 i_core。
**交付**：`tools/siyuan_tutor/`（f76da90）：Codex 导师指令（思源数据库账本、间隔复习、入账、每日学习单 → 思源 + `today.md`、不删除边界）、语音规则 `TUTOR_RULES.md`、日语科目表、设置说明（Codex 工具白名单、定时 `codex exec`、dot 指令）。
**依据**：用户提供的思源 3.8.6 MCP 工具清单；内置 MCP 地址与 Bearer API Token 鉴权已核对源码。dot 仅能由用户发起通话、只用官方插件，故经本机文件交接。
**未完**：本机初始化与账本写法实测、dot 首次通话、Tasker 来电配置；看板思源插件尚为提议。纯文档，未构建。

---

## 2026-10-03 — B3 写回修订：每轮两次调用 + 补记 + 近似去重

**交付**：按 Lynx 决定，`i_chat_turn` 增加 `phase`：回答前 start 交用户原话取上下文，回复写完后 end 交回复原文，最后一条回复不再丢失；漏调轮次照写并带 `frontend_backfill` 补记标记，时间在前后两条间插值；长文本用不可还原的 MinHash 指纹做近似去重；返回 `last_recorded`。
**验证**：i_remote_mcp 71/71 通过（含真实 i_core + 读取层 + MCP + OAuth 端到端）。i_core 与读取层未改。
**未完**：Codex 重新合入 i_remote_mcp、重启，换 Project 指令；手机端显示“补记”。浏览器扩展兜底待一周反馈后定。

---

## 2026-10-03 — B3 写回：i_chat_turn / i_remember

**交付**：i_remote_mcp 新增 `i_chat_turn`（每轮写回双方原文，内容对齐去重、漏轮补交、本机账本重试）与 `i_remember`（本机账本可真删，手机经本机拉取通道取走直接入卡）；OAuth 新增 `i.write`，需重新授权；Project 指令改为每轮先 `i_chat_turn`。
**i_core / 读取层**：新增受限 `external-frontend` 设备身份（可写 user/companion、不能读 feed、不触发回复，不改 schema）；policy 新增 `messages.auto_share_origins`，只绕过放行清单，私密规则优先。
**决定**：Lynx 选定前端身份路径、记录只存本机可真删、claude_web 默认出站过滤关键词、记录无需确认直接入卡。设计见 docs/development/B3_WRITEBACK_DESIGN.md。
**验证**：i_remote_mcp 67/67、i_memory 35/35 通过（含真实 i_core + 读取层 + MCP + OAuth 合成端到端）；i_core 新增 2 项通过，全量 54 项 activity fixture 失败为既有基线（改动前同为 180/54）。
**未完**：本机部署、配对、policy 开关、claude.ai 重新授权与 Project 指令、Flutter 显示与记录入卡、真人验收由 Codex 本机执行。

---

## 2026-10-03 — B2.3 固定隧道部署与脱敏日志

**交付**：正式 remote MCP 切换到自有域名的 Cloudflare 固定隧道；隧道由 Windows Auto/LocalSystem 服务运行，MCP 保留登录自启。旧令牌已撤销，口令不变。
**诊断**：HTTP/RPC 每行增加 UTC 时间与固定 UA 家族；授权 callback/resource/Origin 和工具结果只记白名单摘要，不记凭据、原始 UA、参数、内容或异常。OAuth/MCP 协议行为未变。
**验证**：本分支合成回归 66 项通过，实际运行副本回归 74 项通过；本机 401 挑战头与两份 200 元数据均使用新 issuer。隧道服务运行、4 条边缘连接；未做重启验收。
**边界**：真实配置、凭据、数据库、策略与日志均留本机；既有私密读取层保留。公网复测、正式 claude.ai 授权与两题真人验收待完成，Funnel 及其他映射暂留。

---

## 2026-10-03 — B2.3 入口 A/B：Funnel 不通，改 Cloudflare 固定隧道

**现象**：claude.ai 经 Tailscale Funnel `:10000` 多次 "Couldn't reach"，同期 12 国公共节点均可达，服务端规范检查无缺项。
**对照**：同一服务经 Cloudflare 临时隧道（443）完成 POST /register 201 与口令页，测试实例与隧道已关闭。
**决定**：长期入口用 Cloudflare 固定隧道 + 自有域名；Funnel 不再作 claude.ai 入口。纯文档，未改代码。

## 2026-10-03 — B1 本机审核读取层源码同步

**交付**：从约定基线 2a27f7d7 在 codex/continuity-b1-local-policy 分支同步私密消息 ID、消息/卡片正向 ID 清单与内容 SHA-256 放行。导出纯哈希函数供本机审核复用。
**行为**：私密排除优先；显式空清单/映射全部拒绝；未审核新增 ID 或已放行 ID 的内容修订不出站；字段省略兼容旧策略。更新 policy 后须重新打开模型。
**验证**：i_memory 与 remote MCP 合成回归 74/74 通过，覆盖大清单、所有读取出口及远程文本/结构化投影；集成测试显式使用合成身份。
**边界**：仅同步通用代码、合成测试和接口说明，真实 policy、关键词、ID/哈希清单、数据库、审批、日志与筛查脚本均不提交；既有正式服务和当前工作分支不变，B3 写回未实现。

---

## 2026-10-02 — B1×B2 整合复核 + 学习导师 A6 修订

**整合**：合入 `tools/i_memory/` 与 `tools/i_remote_mcp/` 两个并行会话；新增消息级 `private_keywords`；OAuth 回调默认只收 claude.ai（额外回调走环境变量），修复注册校验回调参数错位导致的 500。
**验证**：新增 B1×B2 集成测试（真实读取层 + MCP + OAuth，私密不出站）；`node --test` 60 项全过。
**A6**：按 Codex 冒烟反馈修订 `STUDY_AGENTS.md`（题卡作答、重做、不会≠答错、先定位再检索、位置类型区分）。
**未完**：B0.2 私密规则、B1.1/B1.4 真实导入、B2.3 Funnel 部署、B2.4 claude.ai 接入由本机执行。

---

## 2026-10-02 — 任务 B2.1/B2.2：claude.ai 远程只读 MCP

**交付**：`tools/i_remote_mcp/`：Streamable HTTP MCP（`/mcp`，2025-06-18/03-26）+ 单用户 OAuth 2.1（DCR、口令页、PKCE S256、refresh 轮换、令牌只存哈希、口令限速）；只开放 `i_context`、`i_recall`，输出白名单投影。
**数据**：经 `tools/i_memory/i_memory_read.mjs` 的 `openReadModel` 懒加载读取；测试用 fake readModel，36 项 `node --test` 通过。另交付 Project 指令 `CLAUDE_PROJECT_INSTRUCTIONS.md`。
**需实测**：claude.ai 回调/`resource`/Origin 实际值、仅 JSON 无 SSE 是否被接受、Funnel 部署（B2.3）。未构建 App。

---

## 2026-10-02 — 任务 B1.2/B1.3：i_memory 记忆快照与出站策略

**交付**：`tools/i_memory/`：V3 记忆卡快照导入（默认 dry-run，整体替换，FTS5 trigram）、`policy.json` 出站策略（fail closed）、`openReadModel` 只读接口。
**验证**：`node --test tools/i_memory/*.test.mjs` 18 项通过，全部合成 fixture；未改 i_core 与 lib，未碰真实数据。
**未完**：B1.4 真实导出、导入与私密配置由 Codex 在本机执行，步骤见 README。

---

## 2026-10-02 — 任务 A4：FlexNote 学习导师模板

**交付**：`tools/flexnote_tutor/`：Codex 学习导师指令、科目表与设置说明，按 FlexNote 1.1.56 实际 MCP 工具编写（已核对工具名）。
**约定**：从知识库现出新题并注明出处；学习记录卡 + 标签属性记薄弱点和掌握度；只新建、不改原笔记、不删除。
**限制**：MCP 只操作当前打开空间、仅本机；教综拆解资料待导入（A4.5），不进 GitHub。纯文档，未构建。

---

## 2026-10-02 — 方向调整：白板停开发，FlexNote × 三端串联任务单

**决定**：白板工作台停止开发，知识库与学习改用 FlexNote + Codex（MCP）；Here I Am 只保留时间线、记忆与身份。
**任务单**：FlexNote 接入 Codex（A），Claude 网页 × 手机 App ×可选 ChatGPT 串联（B0–B5），按 [你]/[Codex]/[Claude] 分工。
**边界**：轻量通道，仅本人使用；私密会话不出站；真实数据与令牌不进 GitHub。纯文档，未构建。
**交接**：[任务单](docs/development/PLAN_20261002_FLEXNOTE_AND_THREE_FRONTEND_CONTINUITY.md)。

---

## 2026-10-02 — 桌面白板工作台暂停收尾

**决定**：用户因整体计划调整，暂停白板工作台开发，要求停在可随时重新接续的完整收尾状态。
**收尾**：新增[工作台暂停收尾](docs/development/whiteboard-workstreams/WORKBENCH_PAUSE_20261002.md)作为唯一接续入口，写明已完成项、未完项与接续步骤。AGENTS 改为暂停规则与现行 Ollama fail-closed 描述；路线图、Goal、工作流目录与项目当前态加暂停指引。
**清理**：合入后 `v3-lab` 的 CI 有一个编辑器保存重试测试等待上限过短（约 0.6 秒），已放宽到约 5 秒，成功即退出。另取消对已合并 PR #2 的订阅。确认无定时任务、无未提交改动。
**边界**：未删旧原生隔离代码，未构建、安装或发布，未触碰真实数据。

---

## 2026-10-02 — 白板 AI 验收改为脚本化模型自动重放

**目标**：Goal 1 的 AI 白板真人 Gate 改由机器每次 push 重放，真人不再逐项点验客观行为。
**做法**：新增 `test/acceptance/`：脚本化模型按 App Server 事件协议发工具调用、等宿主回应再回复；聊天窗口、用户消息持久化、生产会话组合与白板工具、画布路由、文件型 SQLite 均为生产路径。
**场景**：P4 真人 Gate 全序列——创建、改正文、标签、相对移动、选中后加宽、旧撤销被拒且令牌保留、按序撤销、移除不删卡、关库重开后持久撤销；每步核对回执、行动卡、画布、数据库。
**验证**：单次约 5 秒，连跑 5 次全过；临时改坏撤销顺序检查、恢复 R19 选区误判各自使场景失败，恢复后通过。已加入 CI 白板阻断作业。
**边界**：真实模型措辞与判断仍属 L3（Ollama/Codex 手动或测试机），口吻与视觉仍属 L4；未构建 App。

---

## 2026-10-02 — 既有 20 个红测试清零，全量套件改为阻断

**做法**：逐个判定是测试过时还是代码缺陷，按设计意图修代码或改测试，不跳过回避。
**真缺陷（改代码）**：早期更新卡与设置页语言面板的背景未放在 Material 上（前者 debug 下直接报错，后者点按水波被遮）；头像未缓存时把任何网络响应当 SVG 解析，离线或错误页报 Invalid SVG；输入框底部按钮行在窄屏溢出，导致测试卡死 10 分钟；英文问号/感叹号后合并气泡丢空格；记忆检索同义词组缺「做完」「换了」。
**测试过时（改测试）**：加载历史时已有意去掉持久化工具调用；哄睡提示统一用 `[whispers]`；仅 GPS 坐标时已改为注入并禁止编造地名；备份页新增云端开关；数字与单位合并渲染；列表项需滚动可见；共享偏好与设备身份未重置；测试内真实异步写文件挂起。
**平台**：两项 outbox 测试依赖 Windows 每句柄文件锁，Linux 跳过并移入 Windows CI 作业。
**验证**：全量 Flutter 2569 过、18 跳、0 红（此前 20 红，含 1 个 10 分钟卡死）；改动文件 analyze 无问题。
**边界**：未构建或安装 App；视觉改动（按钮可缩略、水波可见）需真人看时顺带确认。

---

## 2026-10-02 — 验证规则改为机器优先（用户确认提交）

**决定**：用户明确要求提交此前被自动权限审查拦下的规则补丁。
**内容**：AGENTS 与协作协议改为四层验证（CI 自动层、无人值守 L3、真人只异步看主观项），自动场景失败不中止，真人结论按受影响路径沿用；新增无人值守环境常设授权，真实数据、合入 `v3-lab`、发布与生产启用仍需询问。新增[无人值守验证](docs/development/UNATTENDED_VERIFICATION.md)与备用电脑清单。
**边界**：只改规则与文档，产品代码未变。

---

## 2026-10-02 — P6 长任务改走 Ollama 纯文本

**决定**：用户确认长任务改用 Ollama（已订阅云端模型），简化优先。
**做法**：新增应用内 Ollama 网关，每次尝试是一个不带工具的 `/api/chat` 流式请求，接入原执行引擎（持久化 / 租约 / 暂停恢复取消重试不变）；生产默认使用它，未设置 `HIA_TASK_OLLAMA_MODEL` 时 fail-closed，任务保持 pending。
**效果**：生产长任务不再依赖 Codex CLI 文字 profile、WFP / Job / 提权 helper 与 Witness，没有 UAC 弹窗；停止在进程内可确认。
**验证**：新增网关测试 12/12（本地假 Ollama 走真实 HTTP 流 + 真实引擎与内存库）；workbench_ai / desktop / P6 入口相邻 494 过 11 跳；改动文件 analyze 无问题。GitHub `Ollama live check` 在 runner 上用真 Ollama 与 `qwen2.5:1.5b` 经生产网关跑完一个真实长任务，3 秒完成，结果精确为 1–30。
**边界**：未在真实 App 内跑长任务；旧原生链路保留不删；AGENTS 中长任务规则的改写留给用户。交接见 [P6 Ollama](docs/development/whiteboard-workstreams/P6_OLLAMA_TEXT_TASKS_20261002.md)。

---

## 2026-10-02 — 无人值守验证第一步：GitHub CI

**目标**：白板 / 工作台自动检查改为每次 push 在 GitHub 托管机器上运行，不占主电脑、不等人授权。
**做法**：新增 `ci.yml`：Linux 阻断跑白板与工作台 Flutter 套件、平台无关 Bridge Node 测试，全量 Flutter 仅提示；Windows 跑关键检查、Debug 构建与 4 个 hermetic 白板集成测试并上传截图。
**修复**：字体测试与霞鹜文楷许可决定对齐；联网冒烟测试需 `HIA_NETWORK_SMOKE=1`；图片导入测试改用 10 秒真实时间上限。
**验证**：云端 Linux（Flutter 3.44.0 / Node 24.14.1）白板与工作台 114 文件 1345 用例原有 3 红，修复后 3 文件 41 过 1 跳；Bridge 33 文件 524 过；关键检查 3/3；改动文件 analyze 无问题。
**CI 首跑**：Linux 阻断与 Bridge 作业通过；Windows 关键检查与 Debug 构建通过（4 分 47 秒），4 个集成测试 3 过，UI-0 三视口截图 27 张上传。交互回归测试仍点击已改为拖动手柄的分组名称，随后改为点击折叠按钮。全量套件 2535 过 17 跳 20 红（含 1 个 10 分钟超时），属既有测试债。
**CI 二跑**（`c45f599`）：全部阻断作业通过，Windows 4/4 集成测试通过。全量套件多出 1 红：白板列表在同一毫秒创建时按最旧在前返回，已加插入顺序兜底并补确定性测试。
**CI 三跑**（`d1ecef5`）：全部阻断作业通过；全量 2548 过 18 跳 20 红，均为白板以外的既有测试债。
**边界**：产品行为未变；未构建或安装本机 App，未触碰真实数据；生产长任务仍关闭。

---

## 2026-10-01 — GitHub 单仓库协作恢复完成

**结果**：原 here-i-am 仓库的整合PR #1已合入默认v3-lab，GitHub自动检查通过；正式开发副本恢复正常push并跟踪远端。
**净化**：公开提交重新接在3856谱系；私人文档原文和旧本地检查点未进入祖先，作品README/截图/许可保留。
**验证**：从GitHub全新完整clone、fsck、130源码哈希、13公开文件blob、提交检查安装通过；没有旧私人检查点对象。
**保留**：原私人主树、工作电脑归档、T7恢复点、旧本地及远端历史分支保留；日常集成统一v3-lab。
**边界**：真实数据迁移、真人Gate和生产准备未开展；旧Memex每日发布入口移除，没有新安装包自动发布。
**交接**：[多设备操作](docs/development/MULTI_DEVICE_GITHUB_WORKFLOW.md)。

---

## 2026-10-01 — 单一 GitHub 协作版本公开准备

**目标**：复用原 here-i-am 仓库，以 v3-lab 汇集多设备源码成果；用户已授权推送与合入。
**做法**：从3856净化基线重新整理未公开文件层，去除历史文档中的真实消息索引、健康值与生活引语；原私人记录及检查点保留本机/T7。
**验证**：130受控源码与13公开保留文件不变；产品源码未改，沿用原候选的专项和独立构建证据，不提升为新真人Gate。
**协作**：补完整clone、任务分支、提交检查与换设备操作；共享本机验证/数据库忽略规则。
**发布边界**：移除旧Memex globalEarly/cnEarly每日自动发布流程；不新建安装包发布入口，不启用生产。
**交接**：[多设备源码协作](docs/development/MULTI_DEVICE_GITHUB_WORKFLOW.md)。

---

## 2026-10-01 — 本地版本固定与Windows启动检查完成

**目标**：以C盘副本、本地v3-lab和源码提交339b6bc7固定唯一源码开发落点。
**验证**：130受控源码在提交/快进后仍同哈希；构建前关键修复3/3，Windows debug构建exit0；独立数据/测试桌面中聊天页面、实际PNG与正常退出0通过，无未处理错误。
**边界**：原D源码与T7恢复点保留；未推送、未迁入真实账户数据、未开启生产。前三轮检查器未通过记录保留，最终同产物通过；既有lint/文档空白不改写已验字节。
**交接**：[本地开发结果](docs/development/LOCAL_DEVELOPMENT_20261001.md)。

---
## 2026-10-01 — 正式本地开发版本收敛

**目标**：按用户确认将整合成果固定为本地提交，以C盘副本和本地v3-lab作为唯一源码开发落点。
**做法**：复核717个迁入文件、130个受控源码和私密排除边界；补当前技术交接，旧SESSION_HANDOFF标为历史。
**决策**：原D主树与T7恢复点保留；仅本地提交、同谱系快进，不推送。Windows构建与独立数据启动检查随后记录，生产准备保持暂停。
**交接**：[本地开发说明](docs/development/LOCAL_DEVELOPMENT_20261001.md)。

---
## 2026-10-01 — 净化谱系源码整合完成

**做法**：从净化3856fc7f建立独立NTFS副本，选择性迁入有效源码和文档；保留公开作品内容与许可，不接回私有历史。
**验证**：104+26受控文件同哈希；105/439/232/77专项及隔离组合通过。桌面分析0error，51条既有lint与原源码镜像相同，0新增。
**决策**：固定受控字节，安装本clone提交检查，本机审计与测试输出默认不提交。生产准备仍暂停，未commit/push/构建/安装/发布。
**交接**：[迁移说明](docs/development/SANITIZED_MIGRATION_20261001.md)。

---
