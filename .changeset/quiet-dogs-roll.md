---
"@juejin-opensource/jusage-dashboard": patch
---

修复 Windows 客户端用量面板概览指标（预估费用、总 Token、输入 / 输出 Token）数字重叠、重影的问题：Windows 桌面端改为直接渲染静态数值，其他端保留逐位滚动动画。
