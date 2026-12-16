---
"@juejin-opensource/jusage-core": patch
"@juejin-opensource/jusage": patch
"@juejin-opensource/jusage-dashboard": patch
---

- 修复 Cursor 重复同步时半小时内的用量减少、长时间回填跳过历史记录，以及分段查询误清其他时段用量的问题。已撤销记录的费用也会清零。
- 桌面端负责采集时，CLI 只读显示已有数据，不再重复同步、上报或改写桌面端配置。
- 修复 CLI 和桌面面板在 Token 总量不变时仍显示旧项目、模型、时段或费用的问题。
