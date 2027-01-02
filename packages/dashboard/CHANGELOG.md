# @juejin-opensource/jusage-dashboard

## 1.5.0

### Minor Changes

- 5f1c067: 新增 AtomCode 数据源：读取 `~/.atomcode/sessions/<project>/<session>.events` 事件日志中的每轮 usage 记录统计 token 用量（按 `request_header` 的模型、header 的 `cwd` 归属项目，跳过 fork 继承的历史记录），CLI 与本地面板同步支持。
- 410ad1f: 新增 Devin 用量渠道：读取 Devin CLI 的 `sessions.db`（默认 `~/.local/share/devin/cli/sessions.db`），按 `request_id` 统计 `message_nodes.metadata.metrics` 中的输入、输出、缓存读写 Token，并按生成模型和项目归入半小时桶。

  新增 Capy 用量渠道：配置 `CAPY_API_KEY`（或 `~/.ai-usage/capy-api-key`）后，从 Capy 公共 API 的 `/usage/series` 读取按模型拆分的 Token 用量与计费美元。`inputTokens` 含缓存读写，入库前会拆开；超过 30 天的历史改走按天窗口。

### Patch Changes

- 19103b2: 新增 Cindy 用量渠道：读取国内版 / 国际版桌面端（`Cindy` / `CindyGlobal`）与 Cindy Host（`CindyHost/{cn,global}`）的 `cindy-*.db` 账户库 `daily_token_attribution` 聚合账本，统计 Cindy 内通过 Codex / pi / 插件模型产生的 token 用量；`claude-code` 与迁移前的 `unknown` harness 仍由 Claude Code 等原有渠道统计，避免重复计数。
- 0f7920c: 补齐 macOS 桌面端小卡片与小组件（#383）：同步失败时保留上次数据，并在桌面卡片和系统小组件上显示失败状态；桌面卡片支持收起为单行紧凑条（与隐藏区分，状态持久化）；macOS 系统小组件新增「7 日消耗趋势」。
- 0c95d8d: 桌面端和 CLI 面板的订阅额度卡片现在显示距重置的实际剩余时间，并在倒计时结束时刷新额度。悬停仍可查看具体重置时间。
- Updated dependencies [5f1c067]
- Updated dependencies [19103b2]
- Updated dependencies [410ad1f]
- Updated dependencies [6be74d0]
- Updated dependencies [9d61d2a]
- Updated dependencies [601323b]
- Updated dependencies [b7b9a0a]
- Updated dependencies [04230a5]
  - @juejin-opensource/jusage-core@1.5.0

## 1.4.0

### Minor Changes

- 桌面端可在设置中打开桌面卡片，默认关闭。

### Patch Changes

- Updated dependencies
  - @juejin-opensource/jusage-core@1.4.0

## 1.3.2

### Patch Changes

- 124eaac: Trae CN 缺少数据库密钥或用量读取失败时，手动同步会提示具体原因，即使其他渠道同步成功也不会误报全部完成。
- cb0db60: 冷启动与首次打开面板时先展示品牌启动壳，不再长时间白屏；扫描本地日志期间在加载区域显示当前阶段、正在扫描的应用与进度（初始化 → 扫描应用 → 写入本地 → 同步云端）。首屏加载失败时展示明确错误态、重试按钮与日志路径提示，快速路径不增加额外等待。
- Updated dependencies [124eaac]
- Updated dependencies [4fd14dd]
- Updated dependencies [cb0db60]
- Updated dependencies [da4eb1b]
- Updated dependencies [356c9e6]
  - @juejin-opensource/jusage-core@1.3.2

## 1.3.1

### Patch Changes

