# Trae 国际版 / 国内版用量与额度（Tauri）

Tauri 桌面端及本地 CLI 面板现在可复用 Trae 国际版、Trae CN（国内版）已有登录态，读取官网 Usage Events 和账号额度。它们不需要 SQLCipher 会话数据库密钥，不需要关闭 SIP、修改应用签名、读取进程内存或安装 `trae-db-recovery`。

## 使用方式

1. 在 Trae 国际版中登录账号，再打开用量面板执行同步。
2. 订阅区域可显示「Trae 国际版」；设置中的订阅渠道开关可控制显示。卡片刷新读取的是额度，不是历史用量；历史用量使用面板同步入口。
3. 默认读取 macOS `~/Library/Application Support/Trae/User/globalStorage/storage.json`，也识别 `TRAE` 和 `TRAE SOLO` 目录。Windows 从 `%APPDATA%`、Linux 从 `$XDG_CONFIG_HOME` 或 `~/.config` 查找相同目录。自定义安装可通过 `TRAE_HOME` 指定应用数据根目录。

只读取 `iCubeAuthInfo://icube.cloudide` 登录记录，支持 JSON 和带完整性校验的 byteCrypto 封装。登录凭据仅在内存中用于访问固定的 Trae 官方地址，不写入本项目队列、日志或订阅响应；不保存提示词和原始会话 ID。登录过期时，在 Trae 中重新登录，本项目不替 Trae 刷新或改写凭据。

默认使用国际版 SG 服务；按 Trae 客户端的地区规则，优先读取 `userRegion._aiRegion`，其次读取 `account.uidRegion`、`aiRegion`，兼容旧的 `region`；明确标记 US 时使用 US 服务。不会把凭据转发到自定义地址或跟随重定向。未知登录格式和地区会显示读取失败。还未启用官网采集时，原有手动配置密钥的数据库采集路径继续有效；本项目不会自动获取数据库密钥。

## 统计范围与限制

- **官网数据属于整个账号的所有设备。** 在本地面板、Tauri 托盘及本地统计中展示，暂不上报掘金和排行榜，以免每台设备重复上传同一份账号数据。
- 用量按官网 `usage_time` 放入半小时桶，并使用面板已有时区设置汇总日期。不能据此还原跨日会话的逐次请求时间、项目和请求数：项目为 unknown，请求数标为不完整。
- 输入 Token 沿用现有 Trae 采集器的口径：输入包含缓存读取，展示的非缓存输入为 `input_token - cache_read_token`，总量不再额外加一次缓存读取。这个官网内部字段口径仍需要真实账号与官网对照；**非零缓存写入及缓存读取大于输入的记录暂不采纳，整批保留旧快照并提示**，避免未经验证的重复累计。
- 费用直接展示官网 `dollar_float`（包括 0），不按公开模型价格重新推算。
- 正常后台采集最短间隔 10 分钟；手动同步可立即重试。完整翻页成功后替换窗口内旧快照，重复同步不会累加，更新、移位或删除的桶会撤回。单次分页装不下时按时间对半切开继续拉；分页失败、格式变化、限流及断网保留上次数据。
- 官网采集启用后不再同时解析对应版本（国际版 / 国内版）数据库。首次成功切换时，窗口内旧数据库桶被撤回；另一版本的数据库采集仍独立保留。账号切换后，下一次成功同步会替换先前账号的官网历史；请求失败时保留原有本地历史，不将其混入新账号额度卡片。
- 卡片套餐由实际 `product_type` 决定；基础、奖励和额外额度是额度类别，不是套餐等级。只支持返回金额限额的套餐，不把旧计次套餐换算成美元。
- 历史窗口以官网实际返回为准，服务端可能限制可查询历史。服务端未提供的历史不会被补造。

## Trae 国内版官网用量

