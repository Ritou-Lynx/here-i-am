# L1 Koma 语言桥接件

把 MCP 语言知识库（`tools/i_remote_mcp/lang_tools.mjs`，生词/短语/语法点 + 复习排期）与 Koma 的收藏页双向打通。
**不需要改 Koma 一行代码**：Koma 的跨设备同步（`backend/app/study/github_sync.py`）会合并私有同步仓库里
任何 `device_id` 不同的 `devices/*.json` 快照。本桥接件伪装成一台虚拟 Koma 设备（`koma-mcp-xxxxxxxx`），
跑在 MCP 常驻备用机上，由计划任务周期调用（建议 30 分钟一次，与 FeishuNotes-Mirror 同节奏）。

## 数据流

- **Koma → 语言库**：拉取同步仓库全部其他设备快照，按 Koma 同款语义合并进 `lang_dir/ledger.json`
  （`updated_at` 新者胜 + tombstone 删除）。收藏词成为 `source:'koma'` 条目，知识笔记成为 `kind:'grammar'` 条目。
  语法簇进度（`grammar_progress`）v1 不导入。
- **语言库 → Koma**：只导出 `source:'chat'` 的条目，以及被聊天侧编辑过的 Koma 条目；
  未动过的 Koma 条目绝不回声。聊天记的词成为收藏（word/phrase），语法点成为知识笔记（note_id 与 Koma 同算法：
  `sha1(language:title)` 前 12 位）。撤销的词句以 tombstone 导出，Koma 合并后同步删除。
- **复习进度隔离**：MCP 侧复习（`lang_review_log`）只改本地 SRS 排期，**不改 `updated_at`**，
  因此永远不会在 Koma 的 last-write-wins 合并里覆盖 Koma 自己的闪卡 SM-2 进度；
  导出聊天编辑过的 Koma 词条时，SM-2 字段原样透传。两边各自复习，互不踩踏。

## 配置（私有文件，不进仓库）

```json
{
  "format": "lang-koma-bridge-v1",
  "lang_dir": "<语言知识库目录，与 MCP stateDir/lang.json 的 lang_dir 一致>",
  "repo": "<owner>/<Koma 私有同步仓库名>",
  "token_file": "<存放 GitHub PAT 的文本文件路径，Contents 读写权限>",
  "device_name": "林埃语言库"
}
```

运行：`node tools/lang_bridge/lang_koma_bridge.mjs <config.json> [--dry-run]`。
`--dry-run` 只导入与生成本地副本，不推送。输出单行 JSON 摘要（不含令牌）。

## 落盘

- `lang_dir/ledger.json`：唯一事实源（MCP 工具与桥接件共用，原子写、0600）。
- `lang_dir/koma/device.json`：本桥接件稳定设备身份（首跑生成，勿删）。
- `lang_dir/koma/remote/*.json`：最近一次拉到的各设备快照（检查用）。
- `lang_dir/koma/own.json`：最近一次构建的自身快照。
- `lang_dir/koma/last_push.json`：推送指纹，内容没变不重复 push。

## 安全边界

- 仓库必须私有（API 校验 `private:true`），否则 fail-closed；与 Koma 自身约束一致。
- 单文件 ≤1MB（GitHub Contents API 限制）；坏 JSON / 非 schema 1 快照跳过不合并。
- 令牌只从 `token_file` 读取，不进日志、不进摘要、不进仓库。
- `lang_dir` 与 ledger 路径安全校验与 MCP 工具相同（拒绝符号链接）。

## 测试

`node --test tools/lang_bridge/lang_koma_bridge.test.mjs`（内存 GitHub API 替身，覆盖往返、tombstone、
fail-closed、dry-run、指纹去重）。