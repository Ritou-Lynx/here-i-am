# 调研：Koma 学习数据同步传输方案（2026-12-25）

问题：Koma 跨设备同步现在用私有 GitHub 仓库中转。GitHub 不是必选项，只是当时方便免费的方案。
单论**便捷程度**与**代码可复用性**，最佳方案是什么？能否直接用 i MCP 串联？

结论先行：**用 i MCP 做同步中枢（传输层替换），GitHub 降级为可选备用。** 两边代码复用率都极高，
且 MCP 是你唯一常开、已有可信公网入口、每天在用的节点。详见下文证据与方案。

## 一、现状盘点（代码级证据）

### Koma 侧（GitHub Ritou-Lynx/koma，12-25 最新 6cf15cb）
- `backend/app/study/github_sync.py` 结构干净分层：
  - `GitHubRepoClient`：**纯传输层**，接口只有 6 个方法：
    `get_authenticated_user()`、`get_repo()`（private/default_branch/full_name/permissions.push）、
    `list_dir(path, ref)`、`get_file_text(path, ref)→(text, sha)`、
    `put_file(path, text, message, sha=, branch=)`（sha 冲突抛 `GitHubConflictError`）、`close()`。
  - `GitHubSyncService`：同步循环（300s + 变更防抖）、拉取合并、指纹去重推送、设备身份、状态持久化。
    **构造函数已内置 `client_factory` 与 `config_getter` 依赖注入**——换传输层不需要动同步逻辑一行。
  - 合并语义在 `StudyLogger.merge_sync_data`（LWW + tombstone），与传输完全解耦。
- 配置四字段：`enabled / repo / token / device_name`；API 三个端点（status/test/run）；设置页有对应 UI。
- 快照 schema 1：bookmarks / bookmark_tombstones / knowledge_notes / knowledge_note_tombstones / grammar_progress，
  单文件 ≤1MB（GitHub Contents API 限制）。

### MCP 侧（here-i-am，12-25 L1 之后）
- i MCP 常开在备用机，看门狗保活，公网入口 `https://i.ilynx.date/mcp`（Cloudflare tunnel），
  手机 App、Claude、ChatGPT 每天在用——**可达性已被日常使用验证，不依赖代理**。
- OAuth 配对体系成熟：固定回调白名单 + 口令配对 + PKCE + refresh 轮换；
  `here_i_am_app` 前端已验证**本地回环回调**模式（`http://127.0.0.1:47859/...`），Koma 桌面后端可照搬。
- L1 语言知识库已落地：`lang_tools.mjs` 的 ledger 存储、`langMergeKomaSnapshot` / `langBuildKomaSnapshot`
  与 Koma 快照格式完全对齐；`tools/lang_bridge/` 已实现 GitHub 传输的桥接（计划任务形态）。
- 约束：`server.mjs` 请求体上限 `MAX_BODY_BYTES = 256KB`（手机端 4KB）。
  Koma 快照上限 1MB，**MCP 传输需为 koma 前端单独放宽到 2MB**（readBody 已参数化，改动很小）。

## 二、候选方案比较

| 维度 | A. GitHub（现状） | B. MCP 中枢（推荐） | C. Tailscale 直连 | D. 托管云数据库 |
|---|---|---|---|---|
| 初始配置 | 建私有仓库 + 生成 PAT + 填两项 | 设置页点「连接林埃」+ 输一次配对口令 | 每台设备装 Tailscale + 组网 | 注册服务 + 建库 + 密钥 |
| 日常可达性（国内） | api.github.com 经常需代理，用户本机代理史复杂 | 自有 tunnel，手机每天在用，无需代理 | 依赖 tailnet 健康（曾出过问题） | 第三方域名，同样可能需代理 |
| 常开节点 | GitHub 云（第三方） | 备用机 MCP（自有，看门狗） | 无中心，Koma 关机即不可达 | 第三方云 |
| 密钥形态 | 长期 PAT 明文存文件 | OAuth refresh 轮换，口令只输一次 | tailnet 身份 | 长期 API key |
| 数据位置 | 第三方云（私有仓库） | 自己的备用机 | 自己的设备 | 第三方云 |
| 历史/回滚 | git 历史免费 | 需自建快照轮转（小） | 无 | 服务相关 |
| Koma 代码复用 | 已建成 | **同步服务 100% 复用**，只加 ~150 行传输客户端 | 需新协议 + 新服务 | 需新协议 + schema 迁移 |
| MCP 代码复用 | 桥接件已建成（计划任务） | 复用 lang 存储/合并 + OAuth 回环模式；**合并内联后桥接计划任务可省** | 复用有限 | 几乎不复用 |
| 与语言库串联 | 桥接件 30 分钟轮询 | Koma 一推送，MCP 内联合并进 lang ledger，实时 | 需另做 | 需另做 |
| 开发量 | 0（已建成） | 约 2 天（两侧各 ~1 天） | ≥2 天且每台设备运维 | ≥3 天 + 持续费用/依赖 |
| 离线行为 | Koma 本地优先，联网再同步 | 同左，MCP 不可达时暂停同步不丢数据 | 同左 | 同左 |