- 登录态读取方式与国际版一致，默认查找 `Trae CN`、`TRAE CN`、`TRAECN`、`TRAE CN SOLO` 目录，可通过 `TRAE_CN_HOME` 指定根目录；只接受 `region = cn` 的登录。
- 国内版旧用量接口固定发往 `https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session`，请求体使用 `usage_type: [7]`，并按不超过 30 天的窗口分块；国际版仍发送 `[5, 6]`。写入独立 collector `trae-cn-api`，国际版仍为 `trae-global-api`。两份同步状态分别保存在 `trae-usage-state.json` / `trae-cn-usage-state.json`。
- 2026-12-11 起的国内版用量还会读取 `query_user_usage_primary` 与 `query_user_usage_detail`，单次窗口不超过 31 天。明细 `secondary_aggregation_id` 与旧接口 `session_id` 相同，重叠会话优先保留带 Token 的旧记录。新接口不返回 Token 时，再向 `https://trae-api-cn.mchost.guru/api/v1/commercial/get_session_usage` 补齐；补不齐则整批失败并保留旧快照。
- 国内版用量快照只替换 `trae-cn-api` 与旧 `trae-cn-ide` 数据库桶，不影响国际版任何 collector。只有官网快照成功后才跳过国内版加密数据库解析；首次官网失败仍继续读本地库。
- 国内版按积分计费，抓包中的 `dollar_float` 经常为 0，实际金额在人民币字段。只有正数 `dollar_float` 才当作官网美元费用；0 或缺失时回退到模型价格表，不把 `cost_money_float` 当成美元。字段非法仍整批失败并保留旧快照。国内版缓存写入计入 `cache_creation_input_tokens`，不再因为非零写入整批失败。
- 与国际版一样属于账号级汇总数据，仅本地展示，不上报云端。

## 验证状态与接口依据

本次覆盖了合成登录记录、加密登录封装、SG/US 地址选择、分页、更新和撤回、失败保留、账号切换、零费用、上传隔离及 Tauri 本地 API 链路测试。

2026-11-05 已在 macOS、Trae 国际版 3.6.13 的真实 Free 账号上验证 SG 服务：成功读取 byteCrypto 登录封装、金额额度和官网历史用量；在隔离临时目录运行真实 Tauri sidecar，经本地 HTTP 接口完成额度查询、用量同步及汇总查询，第二次同步没有新增桶。实测确认用量接口需要采用每页 20 条（100 条请求返回 HTTP 400），已补回归断言。验证未改写 Trae 文件，未上传账号用量，也未将真实登录记录或原始会话数据加入仓库。

**Windows/Linux、US 服务、非零缓存写入及原生 GUI 展示仍未实机验证；输入与缓存的口径仍需与官网展示进一步对照。** 本方案使用内部接口，Trae 升级后字段及认证方式可能变化。

国内版用量接口依据：公开的 Trae CN 客户端与同类工具使用 `usage_type: [7]`。2026-12-22 起旧逐条接口不再返回新客户端用量，2026-12-11 起的记录改由 `query_user_usage_primary` / `query_user_usage_detail` 提供，会话 Token 可由 `get_session_usage` 补齐。本机 Trae CN 登录态在复核时已过期（接口返回 `code: 1001`），**国内版官网用量尚未用真实有效账号完成线上验证**；若字段不符，解析会整批失败并保留上次数据。上线前建议用有效登录账号复核一次国内版用量返回值。

- [Issue #226 与账号用量接口实测讨论](https://github.com/juejin-cn/juejin-usage/issues/226)
- [Trae 官网账户页](https://www.trae.ai/account-setting)：2026-11-05 核对官网公开脚本中的 `query_user_usage_group_by_session`、`user_current_entitlement_list` 请求和套餐/额度字段。
- [Tokscale 的 Trae 登录封装和分页协议说明](https://github.com/junhoyeo/tokscale/blob/main/crates/tokscale-cli/src/trae.rs)：用于交叉核对 byteCrypto 格式、SG 域名和会话查询请求。
