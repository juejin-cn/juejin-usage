---
"@juejin-opensource/jusage-core": patch
"@juejin-opensource/jusage-dashboard": patch
---

新增 Cindy 用量渠道：读取国内版 / 国际版桌面端（`Cindy` / `CindyGlobal`）与 Cindy Host（`CindyHost/{cn,global}`）的 `cindy-*.db` 账户库 `daily_token_attribution` 聚合账本，统计 Cindy 内通过 Codex / pi / 插件模型产生的 token 用量；`claude-code` 与迁移前的 `unknown` harness 仍由 Claude Code 等原有渠道统计，避免重复计数。