- 5c8d784: 项目分布支持点击锁定筛选：工具/模型分布随选中项目联动，hover 浮层加宽以完整展示长模型名。
- bac7080: Desktop 与 CLI 面板在同时显示美元和人民币时，工具分布等费用明细改为上下两行，不再挤占占比列。
- daa2ac8: - 修复 Cursor 重复同步时半小时内的用量减少、长时间回填跳过历史记录，以及分段查询误清其他时段用量的问题。已撤销记录的费用也会清零。
  - 桌面端负责采集时，CLI 只读显示已有数据，不再重复同步、上报或改写桌面端配置。
  - 修复 CLI 和桌面面板在 Token 总量不变时仍显示旧项目、模型、时段或费用的问题。
- 9e98088: 优化桌面端更新下载与「更新并重启」按钮的交互体验：可点击态添加手型光标（`cursor: pointer`），下载与重启过程改用平滑的进度填充与 Loading 状态，消除状态切换与百分比更新时的按钮闪烁和宽度抖动。
- Updated dependencies [f6475e3]
- Updated dependencies [13d4fb5]
- Updated dependencies [0bf17a1]
- Updated dependencies [e2c9694]
- Updated dependencies [a4e2d73]
- Updated dependencies [662ea13]
- Updated dependencies [618aa95]
- Updated dependencies [daa2ac8]
  - @juejin-opensource/jusage-core@1.3.1

## 1.3.0

### Minor Changes

- f9e4044: 用量金额可按美元、人民币或同时显示；仅影响展示，计费与排行榜仍以美元为准。汇率可手动填写，也可从公开汇率接口刷新（离线有兜底）。时间范围新增「全部」，汇总本地已采集的全部历史；云端仍受入库窗口限制，Web 会标明。
- 4e4bb12: 桌面网关支持从本机 CC Switch 批量导入 API 密钥供应商和模型，导入后可直接在本地网关使用。同时优化自定义供应商表单、网关连接配置、模型测试和页面切换体验。
- a9f5498: 活动热力图 3D 视图支持自由旋转、缩放与平移（OrbitControls），保留原有等距蓝方块配色，并以最大初始缩放打开。

### Patch Changes

- ba2ef70: Antigravity 额度改为只读官方 `agy usage --json` 与本地 daemon RPC，去掉直连 OAuth / `cloudcode-pa.googleapis.com` 回退；卡片更干净地展示重置时间与 Claude/GPT 额度池。
- 5886659: Claude Code 终端和 VS Code 扩展现在可以分别设置 Opus、Sonnet、Haiku 与 Subagent 使用的模型。
- 8f3497a: 支持 zstd 压缩 Codex rollout、多段轮转与分页 subagent/fork，并重扫收回过期 `codex-ledger`；按工具筛选趋势时用精确分来源日指标，请求数不可用时不再误显示「0 次请求」。
- 16727bc: Windows 客户端和 Windows 浏览器的用量概览改为静态显示数字，避免滚动时出现重影。指标数字优先使用 DIN，缺少 DIN 时依次回退到 Bahnschrift 和系统字体。切换时间范围时同步更新用量指标和趋势图，减少重复绘制和闪烁。
- Updated dependencies
  - @juejin-opensource/jusage-core@1.3.0

## 1.2.0

### Minor Changes

- d6d8fbe: 桌面端新增刘海小票窗口、程序坞显示模式与双行菜单栏图标；面板切换到 Geist 字体，用量图表改用组合条形图并新增 3D 等距热力图，桌面面板切换时保持状态；Antigravity 订阅额度可直接从本机语言服务器读取，Codex 展示月度与额外限额窗口。
- df2b7ea: 用户排行旁新增模型排行，可按时间范围和 Token 或金额查看模型用量、占比、趋势及环比。
- f3dedd1: 线上 AI 用量页支持按工具和模型筛选，新增可下载的用量小票，并改版用户排行、模型排行、价格页与下载页；Dashboard 面板复用设备筛选 hook，补充设置加载态。

### Patch Changes

