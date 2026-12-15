---
"@juejin-opensource/jusage-core": patch
---

Codex / Every Code 的 fast（priority）请求按 fast 价计费，flex 请求按 flex 价计费：读取 rollout 的 `service_tier`，此前这类请求一直被按普通单价估算，费用偏低。
