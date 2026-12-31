---
'@juejin-opensource/jusage-core': patch
---

新增 Trae 国内版（Trae CN）官网用量采集：复用本地登录态，按国内版 `usage_type: [7]` 读取旧逐条接口，并补齐 2026-12-11 之后的新用量接口与会话 Token。结果写入独立的 `trae-cn-api` collector，仅本地展示不上报云端。官网快照成功后才停止解析国内版 SQLCipher 数据库；`dollar_float` 为 0 时回退模型价格表，不把人民币费用当成美元。
