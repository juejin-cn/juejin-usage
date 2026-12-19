---
"@juejin-opensource/jusage-core": patch
"@juejin-opensource/jusage-dashboard": patch
---

新增 Cindy 用量渠道：读取其本地账户库 `daily_token_attribution` 聚合账本，统计 Cindy 内通过 Codex / pi / 插件模型产生的 token 用量；Claude Code harness 仍由 Claude Code 渠道统计，避免重复计数。
