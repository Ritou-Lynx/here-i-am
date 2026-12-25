# RELAY 2026-12-25 · L1 语言知识库 + K1 Koma 同步中枢（源码候选，未部署）

## 需求

用户每天与 AI 语音聊天，遇到不懂的词句希望随口让 AI 经 MCP 记下；下次会话开始时 MCP 把待复习词句作为
背景信息注入，让 AI 在当天聊天中自然带入、不着痕迹地帮用户复习。同时与 Koma 打通：Koma 收藏注入语言库，
语言库攒下的词句回流 Koma 收藏页（Koma 的打字拼写练习与笔记作为语言学习的前端展示点）。
**约束更新：Koma 远端 AI 模型接入改动已推送（GitHub 最新提交 `6cf15cb`），Koma 仓库现已可改。**
用户定案：同步传输改用 i MCP 做中枢取代 GitHub（GitHub 降为可选备用）；语言工具对**全部已接入 AI 前端**开放。

## Koma 调研结论（GitHub Ritou-Lynx/koma 公开基线）

- 学习数据在 `backend\.data\`：生词本（bookmarks，SM-2 闪卡）、知识笔记、语法簇进度；前端收藏页/打字练习/笔记已具备。
- 跨设备同步：`backend/app/study/github_sync.py` 每 5 分钟/数据变化时把自身快照推到私有 GitHub 仓库
  `devices/<device_id>.json`，并**合并仓库里任何 device_id 不同的快照**（last-write-wins 按 `updated_at` + tombstone）。
- 快照 schema 1：`bookmarks`（key=`language:surface`，surface 为原形）、`bookmark_tombstones`、
  `knowledge_notes`（note_id=`sha1(language:title)` 前 12 位）、`knowledge_note_tombstones`、`grammar_progress`。
- 因此 MCP 侧伪装成一台虚拟 Koma 设备即可双向打通，**零 Koma 代码改动**。

## 本轮交付（全部源码 + 测试，默认关闭，未触碰生产）

1. `tools/i_remote_mcp/lang_tools.mjs`：自包含语言领域模块（仅 node:fs/path/crypto）。
   - `lang_log`（i.write）：add/update/void/list；同词重复 add 记为再次遇到；撤销可复活。
   - `lang_review`（i.read）：到期复习清单 + 新词清单 + 自然带入指引（coaching）。
   - `lang_review_log`（i.write）：used/recognized/forgot 三档结果更新排期；
     Leitner 阶梯 1/2/4/7/15/30/60/120 天，used +2 级、recognized +1 级、forgot 归零次日重来。
   - `i_context` 热注入 `lang_review` 块（≤600 字符、≤6 词）：会话开场自动带上待复习词句与“自然带入、勿明说”指引。
   - 复习触碰**不改 `updated_at`**，保证不覆盖 Koma 闪卡进度（LWW 安全）。
   - 开关：MCP stateDir 下 `lang.json`（`{format:"lang-v1", lang_dir}`，两键精确、绝对规范路径，缺失即不启用）。
   - 前端：**全部六前端开放**（claude_web/chatgpt_web/gemini_web/antigravity/sesame/here_i_am_app），`LANG_FRONTENDS` 与 server attach 循环统一。
2. `domain_tools.mjs` 增加 `createLangDomainTools` 包装；`server.mjs` mainline 接线 + APP_TOOL_NAMES。
3. `chatgpt_candidate.mjs` 增加 LANG_PATCHES + KOMA_PATCHES（mainline/legacy 双向字节精确）并接入校验链（KOMA 最外层）；
   K1 后候选 sha256：server `92fb4ff2bfcec13ed2802ec17154c6ea39e2a446c5ffa379e859f95336409206`、
   oauth `3afb55b9c9c48d26c783e2211e532016a67e7bc62ef1ebdacbc49f2fb7e39b17`、
   diagnostics `24ac2e4e2defaa473f22f64eea929b6ec0ecbf8df829981ac28243d0d14fcd02`（koma 回调分类）；
   mcp/writeback/i_memory_read 不变（叠加在 W2.6 源码态 d1a2c612 之上）。`chatgpt_candidate.test.mjs` 哈希钉已更新。
4. `tools/lang_bridge/lang_koma_bridge.mjs` + README：虚拟 Koma 设备桥接件（见该 README）。
   导入远端快照→ledger；导出聊天词条→自身设备快照；指纹去重不重复 push；私有仓库校验、令牌不入日志。
5. 测试：`lang_tools.test.mjs` 13 项（CRUD/排期/注入/前端隔离/Koma 合并与导出/路径安全/候选内联字节一致）；
   `lang_koma_bridge.test.mjs` 4 项（往返/tombstone/fail-closed/dry-run）。

## K1 Koma 同步中枢（MCP 侧，取代 GitHub 传输）

调研结论（代码级证据，见 `docs/development/RESEARCH_20261225_koma-sync-transport.md`）：Koma `GitHubSyncService`
构造函数已内置 `client_factory`/`config_getter` 依赖注入，传输层仅 6 方法
（`get_authenticated_user`/`get_repo`/`list_dir`/`get_file_text`/`put_file`/`close`）。
把传输层换成 MCP 客户端即可 **100% 复用** Koma 的同步/合并/指纹/tombstone 逻辑，Koma 业务代码零改动。
MCP 是唯一常开、有可信公网入口（自有 Cloudflare tunnel `https://i.ilynx.date/mcp`，国内无需代理）、每天在用的节点，
故作中枢优于 GitHub（免私有仓库/令牌/科学上网）与托管云 DB（第三方依赖）。

MCP 侧本轮交付：

