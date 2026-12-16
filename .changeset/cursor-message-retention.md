---
"@juejin-opensource/jusage-core": patch
---

opencode / mimo / deveco 只在数据源完整可读时清理已消失的消息快照；数据源缺失、读失败或本轮看不到任何消息时保留原快照。加载游标时清理崩溃/升级遗留的 `cursors*.tmp` 临时文件。已采集用量的去重结果保持不变。