- 146844f: 修复 Tauri HMR 下桌宠 Not Found；dev 准备跳过看板 vite build，正式打包仍走完整 prepare:app。
- 8302bb5: 优化 Tauri 桌面客户端流畅度与窗口响应速度：关闭主窗口时先隐藏复用（闲置 15 分钟后再回收），降低 WKWebView 滚动与缩放重绘开销，并在窗口隐藏时暂停网关轮询与优化桌宠命中检测。
- 18c8060: macOS 菜单栏用量：可选「Token 在上」只调换上下顺序；「中文单位（万/亿）」为独立勾选项，互不影响。
- bef577e: 网关运行工具新增 VS Code Chat 接入引导，可复制端点、密钥与所选模型配置。
- Updated dependencies [d6d8fbe]
- Updated dependencies [df2b7ea]
- Updated dependencies [7b4ae3d]
- Updated dependencies [2f99338]
- Updated dependencies [bef577e]
  - @juejin-opensource/jusage-core@1.2.0

## 1.1.1

### Patch Changes

- 新增多款工具自动接入，补齐模型展示名称与已知能力、上下文限制；优化托盘工具排序、代理开关与底部模型选择面板，减少展开和切换卡顿；补充 T3 Code 深浅主题图标，并将 Trae 国内版、国际版额度和显示设置独立展示。
- 网关供应商与运行工具默认只展示主流项，其余收进「更多」；优先展示 Claude / Codex / WorkBuddy / Grok / Trae 国内 / MiniMax 国内，以及 Claude Code / Codex / DeepSeek Harness。
- 网关配置卡片移至供应商和运行工具列表之前，便于优先查看连接设置。
- 用量托盘的自定义入口改为与主题按钮等大的编辑图标，编辑时用勾选图标完成设置。
- 托盘默认模型选择面板保持固定高度，搜索无结果或模型数量较少时也不改变面板大小。
- 移除托盘顶部重复的「添加运行工具」入口，保留工具列表内的直接接入与配置引导。
- 移除关于页面中隐私协议与问题反馈链接的下划线。

## 1.1.0

### Minor Changes

- 网关凭据不可用时的提示改为检查本机 `~/.ai-usage` 目录权限；桌面端开发版与正式版共用本地凭据文件，不再因钥匙串授权冲突无法保存登录。
- 托盘增加用量 / 网关分页，可展开运行工具、搜索并切换默认模型，并从此添加入口配置本地运行工具。
- 网关支持自定义 API 供应商、局域网共享、端口修改与模型连通性测试；默认模型选择支持搜索筛选，自定义供应商模型名使用短别名展示。
- 新增 CodeArts Agent 数据源：读取 ~/.codeartsdoer/codearts-data/opencode.db 的本地消息记录统计 token 用量，桌面端、CLI 与本地面板同步支持。
- 支持在托盘「用量概览」逐项显示或隐藏订阅额度、费用和 Token 指标、趋势与工具/模型分布，自动记住本机选择，并可随时恢复默认显示。
- Move the gateway into a dedicated panel with compact usage/gateway navigation. Show model capabilities and account billing details, add free-model filtering, and expose gateway connection and runtime configuration as inline cards.
- 将 DeepSeek Harness 从手动引导升级为直接接入：自动写入各 profile 的自定义供应商、默认模型及 Harness 凭据存储，支持桌面启动脚本中的实际数据目录、密钥和模型同步、外部修改保护与可撤销恢复。工具详情使用「接入网关」，保留 Claude Desktop 的手动引导。
- Add a local AI gateway in the Tauri desktop client with provider authorization, model routing, usage history, and AI tool configuration. Refresh shared dashboard controls and typography. Discover Codex sessions from explicit environment roots or the default home directory.
- Archive local gateway request details, converted provider calls, upstream errors and streamed responses with credential redaction, bounded retention and a request log viewer.
- Show an actionable restart message when an older local gateway service returns a plain-text 404, instead of exposing the WebView JSON parsing error. Validate gateway response envelopes before reading their data.

  Wait for sidecar resource preparation before starting Tauri with dashboard HMR, so switching branches cannot leave the new UI connected to an older gateway backend.