1. `tools/i_remote_mcp/koma_sync_tools.mjs`：自包含同步中枢模块（仅 node:  imports）。
   - `koma_sync_status`（i.read）：返回兼容 Koma `test_connection` 的仓库元信息
     `{private:true, default_branch:'main', full_name:'here-i-am/koma-sync', login:'here-i-am-mcp', permissions:{push:true}}`。
   - `koma_sync_list`（i.read）：列出 `devices/*.json` 设备快照名。
   - `koma_sync_read`（i.read）：按名读快照，返回 `(text, sha)`，sha=`sha256(content)`。
   - `koma_sync_write`（i.write）：写快照，sha 乐观并发（不匹配回 `koma_sync_conflict`），≤1MB、schema 1 校验，
     设备名正则 `^koma-(?:mcp-)?[0-9a-f]{8,12}\.json$`；**写入即经 `onSnapshot` 内联合并进 lang ledger**（实时串联）。
   - 设备快照存 `lang_dir/koma/devices/<name>`；依赖 `lang.json` 启用（无 lang.json 则 koma 前端无同步工具）。
2. 新 OAuth 前端 `koma`：回环回调 `http://127.0.0.1:47861/koma/sync/callback`（`KOMA_CALLBACKS`），口令配对，
   writeEnabled 时获 `i.read i.write`；恒启用（无 env 开关）。`diagnostics.mjs` 增 koma 回调分类。
3. `server.mjs`：koma 分发分支 + koma 前端请求体单独放宽 `MAX_KOMA_BODY_BYTES=2MB`（其余前端 256KB、手机 4KB 不动）；
   komaSync 装配时把 `onSnapshot` 接到 lang ledger 内联合并。
4. `chatgpt_candidate.mjs` KOMA_PATCHES（server+oauth+diagnostics，mainline/legacy）；legacy 错误处理 instanceof 链、
   错误码正则白名单、工具名白名单均已加 koma。
5. 测试：`koma_sync_tools.test.mjs` 7 项（status/list/read/write/sha 冲突/内联合并/无 lang.json 关闭）。

**MCP 渠道下无需 `HereIAm-LangBridge` 计划任务**（写入实时内联合并）；`tools/lang_bridge/` 桥接件保留作 GitHub 备用渠道。

## 部署步骤（需另行明确授权，在 MCP 常驻备用机执行）

1. 建语言目录（如用户目录下 `lang-kb`），在 MCP stateDir 写 `lang.json` 指向它。
2. 从本源码态构建六文件候选（`node tools/i_remote_mcp/chatgpt_candidate.mjs --out <dir>`），
   按既有 relay 热换流程上线。**注意：该候选包含此前待热换的 W2.6 层，上线即一并带入 W2.6。**
3. **MCP 渠道（推荐）**：Koma 侧实现 `McpSyncClient` 后，在 Koma 设置页选「同步渠道：林埃 MCP」，
   走 OAuth 回环配对（`http://127.0.0.1:47861/koma/sync/callback`，口令配对）拿到 token；
   此后 Koma 每 5 分钟/数据变化经 `koma_sync_*` 读写 MCP，写入实时内联合并进语言库，**无需桥接计划任务**。
   - GitHub 备用渠道（可选）：写私有配置（lang_dir/repo/token_file，见 tools/lang_bridge/README.md），
     建计划任务 `HereIAm-LangBridge`（30 分钟一次，登录补跑），首跑 `--dry-run` 核对；前提 Koma 已配置私有同步仓库。
4. 各前端项目指令补一句：聊天中用户说“记一下这个词”用 lang_log；开场 i_context 已含 lang_review，
   自然带入复习，结束或告一段落用 lang_review_log 汇总（只记真实发生的）。六前端均已开放，无需逐个加开关。

## 后续（本轮未做）

- **Koma 侧 `McpSyncClient`（已完成，推送 GitHub `fd204eb`）**：`backend/app/study/mcp_sync.py` 实现
  `GitHubRepoClient` 同 6 方法接口（底层 MCP streamable HTTP + OAuth），经 `GitHubSyncService` 的 `client_factory`
  注入复用全部同步逻辑；回环配对（`127.0.0.1:47861`，PKCE S256 + 轮换 refresh，凭证存 `data_dir/mcp_sync_token.json`）；
  设置页「同步渠道：林埃 MCP / GitHub」切换 + 通用 `/api/sync` 与 `/api/sync/mcp` 配对端点。
  `test_mcp_sync.py` 8 项 + 既有 GitHub 6 项全过，前端 `tsc --noEmit` 通过。备用机部署后切渠道配对即可联调。
- **App 语音链路接线**：Dart 侧 `i_query`/`i_action` 白名单与提示词加 lang 三工具（源码改动小），
  随后走正常构建/安装授权。接通后 App 内语音聊天即可随口记词、开场自动复习。
- Koma 收藏页“聊天来源”徽标：MCP 渠道写入已带来源信息，前端展示可在 Koma 侧后续迭代。
- 语法簇进度（grammar_progress）v1 不导入；如需与 Koma 语法模块深度联动另立里程碑。

## 验证

- `node --test tools/i_remote_mcp/lang_tools.test.mjs`：13/13 通过。
- `node --test tools/i_remote_mcp/koma_sync_tools.test.mjs`：7/7 通过。
- `node --test tools/lang_bridge/lang_koma_bridge.test.mjs`：4/4 通过。
- `node --test tools/i_remote_mcp/chatgpt_candidate.test.mjs tools/i_remote_mcp/food_candidate.test.mjs`：候选哈希钉含 K1 值。
- 全套 `node --test "tools/i_remote_mcp/*.test.mjs" tools/lang_bridge/lang_koma_bridge.test.mjs`：见 DEVLOG 当日记录。
- 候选构建双向字节校验通过（mainline 正向==工作树、反向==基线；legacy 双向）；未 commit/push，未触碰生产与真实数据。