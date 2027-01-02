---
'@juejin-opensource/jusage-core': minor
'@juejin-opensource/jusage-dashboard': minor
---

新增 Devin 用量渠道：读取 Devin CLI 的 `sessions.db`（默认 `~/.local/share/devin/cli/sessions.db`），按 `request_id` 统计 `message_nodes.metadata.metrics` 中的输入、输出、缓存读写 Token，并按生成模型和项目归入半小时桶。

新增 Capy 用量渠道：配置 `CAPY_API_KEY`（或 `~/.ai-usage/capy-api-key`）后，从 Capy 公共 API 的 `/usage/series` 读取按模型拆分的 Token 用量与计费美元。`inputTokens` 含缓存读写，入库前会拆开；超过 30 天的历史改走按天窗口。
