# Contributing Guide

源码仓库：[juejin-cn/juejin-usage](https://github.com/juejin-cn/juejin-usage)。

## 安装依赖的注意事项
需要 Node.js >= 20。克隆后先在仓库根执行 `pnpm install`。

如 `pnpm install` 卡在 electron postinstall

Electron 二进制默认从 GitHub Releases 拉取；国内网络可能会超时

请在安装前设置环境变量：

```bash
# Git Bash / macOS / Linux
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
export ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
pnpm install
```

```powershell
# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
pnpm install
```

从 `main` 拉分支，PR 回 `main`。

## 提 Issue

先按场景选对入口：

| 场景 | 去处 |
| --- | --- |
| 装不上、面板打不开、`LOCAL_RUNTIME_NOT_READY` | 先看 [FAQ](./FAQ.md) |
| 不确定是不是 Bug、想问用法、想先讨论方案 | [Discussions](https://github.com/juejin-cn/juejin-usage/discussions) |
| 可复现的缺陷 | [🐞 Bug 报告](https://github.com/juejin-cn/juejin-usage/issues/new?template=bug-report.md) |
| 新功能 / 改进建议 | [🆕 需求与改进](https://github.com/juejin-cn/juejin-usage/issues/new?template=feature-request.md) |

Bug 报告务必写清**端、版本、操作系统、复现步骤**，缺这几项我们没法定位。日志在 `~/.ai-usage/logs/` 下（`daemon.log` / `sync.log` / `notify.log`）。

## 分支规范

`<end>` 只能是 `desktop` | `cli` | `web`。

| 类型 | 格式 | 示例 |
|------|------|------|
| 新功能 | `feat/<end>/<short-desc>` | `feat/cli/service-status` |
| 修 bug | `fix/<end>/<short-desc>` | `fix/web/rank-layout` |
| 文档 / 构建 / 依赖 | `chore/<short-desc>` | `chore/readme-assets` |

跨端改动用影响最大的一端，PR 正文写清范围（例如 `feat/web/share-card`，注明 Desktop renderer 同步改了）。

Fork [juejin-cn/juejin-usage](https://github.com/juejin-cn/juejin-usage) → 按上面开分支 → 提交 Pull Request。

## Commit 规范

采用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)，主语用英文：

```text
<type>(<scope>): <subject>
```

`<type>`：`feat` | `fix` | `docs` | `style` | `refactor` | `perf` | `test` | `build` | `ci` | `chore`

`<scope>` 可选，填模块名：`desktop` | `cli` | `web` | `dashboard` | `core` | `pricing` 等。

```text
feat(web): add GitHub repository link to leaderboard filter chrome
fix(pricing): avoid guessing Cursor models as MiniMax
chore(release): point auto-update feeds to v0.1.6
```

## 提 PR

PR 会自动带出模板，按模板填完即可。几个容易踩的点：

- **带上 changeset。** 影响用户的改动都要跑 `pnpm changeset`，并把生成的文件一起提交；纯文档 / CI 改动可跳过。描述写「对用户的影响」而非实现方式，详见 [发版与里程碑规范](./RELEASE.md#changeset-怎么写)。
- Web 专属 UI 放在 `apps/web/src`。CLI 和 Tauri 使用 `packages/dashboard/src`。
- **跨端改动**在 PR 正文写清影响范围。
- 合并前确保 `pnpm build` 和 `pnpm test` 通过。`pnpm test` 会先构建再跑各包的测试；只想跑单个包时用 `pnpm --filter @juejin-opensource/jusage-core test`（把包名换成 `jusage` / `jusage-dashboard` / `jusage-desktop` 即可）。

PR 推上来后 CI（`.github/workflows/ci.yml`）会在 Ubuntu + Node 22 上跑同一套命令：`pnpm build` → 桌面端 `typecheck` → 各包的测试。CI 红了先看是哪个包哪一步挂的，本地用上面对应的 `--filter` 命令复现。

## 贡献用量卡片

卡片维护在 [`cards/`](./cards/README.md)，每款独立包含 SVG 模板和元信息。新增样式后运行 `node scripts/build-usage-cards.mjs`，将资源与生成清单一起提交；面板和图片渲染使用同一份清单。

## 按端启动

数据目录：`~/.ai-usage/`。同一时刻不要同时开 Desktop 和 CLI（Desktop 会抢 runtime 并停掉 CLI 服务）。

本地 CLI 用量页（`http://127.0.0.1:8452`）和线上用量页（`https://juejin.cn/aiusage/`）分别由 `packages/dashboard` 和 `apps/web` 提供。

### Desktop

默认本地启动 Tauri（`apps/desktop-tauri`），需要 Node.js 22.15.0 运行时、Rust 和平台原生工具链，见 [Tauri 开发说明](apps/desktop-tauri/README.md)。

```bash
pnpm install
# 监听源码，保存后自动构建并重启 Tauri
pnpm dev:desktop
pnpm start:desktop
# Electron 开发入口
pnpm dev:desktop:electron
pnpm start:desktop:electron
```

### Desktop Tauri（实验性）

路径：`apps/desktop-tauri`。保留原有 Electron 客户端，分阶段接入。
开发与构建需要 Rust 和平台原生工具链，详见 [Tauri 开发说明](apps/desktop-tauri/README.md)。

```bash
pnpm dev:desktop:tauri
pnpm build:desktop:tauri
```

### CLI

路径：`packages/cli`（面板来自 `packages/dashboard`）

```bash
pnpm install
pnpm start:cli        # 构建后启动，面板 http://127.0.0.1:8452
pnpm dev:cli          # CLI API :8452 + Vite HMR :5194（开发请打开 5194）
```

改 UI 后若用 `start:cli`，需再跑一次 `pnpm build:cli`。

CLI 首页订阅卡片直接读取本机供应商登录状态，无需运行本项目 Desktop；供应商自身的本地服务依赖仍然有效。Node 20 下读取 Cursor / VS Code 数据库需在 PATH 中安装 `sqlite3`。订阅接口只供回环地址面板使用，线上 Web 和通过 `--host` 暴露的远程面板不提供此能力。

### Web

路径：`apps/web`。Web 独立管理路由、Tailwind CSS 布局、shadcn/ui + Base UI 组件（Vega 风格）和 Tabler Icons，既有业务页面暂时复用 Dashboard 实现。运行 `pnpm build:web` 后部署 `apps/web/dist` 到 `/aiusage/`。Web 的本地环境变量放在 `apps/web/.env.development.local`。

部署时，将 `/aiusage/2026` 和 `/aiusage/2026/` 内部重写到构建产物 `2026.html`。此规则需要在 SPA 的 `index.html` 回退规则之前生效，确保分享平台可以直接从 HTML 读取年报描述。

**方式 A：Whistle**（`https://juejin.cn/aiusage/`）

```bash
pnpm dev:web
```

1. 安装并启动 [Whistle](https://wproxy.org/)（端口 `8899`）或 [whistle 客户端](https://github.com/avwo/whistle-client)（可自动装证书）：

```bash
npm i -g whistle
w2 start
```

浏览器 / 系统代理 `127.0.0.1:8899`。首次 HTTPS 需信任根证书：`http://127.0.0.1:8899` → HTTPS，或 `w2 ca`。

2. Rules：

```text
juejin.cn enable://https
juejin.cn/aiusage/ http://localhost:5194/aiusage/
```

3. 打开 `https://juejin.cn/aiusage/`

**方式 B：Vite proxy**（`http://localhost:5194/aiusage/`）

```bash
pnpm dev:web:proxy
```

1. 登录 `https://juejin.cn`
2. DevTools → Application → Cookies：把 `juejin.cn` 的登录会话拷到 `localhost`（同名同值；含 HttpOnly；不要勾 Secure）
3. 打开用量页并刷新

## 发版

发版、里程碑与 changelog 由维护者按 [发版与里程碑规范](./RELEASE.md) 执行。
