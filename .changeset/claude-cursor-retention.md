---
"@juejin-opensource/jusage-core": patch
---

限制 Claude Code 游标状态的无上限增长：`cursors.json` 中 `claude.seenUsage` 最多保留最近 50,000 条消息快照（与 codex / command-code 一致），`seenHashes` 不再重复保存同一批 key，并清理已删除会话日志的偏移量条目。长期使用后游标文件不再随对话数量无限膨胀，同步不再反复读写几十 MB 的状态文件。
