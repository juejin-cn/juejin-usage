# Issue #298：Tauri 订阅额度请求绕过系统代理

迁移到 Tauri 后，订阅额度请求仍由 Node sidecar 执行，但只调用 `globalThis.fetch`（`packages/core/src/subscription/transport.ts` 的默认值）。旧 Electron 主进程在启动时注入过 `electron.net.fetch`（`apps/desktop/src/main/subscription-fetch.ts`），这一步没有迁移，于是需要在系统代理下访问 `chatgpt.com` 的环境恒显示「网络异常或读取超时」。

## 修复

新增 `packages/core/src/subscription/system-proxy.ts`，不引入新依赖：

- **代理解析**：`HTTPS_PROXY` / `http_proxy` / `ALL_PROXY`（大小写形式）优先，`NO_PROXY` 支持精确主机、域名后缀、`*` 与端口限定；macOS 无环境变量时读取 `scutil --proxy`（系统设置 → 网络 → 代理）。解析结果缓存 60 秒，`scutil` 单次调用限制 2 秒。
- **https**：CONNECT 隧道。`http.Agent` 会忽略 `options.createConnection`，因此隧道放在自定义 `TunnelAgent` 的 `createConnection` 里；隧道建立后再 `tls.connect`，保持证书校验。
- **http**：以绝对形式（absolute-form）直接发给代理。
- **无代理时**：完全交给 `globalThis.fetch`，直连行为不变。
- **语义**：保留调用方的 `redirect: 'error'`、`AbortSignal`、20 秒超时与请求体（字符串 / `URLSearchParams` / Buffer）；SOCKS 与 PAC 自动配置不处理，遇到时保持直连。

注入点：

- `apps/desktop-tauri/src/host/runtime.ts` 的 `boot()` 第一行调用 `installSubscriptionProxyTransport()`，Finder 启动也生效。
- `packages/cli/src/index.ts` 的 `main()` 同样注入，CLI 面板与 `jusage` 单次命令受益。

## 错误码

`CodexSubscriptionSnapshot` 增加 `errorCode`（仅错误码，不含 URL 与凭据）。证书读数的 catch 不再吞掉失败类型：

| errorCode | 含义 |
|---|---|
| `ETIMEDOUT` | 请求或代理连接超时 |
| `ENOTFOUND` / `EAI_AGAIN` | 域名解析失败 |
| `ECONNREFUSED` / `ECONNRESET` / `ENETUNREACH` | 连接失败 |
| `PROXY_CONNECT_FAILED` | 代理拒绝 CONNECT |
| `INVALID_RESPONSE` | 200 但响应不是预期 JSON |
| 其他 | 原始 Node 错误码，兜底 `NETWORK_ERROR` |

`message` 会针对超时、解析、连接、代理、证书分别给出提示，并附带错误码，便于用户与维护者区分失败原因。

## 验证

- `packages/core/test/subscription-proxy.test.ts`：代理 URL 解析、`NO_PROXY`、`scutil` 输出解析、http 经代理转发、https CONNECT、`redirect: 'error'`、无代理回退、注入后读者走代理、Codex 错误码。
- `pnpm build` 全绿（core / dashboard / cli / web / desktop / desktop-tauri）。
- core 全量测试 1039 通过；唯一失败 `agent-router` 的 LAN 用例是当前机器网卡返回 `192.168.166.0` 导致的 `EADDRNOTAVAIL`，与本改动无关。
- 未在真实系统代理环境下的打包应用内验证；本地用假代理与假目标服务覆盖了隧道与转发路径。
