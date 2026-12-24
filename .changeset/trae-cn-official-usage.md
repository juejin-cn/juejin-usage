---
'@juejin-opensource/jusage-core': patch
---

新增 Trae 国内版（Trae CN）官网用量采集：复用 Trae CN 本地登录态调用 `api.trae.cn` 的 `query_user_usage_group_by_session`，写入独立的 `trae-cn-api` collector，仅本地展示不上报云端；启用后不再重复解析国内版 SQLCipher 数据库。
