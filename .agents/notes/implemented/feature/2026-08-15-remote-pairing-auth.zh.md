# Agent Note: 远程 Web 访问的手机配对门禁

Status: implemented

[English](2026-08-15-remote-pairing-auth.md) | 中文

## Problem

Web GUI 的 agent 会运行 bash：`/api` 是远程代码执行级别的面。[浏览器信任边界](../architecture/2026-07-28-api-browser-trust-boundary.md)堵住了浏览器混淆代理人漏洞，但它明确不是认证层，该笔记把面向真正远程部署的认证记录为延期工作。因此本改动之前，CLI 干脆拒绝 `--host 0.0.0.0`——以用法错误说明该绑定会把远程代码执行暴露给网络——手机/LAN 控制电脑只能走隧道，依赖围栏恰好放行的 Host，且仍然建立在"网络可信"的假设上。手机驱动 GUI 的部署需要一个能在手机浏览器里完成的配对流程：在围栏之后加一层真正的认证，同时让配置面（settings、credentials、原生对话框）继续只允许本机访问。

## Decision

`dsh --profile web --host 0.0.0.0` 必须同时携带 `--remote-auth`，否则以用法错误退出。该标志启用 web-app bundle patch 中的 `@deepseek-ai/dsh-host-remote-auth` 行；其签名密钥来自 `DSH_REMOTE_SECRET`（至少 16 个字符——缺失或过短都会让启动响亮失败）。loopback 绑定的服务器也可以带 `--remote-auth`（请求以非 loopback Host 到达的隧道部署）。

`remoteAuth` 服务每次启动铸造一个 6 位配对码（10 分钟有效、窗口内可多次使用、单地址 5 次失败交换后锁定、锁定表有界清理），连同 loopback 与 LAN 的 `/pair` 地址一起打印，并提供 `/pair`：`GET` 返回静态页面（中文产品文案、无脚本），`POST` 校验配对码并应答 `303 /`，写入 `Set-Cookie: dsh_remote_auth=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=...`（仅在加密 socket 上追加 `; Secure`）。`/pair` 同样按行的 `trustedHosts` 过浏览器信任围栏，因此 DNS 重绑定浏览器永远到不了交换端点；页面承载的唯一凭据就是配对码本身。

令牌无状态——对版本化载荷做 `v1.<到期秒数>.<base64url HMAC-SHA256>`，常数时间校验，默认 168 小时有效。校验不读取任何持久状态：重启服务不吊销任何令牌，配对码每次启动重新铸造。

消费方是 dsh-client-connection：在其围栏之后，`ctx.get('remoteAuth')` 存在且启用时，对每个非 loopback `/api` 请求和 WebSocket 升级追加 cookie 检查（401 `unauthorized`；升级拒绝携带相同状态码）。loopback 始终豁免，且无论是否配对，`PRIVILEGED_METHODS` 仍锁定本机——配对认证的是 agent 驱动面，不是配置面。

浏览器客户端把 401/403 变成终态而非无限退避：`HttpStatusError` 把 HTTP 状态带出 fetch 载具，`ConnectionController` 停在新增的 `unauthorized` 状态，runtime 发出 `connection/unauthorized`，web 壳导航到 `/pair`——交换成功的 `303 /` 带着 cookie 重新加载应用，闭环恢复。

围栏模块从 dsh-client-connection 迁入新的纯工具包 `@deepseek-ai/dsh-web-trust`（`packages/util/web-trust`）：配对门禁（host）与浏览器客户端（客户端 bundle 内的 `isLoopbackHostname`）都要消费它们，而任何方向都不允许形成 host↔client 包依赖。

## Alternatives considered

- **只写隧道说明，不改代码。** 不予采纳：产品本身无法使用 LAN 可达性，信任仍是网络假设；配对门禁用操作者手输的凭据取代"网络可信"假设。
- **配对码单次使用。** 不予采纳：每台设备一个启动窗口意味着第二台手机配对就得重启服务；短 TTL 内多次使用加按地址锁定，以同等的猜测代价免去这一运维负担。
- **用页面存储里的 bearer 令牌代替 HttpOnly cookie。** 不予采纳：任何 XSS 可读的存储都会扩大窃取面；cookie 让令牌远离页面 JavaScript。
- **runtime 在状态回调里直接调用 `location.replace('/pair')`。** 不予采纳：导航是壳的呈现职责；`connection/unauthorized` 事件让 runtime 层保持无呈现，并让非 HTTP 壳（file:// 宿主）可以对不存在的页面选择退出。
- **围栏留在 dsh-client-connection，由 dsh-host-remote-auth 导入。** 不予采纳：host 包依赖 client 组包颠倒了栈；零依赖的工具包才是共享归宿。
- **loopback 也要配对。** 不予采纳：本机浏览器保持零摩擦；围栏加特权方法锁定已经约束了 loopback 调用方能触达的范围。

## Consequences

- 手机/LAN 使用方式：设置 `DSH_REMOTE_SECRET` 后运行 `dsh web --host 0.0.0.0 --remote-auth`；手机打开打印出的 LAN 地址，第一次 `/api` 调用以 401 进入 `/pair`，输入终端打印的配对码即可开始会话。电脑自己的浏览器永远不用配对。
- 围栏保持混淆代理人防御角色，配对检查严格在其之后执行：Host 信任与操作者认证是分离、有序的两层。settings/credentials/原生对话框仍仅限本机。
- 已知局限（载于包 README）：不支持按设备吊销（轮换 secret 即全部吊销）、无内置 TLS（cookie 仅在 HTTPS 终结代理或隧道之后获得 `Secure`）、每次启动一个配对窗口。

## Testing

包级单测固定令牌签发/校验（到期边界、篡改、错误密钥）、配对交换（围栏、错误配对码、JSON/urlencoded/超长请求体、过期、锁定与按地址隔离、成功后窗口重置）以及路由销毁。web-app bundle 里的真实组合测试通过 Loader 启动 webserver + remote-auth + connection，并对真实 HTTP 服务器驱动 `/pair` 与 `/api` 的 401/cookie 链路。启动测试与 built-bin e2e 固定 `--host 0.0.0.0` 的标志配对关系，connection-controller 测试固定 401/403 的 `unauthorized` 终态与普通失败的持续退避。