- Remove the gray background around gateway runtime loading placeholders.
- 网关模型目录与工具接入使用固定短别名，隐藏供应商 UUID，保留旧长 ID 调用兼容。多账号自动分配并持久化独立别名，迁移已有模型选择且保留配置备份；已知 Claude 模型使用易读显示名称。
- 新增独立 Grok Bot 订阅额度卡片，从本机客户端当前账号读取每周额度和试用到期时间，无需安装 Cursor。支持 macOS 手动授权钥匙串及 Windows 本机加密凭据读取；登录或网络异常时显示提示。
- 统一协议优先级为 Anthropic Messages、OpenAI Responses、Chat Completions。ZCode、OpenCode、Pi 和 MiniMax Code 默认使用 Messages，OpenCode 临时启动配置同步调整；Codex 保留 Responses，Gemini 保留原生协议。新增供应商按已声明支持的协议选择，现有上游协议不自动更改。支持已管理 Chat 配置事务升级及撤销恢复。
- 增加 Gemini 原生网关协议、模型目录与精确计数转发，支持 Gemini CLI 安装探测及可回滚的用户配置接管。跨协议工具调用通过有界内存映射保留原生签名、密文推理和调用 ID，校验账户、模型及参数归属；补充特性头兼容与缓存写入用量明细，对无法转换的能力返回明确错误。
- 新增 PI-Desktop 用量采集：读取本地 pi.sqlite 的 turns 记录，按模型与项目统计 token（含缓存读取、推理 token），在面板中显示为独立来源 `pi-desktop`。
- 同步反馈区分本地采集完成、云端上报完成、待补报、上报失败及未上报状态，避免云端未更新时仍提示同步成功。
- Qoder 各额度池统一显示剩余百分比，并补充 macOS 钥匙串始终允许的授权提示。
- 简化运行工具卡片，将默认模型放在状态右侧并使用 26px 设置按钮。配置外部变更时暂停自动同步，在详情提供重新接入，撤销时恢复重新接入前的外部配置。
- 将 Runtimes 显示名称改为「运行工具」，独立展示 Claude Desktop，并添加 DeepSeek Harness。本机探测支持 dsh 可执行程序与 Harness 桌面应用；提供官方自定义模型 API 的连接参数复制和手动配置引导，记录保持手动配置状态，不声明连接已验证。
- Add a Runtime tool picker with default model selection, compact integration cards, and reversible configuration for MiniMax Code, Pi, and the Claude Code VS Code extension alongside Claude Code, Codex, ZCode, and OpenCode. Add guided Claude Desktop setup without modifying its configuration or claiming a verified connection.

  Display local tool cards in a responsive grid with three full-width columns on desktop, two on smaller windows, and one on narrow screens. Label the entry “添加本地工具”.

  Match the local tool picker to the compact supplier picker and distinguish installed tools from leftover configuration. Detect executable CLIs, valid desktop app bundles and VS Code extension manifests, with cached login-shell PATH discovery and explicit refresh. Keep uninstalled integrations removable.

- Keep date-range tab selection responsive while dashboard data updates and restore indicator animations.
- Keep gateway startup and restart feedback visible for at least one second, and soften usage/gateway panel switches with fade transitions that respect reduced motion preferences.

  Show gateway provider skeletons during initial loading, fade in loaded content, and preserve the last confirmed gateway view during temporary refresh failures.

- 修复快速切换时间范围后持续加载且无法自动刷新的问题，并合并短时间内的重复切换请求。
- 修复 Tauri 桌面端拖动窗口时，顶部筛选栏文字容易被误选中的问题。
- Read Trae international account usage and subscription allowances from its existing IDE login without a conversation database key. Show account-wide snapshots locally, avoid duplicate collection and device uploads, and preserve the last successful usage snapshot when remote collection fails.

## 0.1.16

### Patch Changes

- 修复热力图最右侧日期格、选中描边和末尾月份文字被裁切的问题，Web、Tauri 与 Electron 同步调整。
- 桌宠 Popover 加宽并为旧版阴影预留透明边距，恢复与 Electron 一致的宠物光晕和指针反馈；用量数字复用仪表盘数字组件、动画和字体。

  macOS 桌宠显式清除原生窗口阴影缓存与不透明背景，避免气泡外围出现矩形阴影；开发模式同时监听共用宠物样式与外观配置。

  开发启动等待前端资源构建完成，避免加载上一次构建的气泡样式。

