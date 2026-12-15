---
"@juejin-opensource/jusage-dashboard": patch
"@juejin-opensource/jusage-web": patch
---

Windows 客户端和 Windows 浏览器的用量概览改为静态显示数字，避免滚动时出现重影。指标数字优先使用 DIN，缺少 DIN 时依次回退到 Bahnschrift 和系统字体。

切换时间范围时同步更新用量指标和趋势图，减少重复绘制和闪烁。
