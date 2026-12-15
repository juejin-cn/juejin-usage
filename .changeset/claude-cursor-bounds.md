---
"@juejin-opensource/jusage-core": patch
---

修复本地 `~/.ai-usage/cursors.json` 随 Claude Code 使用历史无限增长的问题：`claude` 的去重记录改为只保留最近 5 万条，`seenHashes` 不再重复存一份 `seenUsage` 的副本，已删除的会话日志也会清理游标条目，游标文件体积可回落数 MB 到数十 MB。