- 修复宠物大小和动画速度滑块拖动卡顿、回跳的问题：拖动期间只更新本地数值，结束后再保存，按序合并原生保存请求并忽略过期响应。Tauri 与 Electron 同步调整。
- 修复 Tauri 桌面端点击“更新并重启”时，将正常停止本地服务误报为故障、短暂显示重试横幅的问题。
- Tauri 桌面端的“应用”设置对齐原 Electron 客户端：统一启动选项顺序、静默启动提示、菜单栏用量选择、更新和设备信息卡片布局。
- 缩小桌面端产物：订阅图标直接加载实际使用的 SVG 组件，避免意外引入 Markdown/公式渲染依赖；Tauri 不再重复携带前端资源，移除运行时类型声明和无用的依赖变体，Web 专属静态资源仅在 Web 构建中保留。
- 修复 Tauri 桌宠菜单触发、拖动后位置保存及取消操作后漫游无法恢复的问题，恢复窗口时将完整窗口限制在当前显示器工作区内，并将用量说明改为面板当前时间范围。

  桌宠点击面板与 Electron 的两行指标、紧凑数值和箭头布局对齐，并在面板时间范围变化及同步完成后刷新已打开的用量。

  Tauri 桌宠配置面板与 Electron 对齐，提供形象预览、社区下载、大小与动作设置，并联动禁用未开启的配置项。

- 修复 macOS Tauri 托盘浮层在显示器边界处无法弹出的问题，统一托盘圆角与原生阴影并移除边框。隐藏 Tauri 启动及恢复中的服务横幅，保留失败重试入口；将本地面板的排行榜按钮移到 GitHub 左侧，与 Electron 一致。
- Tauri 自动更新设置页与工具栏交互对齐 Electron：补充状态说明、失败 Alert、成功 toast 文案，并将更新按钮移到筛选栏最前。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.16

## 0.1.15

### Patch Changes

- 支持生成可嵌入博客 / GitHub README 的 SVG 用量卡片：多样式、链接复制、公开展示标识停用与重置。
- 新增 DevEco Code 用量展示；下载页等工具图标对齐官方品牌。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.15

## 0.1.14

### Patch Changes

- 新增 TeleAgent、KinetAios、Kimi 桌面版用量展示；Kimi 图标适配浅色主题，Codex 改用官方彩色图标。
- 同步 core：跨零点空闲日期补记、数据校对跳过事件等修复。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.14

## 0.1.13

### Patch Changes

- 新增 MiniMax Code、WPS 灵犀（WPS Comate）用量展示；WorkBuddy 改用官方品牌图标。
- 同步 core：OpenCode 2.0、CodeBuddy 整轮用量、Command Code 上报、多项目少报与缺失日期等修复。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.13

## 0.1.12

### Patch Changes

- 概览卡副文案展示请求数与缓存命中率。
- 同步 core：CodeBuddy / Cline / Hermes / ZCode / DSH / Codex 账本与 JSONL 等相关修复。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.12

## 0.1.11

### Patch Changes

- AutoClaw 在「工具与模型用量」等统计图标处改用官方品牌图标，此前借用的是 OpenClaw 图标。
- 设置中新增数据校验：对比本机与线上近 90 天用量，仅校准当前设备，可以本地为准覆盖线上差异。
- 线上用量页支持按设备筛选，多设备账号可只看指定设备的用量。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.11

## 0.1.10

### Patch Changes

