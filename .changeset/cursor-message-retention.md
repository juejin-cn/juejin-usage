---
"@juejin-opensource/jusage-core": patch
---

opencode / mimo / deveco 的按消息去重快照不再无上限增长（各保留最新 50,000 条），并在加载游标时清理崩溃/升级遗留的 `cursors*.tmp` 临时文件，避免 `cursors.json` 与数据目录持续变大。
