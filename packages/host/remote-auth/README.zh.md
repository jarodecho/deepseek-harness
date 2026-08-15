# @deepseek-ai/dsh-host-remote-auth

[English](README.md) | 中文

面向远程 Web GUI 访问的手机配对认证。启用（`enabled`）后，服务在启动时生成一个 6 位配对码，连同本机可达的 `/pair` 地址一起打印出来，并提供 `/pair` 配对页：提交的配对码换取一个 HttpOnly 会话 cookie，其无状态 HMAC 令牌由 `/api` 传输层在浏览器信任围栏之后校验。loopback 始终豁免，因此电脑本机的浏览器永远不需要配对。禁用（默认）时服务不注册任何内容，并对一切请求放行。

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 挂载配对门禁；组合层由 `--remote-auth` 标志写入。 |
| `secret` | — | HMAC 签名密钥，至少 16 个字符；启用时必填。由组合层提供（例如 `!!js process.env.DSH_REMOTE_SECRET`），绝不打日志。 |
| `trustedHosts` | `[]` | 部署对外服务的非 loopback authority，按与 connection 插件围栏条目相同的裸 authority 规则校验。 |
| `pairingTtlMinutes` | `10` | 配对码有效期（分钟），自启动起算。 |
| `sessionTtlHours` | `168` | 会话 cookie/令牌有效期（小时），自每次成功交换起算。 |
| `maxPairAttempts` | `5` | 一个配对窗口内每个客户端地址允许的失败交换次数，超过后锁定。 |

## 服务与流程

服务在 `webServer` 服务上注册一条 exact 路由 `/pair`，按方法分发：`GET` 返回静态配对页（中文产品文案、无脚本；`?retry=1` 标记渲染失败提示），`POST` 执行交换。两个方向都会按 `trustedHosts` 过一遍来自 [@deepseek-ai/dsh-web-trust](../../util/web-trust/README.md) 的浏览器信任围栏，因此 DNS 重绑定或跨站浏览器无法触达交换端点。交换成功时返回 `303 /`，并写入 `Set-Cookie: dsh_remote_auth=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=...`（加密 socket 上追加 `; Secure`）。

令牌是无状态的：对版本化载荷做 `v1.<到期秒数>.<base64url HMAC-SHA256>` 签名，校验用常数时间比较。校验不依赖任何持久状态，所以重启服务不会吊销任何令牌；配对码本身只在内存中，每次启动重新生成。配对码在有效期内可多次使用（多台设备都能配对），单个客户端地址的失败次数计入有界清理的锁定窗口。

授权侧是 `RemoteAuth#isAuthorized(request)`：[connection 插件](../../client/connection/README.md) 读取 `ctx.get('remoteAuth')`，当服务存在且启用时，对任何 cookie 校验失败的非 loopback `/api` 请求或 WebSocket 升级返回 `401 unauthorized`。loopback 请求完全跳过该检查，且无论是否配对，connection 插件的特权方法始终锁定在本机。

## Model Experience

None, as the phone pairing gate guards the HTTP transport; its surface is the `/pair` page and the `/api` authorization check, nothing reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **每次启动只有一个配对窗口**——配对码只存内存，重启会生成新码；已发放的 cookie 因令牌无状态而继续有效。
- **不支持按设备吊销**——断开某台已配对手机需要轮换 `secret`（使所有令牌失效），而不是吊销单个 cookie。
- **没有内置 TLS**——局域网访问在反向代理或隧道终结 HTTPS 之前是明文 HTTP；cookie 仅在 socket 加密时携带 `Secure` 属性。
- **特权方法仍仅限本机**——设置、凭据和原生对话框继续锁定在电脑自己的浏览器上，配对门禁不会放宽它们。
