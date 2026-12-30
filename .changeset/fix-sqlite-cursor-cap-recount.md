---
"@juejin-opensource/jusage-core": patch
---

修复 ZCode、Trae、Kiro、Goose、Warp、Zed 与 CodeBuddy 在历史记录超出游标上限后重复统计并上报虚增用量的问题；升级后会按当前本地记录把已虚增的用量纠正回来。同时上报真实客户端版本号。
