---
"@juejin-opensource/jusage-core": minor
"@juejin-opensource/jusage": minor
"@juejin-opensource/jusage-dashboard": minor
---

新增 AtomCode 数据源：读取 `~/.atomcode/sessions/<project>/<session>.events` 事件日志中的每轮 usage 记录统计 token 用量（按 `request_header` 的模型、header 的 `cwd` 归属项目，跳过 fork 继承的历史记录），CLI 与本地面板同步支持。
