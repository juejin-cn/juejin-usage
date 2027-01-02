# @juejin-opensource/jusage-web

## 1.4.2

### Patch Changes

- 42d306d: 2026 年度总结末页新增「分享领好礼」按钮直达 `/aiusage/activity/2026-summary` 活动落地页，并将落地页奖励文案由「掘金币」统一更新为「领好礼」；优化像素礼品与刷新图标显示比例；适配微信 H5 环境（保存海报改为长按预览保存弹窗，且在微信 H5 内隐藏复制海报按钮）。
- 365f41e: 新增 `/aiusage/activity/2026-summary` 像素游戏风格 2026 年度总结活动分享页，支持一键复制带活动链接与 `#AI用量排行榜#` 话题的分享文案，并快速前往稀土掘金沸点话题页、小红书、微博与 X 发布打卡。
- afb4882: 为 `/aiusage/2026` 2026 年度总结页补充静态 HTML 元信息（描述为「稀土掘金-ai 用量 2026 年度总结」），优化企业微信、飞书等聊天软件的链接预览卡片展示。
- Updated dependencies [5f1c067]
- Updated dependencies [19103b2]
- Updated dependencies [0f7920c]
- Updated dependencies [410ad1f]
- Updated dependencies [6be74d0]
- Updated dependencies [9d61d2a]
- Updated dependencies [601323b]
- Updated dependencies [b7b9a0a]
- Updated dependencies [0c95d8d]
- Updated dependencies [04230a5]
  - @juejin-opensource/jusage-core@1.5.0
  - @juejin-opensource/jusage-dashboard@1.5.0

## 1.4.1

### Patch Changes

- 82bdc53: 修复桌面端运行时执行 `jusage annual` 被拦截报错的问题，并优化年终总结保存与复制海报的分享图样式。

## 1.4.0

### Minor Changes

- 线上新增 2026 年度报告入口和报告页，可预览示例数据。云端用量页不再提供「全部」时间范围。
- 33f2605: 线上用量页侧边栏新增「合作伙伴」模块，展示火山引擎、Router One、OpenRouter。

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @juejin-opensource/jusage-core@1.4.0
  - @juejin-opensource/jusage-dashboard@1.4.0

## 1.3.2

### Patch Changes

- Updated dependencies [124eaac]
- Updated dependencies [4fd14dd]
- Updated dependencies [cb0db60]
- Updated dependencies [da4eb1b]
- Updated dependencies [356c9e6]
  - @juejin-opensource/jusage-core@1.3.2
  - @juejin-opensource/jusage-dashboard@1.3.2

## 1.3.1

### Patch Changes

- Updated dependencies [f6475e3]
- Updated dependencies [13d4fb5]
- Updated dependencies [bac7080]
- Updated dependencies [0bf17a1]
- Updated dependencies [e2c9694]
- Updated dependencies [a4e2d73]
- Updated dependencies [5c8d784]
- Updated dependencies [662ea13]
- Updated dependencies [618aa95]
- Updated dependencies [daa2ac8]
- Updated dependencies [9e98088]
  - @juejin-opensource/jusage-core@1.3.1
  - @juejin-opensource/jusage-dashboard@1.3.1

## 1.3.0

### Patch Changes

- 032a52a: 下载页产品预览改用最新截图，展示会话小票、托盘小窗（额度与接入两张并排）和 AI 模型网关；窄屏下预览切换改为图标，避免标签横向溢出。
- 16727bc: Windows 客户端和 Windows 浏览器的用量概览改为静态显示数字，避免滚动时出现重影。指标数字优先使用 DIN，缺少 DIN 时依次回退到 Bahnschrift 和系统字体。切换时间范围时同步更新用量指标和趋势图，减少重复绘制和闪烁。
- Updated dependencies
  - @juejin-opensource/jusage-core@1.3.0
  - @juejin-opensource/jusage-dashboard@1.3.0

## 1.2.0

### Minor Changes

- 8361b52: 线上 AI 用量页使用掘金站点导航，并保留用量、排行、价格和客户端下载入口。
- f3dedd1: 线上 AI 用量页支持按工具和模型筛选，新增可下载的用量小票，并改版用户排行、模型排行、价格页与下载页；Dashboard 面板复用设备筛选 hook，补充设置加载态。

### Patch Changes

- 06e44bb: 下载页的贡献者墙在人数较多时自动横向滚动，鼠标悬停或键盘聚焦时暂停，并移除末尾的加号占位。
- d6d8fbe: 桌面端新增刘海小票窗口、程序坞显示模式与双行菜单栏图标；面板切换到 Geist 字体，用量图表改用组合条形图并新增 3D 等距热力图，桌面面板切换时保持状态；Antigravity 订阅额度可直接从本机语言服务器读取，Codex 展示月度与额外限额窗口。
- fc0710e: 我的用量页把涨幅徽章换成更沉稳的绿色，跌幅同步收淡，并将「用量卡片」从更多菜单提到工具栏、只保留图标。
- Updated dependencies [d6d8fbe]
- Updated dependencies [146844f]
- Updated dependencies [df2b7ea]
- Updated dependencies [7b4ae3d]
- Updated dependencies [2f99338]
- Updated dependencies [8302bb5]
- Updated dependencies [18c8060]
- Updated dependencies [bef577e]
- Updated dependencies [f3dedd1]
  - @juejin-opensource/jusage-core@1.2.0
  - @juejin-opensource/jusage-dashboard@1.2.0
