# Tally (`tally-usage`)

基于 [juejin-cn/juejin-usage](https://github.com/juejin-cn/juejin-usage)（MIT 协议）构建的本地优先分支：

- **应用名称**：`Tally`
- **应用 ID**：`dev.solise.tally`
- **核心改动**：
  1. **无掘金账号绑定 & 无浏览器弹窗**：通过极薄开关 `TALLY_LOCAL_ONLY`（`packages/core/src/tally-mode.ts`、`packages/dashboard/src/lib/tally-mode.ts`）彻底移除首次启动自动弹出掘金登录页、隐藏「关联掘金」按钮并禁用向掘金服务上报。
  2. **自定义图标与品牌**：已替换为 Tally 阶梯 T 脉搏图标（透明 PNG + `.ico` / `.icns` + 单色托盘 SVG），并默认不接入官方自动更新源，防止被上游安装包覆盖。
  3. **设备分片 WebDAV 同步**：完全外置于 `packages/core/src/webdav-sync/` 与 `packages/dashboard/src/components/WebDavSyncSettings.tsx`：
     - 兼容坚果云、Nextcloud、Alist / OpenList、群晖 NAS 等标准 WebDAV 服务；
     - 远端按 `<remotePath>/devices/<deviceId>/<YYYY-MM>.jsonl` 分目录存放，仅上传有变更的月份分片；
     - 多台电脑在同一半小时内使用同一模型/项目时，在本地聚合层自动**累加合并**而非互相覆盖；
     - 不会同步本机路径强绑定的 `cursors/`，避免多端冲突。

## 关联你自己的 GitHub 仓库

在 GitHub 创建空仓库（或 Fork `juejin-cn/juejin-usage` 并重命名为 `tally-usage`）后执行：

```bash
git remote add origin https://github.com/Solise127/tally-usage.git
git push -u origin main
git push -u origin tally
```

## 跟随上游更新（低冲突工作流）

本仓库保持 `main` 与上游完全一致，所有 Tally 改动集中在 `tally` 分支，且新增逻辑独立成目录、上游文件只留极少量 Hook：

```bash
# 1. 拉取上游最新代码
git fetch upstream

# 2. 更新本地 main（保持干净）
git checkout main
git merge --ff-only upstream/main

# 3. 切回 tally 分支合并上游更新
git checkout tally
git merge upstream/main
```

## 本地开发与打包

```bash
# 安装依赖（跳过未使用的 Electron 二进制下载，加快速度）
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install

# 构建 core 与 dashboard
pnpm --filter @juejin-opensource/jusage-core build
pnpm --filter @juejin-opensource/jusage-dashboard build

# 启动 Tauri 桌面端开发模式
pnpm dev:desktop:tauri

# 打包 Windows / macOS 安装包
pnpm build:desktop:tauri
```
