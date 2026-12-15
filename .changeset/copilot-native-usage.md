---
"@juejin-opensource/jusage-core": patch
---

修复 GitHub Copilot CLI 用量在会话恢复/退出时被重复累加的问题：新用量改为按请求记录统计，并在本地历史会话日志完整可读时自动重算既有 Copilot 用量（日志已删除时保留原值）。
