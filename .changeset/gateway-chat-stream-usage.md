---
"@juejin-opensource/jusage-core": patch
---

修复 Agent 网关转发 Chat Completions 流式请求时未补 `stream_options.include_usage` 的问题：同协议 chat → chat 的流式请求（如 Trae CN 自定义 OpenAI 模型）会向上游请求尾部用量分片，并保留客户端已有的其它 `stream_options` 字段，避免网关拿不到用量（#422）。
