---
"@juejin-opensource/jusage-core": minor
---

订阅额度请求支持系统代理（CLI / Tauri sidecar），失败时保留脱敏错误码；`cursors.json` 按渠道拆分为 `cursors/<source>.json`，每轮只重写变化的渠道，并从旧文件自动迁移。
