---
"@juejin-opensource/jusage-core": patch
"@juejin-opensource/jusage": patch
"@juejin-opensource/jusage-dashboard": patch
---

冷启动与首次打开面板时先展示品牌启动壳，不再长时间白屏；扫描本地日志期间在加载区域显示当前阶段、正在扫描的应用与进度（初始化 → 扫描应用 → 写入本地 → 同步云端）。首屏加载失败时展示明确错误态、重试按钮与日志路径提示，快速路径不增加额外等待。