- 新增 Command Code、QwenWork（含国内版/国际版）用量展示：同步源、图表与模型列表显示对应图标与品牌色。
- 下载页 Star 旁新增贡献者墙，展示「感谢掘友们的贡献支持」并链到 GitHub contributors。
- 统一卡片汇总、工具筛选和趋势比较口径；趋势改为与紧邻的等长上一周期比较，今天按昨天同期计算。
- 修复排行榜分享卡把已登录但未进前 100 的用户显示成「登录后查看」；榜外改为「100+名」，开启「隐藏自己」时不再展示个人名次。
- 修复 Token 趋势「详细」视图在缓存远大于未缓存输入时把输入画成 0 的问题。
- 修复设置里未勾选复选框在深色模式下几乎不可见；修复白底徽章上 DeepSeek Harness 等内联图标在深色模式变成空白方块。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.10

## 0.1.9

### Patch Changes

- 排行榜公开榜扩到前 100，并在列表顶部置顶展示自己的真实名次。
- 排行榜页在接口加载失败时不再误报「暂无数据」，改为显示明确错误提示并支持一键重试。
- 主题切换收敛为单个按钮，在「跟随系统 → 亮色 → 暗色」间循环，图标显示当前模式。支持跟随系统并实时响应外观变化，手动选择的亮/暗主题会持久化（桌面重启后保持，web 刷新后保持）。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.9

## 0.1.8

### Patch Changes

- 排行榜模型筛选按识别出的厂商动态分组，展示厂商图标和模型数量，并支持同时搜索厂商和模型名称。
- 线上用量页和下载页增加问题反馈入口，悬停或点击可查看微信二维码。
- 用量页与下载页展示 DeepSeek Harness 来源及官方图标。
- 修复项目分布把工作目录编码路径（如 `%2FUsers%2F...`）直接当标题展示的问题。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.8

## 0.1.7

### Patch Changes

- 修复 Desktop、CLI 与 Web 面板每日趋势费用刻度被裁切，较大金额现在可完整显示。
- 排行榜默认显示今天并记住上次选择的时间范围；下载页改为选取 Gitee 最新安装包，并展示支持的工具与 GitHub Star 入口。
- 统一 Desktop 与 Web 的设置弹窗样式。
- 手动同步后弹出成功或失败 Toast。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.7

## 0.1.5

### Patch Changes

- 个人用量页时间范围刷新后仍保留上次选择。
- 排行榜筛选下拉过长时改为内部滚动；同名模型选项去重，避免异步刷新时列表异常。
- 筛选栏补充 GitHub 仓库入口。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.6

## 0.1.4

### Patch Changes

- 同步 core 的费用精度与 unknown 模型对齐逻辑。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.4

## 0.1.3

### Patch Changes

- 拿不到 `tud-sync-status` 水位时，历史补报按本地 90 天窗继续上报，避免队列一直 hold。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.3

## 0.1.2

### Patch Changes

- 本地采集与上报窗口扩到 90 天；历史补报在拿不到服务端地板时留队，避免误标已上报。
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.2

## 0.1.1

### Patch Changes

- 新增排行榜相关页面与配套交互，完善看板侧的展示能力。
- 修复刷新与一批 beta 阶段暴露的界面问题，提升日常使用稳定性。
- 升级内部依赖至 `@juejin-opensource/jusage-core@0.1.1`，整理后发布首个 `0.1.1` 正式版。

## 0.1.1-beta.9

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @juejin-opensource/jusage-core@0.1.1-beta.9

## 0.1.1-beta.8

### Patch Changes

- fix: some bugs
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.8

## 0.1.1-beta.7

### Patch Changes

- fix: some bugs
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.7

## 0.1.1-beta.6

### Patch Changes

- fix: reefresh
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.6

## 0.1.1-beta.5

### Patch Changes

- feat: ranks
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.5

## 0.1.1-beta.4

### Patch Changes

- chore: update
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.4

## 0.1.1-beta.3

### Patch Changes

- fix: some bugs
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.3

## 0.1.1-beta.2

### Patch Changes

- fix: some bugs
- Updated dependencies
  - @juejin-opensource/tud-core@0.1.1-beta.2

## 0.1.1-beta.1

### Patch Changes

- chore: init

## 0.1.1-beta.0

### Patch Changes

- chore: init
