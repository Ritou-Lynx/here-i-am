<!-- relay:contract v1 -->
## 目标
上线随身林埃（Watch-out）M1 服务端与多端读写删改闭环：
1. Core 升级为支持 6 前端（原 4 前端 + `sesame` + `here_i_am_app`）`expense_entries` 来源并原地保留 `domain_registry` 运行水位的 schema6 新包（与现役 `release-78e11df7` 仅差 `tools/i_core/personal_data_domains.mjs` 1 个文件）；
2. i MCP 切换为 Watch-out M1 六文件候选（`server.mjs` `2fded8a6`、`oauth.mjs` `ac7106c4`）：新增飞书日记管理 `notes_append`（按真实日记命名“YYYY 年 M 月 D 日”自动新建或匹配、经 `folder_list` 防重、跨前端共享 `undo_last` 块级撤回、`delete_content` 删除日记内指定其他段落/小节/短语、`delete_doc` 将整篇日记移入飞书云盘回收站，严格限定在日记文件夹内）、一日大纲与情境教训 `watchout_today/watchout_item/watchout_lesson`（含动态 `W/N/B` 锚点、星期排期、跨日进阶 `set_stage`、每日指标 `log_metric` 与周日 7 日均值/连续超阈值预警、`include_plan` 按需读取私有训练计划全文与语音教练一步一报带练规范，及 `i_context`/`i_chat_turn` 热注入）、`life_todo` 增删改重开撤回、`expense_log`/`food_log` 的 `update_latest/void_latest`，兼容 Sesame 空串可选参数与纯字符串 JSON Schema，向 `sesame` 开放全套读写工具并向 `here_i_am_app` 开放受控 `i.write` 领域工具；
3. 在 MCP 状态目录配置 `watchout.json`（自动接入经 Tailscale Taildrop 私下投递的 `一日大纲-Watchout.json` 到受保护私有目录）与 `notes_diary.json`（复用本机 `feishu-notes` 镜像与 `lark-cli`）；
4. 同步更新本机 `life-digest` 生成器的 `life_digest_lib.mjs` 与 `life_digest_run.mjs`（带备份与 `--check` 自检回滚），使次日早间补记前一日 17:00 后事件的实际发生日归属及 `life_todo` 动作重放生效。

## 完成标准
- [ ] Node 与 Flutter 相关自动化单测全部通过（`tools/life_digest/life_digest.test.mjs`、`tools/i_core/expense_domains.test.mjs`、`tools/i_remote_mcp/*.test.mjs`、`test/agent/built_in_tools/i_mcp_tools_test.dart`）。
- [ ] 第 1 轮 `tools/relay_scripts/watchout/w1-inspect.ps1`（`mode=read`）全部 `ok`：现役 schema6 登录任务在跑、无恢复/换包挂起锁、新 Core 包与现役仅差 `personal_data_domains.mjs`、候选哈希对齐 `2fded8a6`/`ac7106c4`、维护工具副本与飞书镜像可读。
- [ ] 第 2 轮 `tools/relay_scripts/watchout/w1-deploy.ps1`（`mode=write`，经用户点 👍 授权）全部 `ok`：新任务 `HereIAm-iCoreSchema6-w1-watchout-20261213` Running、旧任务 Disabled 保留、Core 启动回执 `expense-receipt` 为 `provisioned`、心率监听恢复、`watchout.json` / `notes_diary.json` 与 `life-digest` 更新生效。
- [ ] 部署后通过 i MCP 只读调用 `watchout_today` 与 `notes_append(action='list_today')` 验收正常。

## 允许修改的路径
- docs/companion-first/WATCHOUT_COMPANION_PRD.md、WATCHOUT_COMPANION_ROADMAP.md
- docs/development/I_PROJECT_STATE.md、docs/development/handoffs/RELAY_20261213_w1-watchout-m1.md、DEVLOG.md
- tools/i_core/personal_data_domains.mjs、expense_domains.test.mjs
- tools/i_remote_mcp/、tools/life_digest/、tools/relay_scripts/watchout/
- lib/agent/built_in_tools/、lib/agent/skills/character_tools_factory.dart、lib/data/services/core_expense_ledger_projector.dart、lib/ui/settings/widgets/i_mcp_connect_page.dart、test/agent/

## 不做 / 边界
- 私有一日大纲不进入公开 Git 仓库，仅通过点对点加密通道投递到生产机受保护私有目录。
- 不轮换食物/记账或前端配对令牌；离线换包前任何失败自动恢复并重启原现役任务，离线换包后若失败停下报告、不起旧任务。
- 脚本输出严格只含步骤状态、短哈希与计数，不含任何令牌、登录名、域名、本机绝对路径、SID 或私人文档/大纲正文。

## 验证命令
- `node --test tools/life_digest/life_digest.test.mjs tools/i_core/expense_domains.test.mjs tools/i_remote_mcp/watchout_tools.test.mjs tools/i_remote_mcp/notes_diary_tools.test.mjs tools/i_remote_mcp/watchout_m1_integration.test.mjs tools/i_remote_mcp/chatgpt_candidate.test.mjs`
- 脚本轮第 1 轮（read）与第 2 轮（write）逐行 `ok`。

## 需要真人的部分
- 在第 2 轮 `w1-deploy.ps1`（`mode=write`）评论上点 👍 确认执行生产切换（预计短暂停服约 1.5–3 分钟）。
- 手机覆盖安装新包后，在 App「设置 → 林埃数据（i MCP）」重新点一次连接以升级 `i.read i.write` 授权。
