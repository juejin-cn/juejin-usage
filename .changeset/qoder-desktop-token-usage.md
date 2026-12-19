---
"@juejin-opensource/jusage-core": patch
---

修复 Qoder 新版 App 用量缺失：官方模型 JSONL 只有 Credits、Token 为 0 时仍计入对话，并从 Desktop `main.sqlite` 读取 `turn_total_tokens` 计入 Token 统计。