C 不优于 B：公网入口已经存在且加固过，Tailscale 只增加每台设备的组网负担。
D 直接排除：为 ≤1MB 的快照引入第三方云、新密钥、新 schema，便捷与复用双输。
「MCP 做唯一真源、Koma 收藏变投影」的深度融合也评估过：会破坏 Koma 本地优先 SQLite 与 SM-2 自主权，
重构大、离线受损，不取。B 保留双方本地存储 + 快照交换（已验证的语义），是最稳的串联深度。

## 三、推荐方案 B 的具体设计

### 传输层替换（Koma 侧，~150 行 + 设置 UI）
新增 `McpSyncClient`，实现与 `GitHubRepoClient` 相同的 6 方法接口，底层走标准 MCP 协议
（streamable HTTP + OAuth，`tools/call`）：
- `get_authenticated_user/get_repo` → `koma_sync_status`（返回 private:true、default_branch:'main'、login、permissions.push:true）
- `list_dir` → `koma_sync_list`；`get_file_text` → `koma_sync_read {name}`；
  `put_file` → `koma_sync_write {name, content, sha}`（sha 不匹配回冲突错误，语义与 GitHub 一致）
- `GitHubSyncService` 用 `client_factory=lambda ...: McpSyncClient(...)` 注入，**循环/合并/指纹/状态全部原样复用**。
- 设置页加「同步渠道：林埃 MCP / GitHub」单选；MCP 渠道点「连接」走浏览器 OAuth 回环配对
  （照搬 here_i_am_app 模式：Koma 后端起临时回环监听 → 浏览器输配对口令 → 换 token → refresh 存 `.data`）。
- GitHub 渠道与现有配置原样保留，随时可切回。

### MCP 侧（~1 天 + 测试）
- 新前端 `koma`：OAuth 固定回环回调白名单（如 `http://127.0.0.1:47861/koma/sync/callback`），
  口令配对、scope i.read i.write，照 A1 app 前端先例加候选补丁。
- 新模块 `koma_sync_tools.mjs`（自包含，沿用 lang 的路径安全/原子写）：
  设备快照存 `lang_dir/koma/devices/*.json`，sha=内容哈希做乐观并发；
  **写入时内联 `langMergeKomaSnapshot` 进 lang ledger**——语言库串联从「30 分钟计划任务」变成「实时」。
- koma 前端请求体上限单独放宽 2MB（快照仍 ≤1MB，与 GitHub 模式同约束）。
- 快照轮转保留最近 N 份作回滚锚（补 GitHub 免费历史的缺口）。
- `tools/lang_bridge/` 保留服务 GitHub 渠道；MCP 渠道下不再需要 `HereIAm-LangBridge` 计划任务。

### 不变的东西
- 快照 schema 1、LWW + tombstone 合并语义、设备身份、Koma 本地 SQLite 与 SM-2 自主权、
  L1 复习排期隔离（复习不改 updated_at）——全部沿用，两渠道可互切、可共存。

## 四、风险与对策
- **MCP 宕机**：看门狗 20s 巡检已覆盖；Koma 本地优先，同步暂停不丢数据，恢复后自动续。
- **256KB 体限**：koma 前端单独 2MB，其余前端不动。
- **无 git 历史**：MCP 侧快照轮转 + 既有备份体系覆盖；需要审计时 GitHub 渠道仍在。
- **OAuth 回环端口**：固定端口白名单（与 app 前端同策略），Koma 设置页显示配对状态。
- **迁移**：首次切 MCP 渠道时，把 GitHub 仓库现有 devices/*.json 一次性导入 MCP 存储（桥接件加 --import-only），
  之后两渠道各自独立演进，设备身份不变。

## 五、工作量与顺序
1. MCP 侧 koma 前端 + koma_sync 工具 + 内联合并 + 测试（~1 天，含候选补丁与回归）。
2. Koma 侧 McpSyncClient + OAuth 回环配对 + 设置渠道切换 + 测试（~1 天，Koma 仓库现已可改）。
3. 迁移导入 + 双渠道共存验收 + 文档（~半天）。
合计约 2 天。GitHub 模式零改动保留为备用。

## 六、结论
按用户给定的两个判据：
- **便捷**：MCP 渠道把「建仓库 + 管 PAT + 担心 GitHub 可达性」换成「点一下 + 输一次口令」，
  且走的是每天在用的自有入口；还省掉一个计划任务和一个长期明文密钥。
- **复用**：Koma 的依赖注入让同步逻辑一行不改；MCP 复用 lang 存储/合并与 OAuth 回环先例；
  快照格式与合并语义原封不动。
**最佳方案是 B：MCP 做同步中枢，GitHub 留作可选备用。**