---
'@juejin-opensource/jusage-core': minor
'@juejin-opensource/jusage-dashboard': minor
---

新增 Devin 用量渠道：读取 Devin CLI / Desktop 的 `sessions.db`，按请求统计 `message_nodes.metadata.metrics` 中的输入、输出、缓存读写 Token，并按模型和项目归入半小时桶。

新增 Capy 用量渠道：配置 `CAPY_API_KEY`（或 `~/.ai-usage/capy-api-key`）后，从 Capy 公共 API 的 `/usage/series` 读取小时级、按模型拆分的 Token 用量与计费美元，合并到本地面板并随队列上报。
