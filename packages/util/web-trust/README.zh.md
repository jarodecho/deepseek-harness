# dsh-web-trust

[English](README.md) | 中文

面向本地 Web GUI 的零依赖浏览器信任栅栏——供每个需要区分可信 `/api` 请求与混淆代理（confused deputy）请求的包共享的纯函数。它是库，不是插件或服务：没有 `ctx`，不注册任何内容，也不持有状态。

## 对外接口

```ts
import { assertTrustedAuthority, isLoopbackHostname, isTrustedApiRequest } from '@deepseek-ai/dsh-web-trust'
```

| 导出项 | 职责 |
|---|---|
| `isLoopbackHostname(hostname)` | 判断经 WHATWG 归一化的 URL hostname 是否指向本机回环权威：`localhost`、IPv6 `::1` 或 `127/8` 中的任意 IPv4 地址。 |
| `isTrustedApiRequest(request, trustedHosts)` | 判断某个 `/api` 请求能否抵达 RPC 桥：`Host` 是回环或已声明的权威，且所有附带的浏览器标记均同源。 |
| `assertTrustedAuthority(entry)` | 断言某个配置的 `trustedHosts` 条目是纯的、规范形 `host[:port]` 权威；任何会被 WHATWG 解析改写的内容都会让加载明确失败。 |

该栅栏防御浏览器针对本地 HTTP API 的两条混淆代理路径：DNS 重绑（Host 指向攻击者域名，而 socket 却连到本服务器）与恶意页面发起的跨站请求。网络可达性与认证不在范围内。

## 模型体验

无。纯浏览器信任栅栏函数不注册任何面向模型的内容。

#### KV Cache 影响

无；这里没有任何内容进入请求前缀。

## 已知限制与暂缓事项

- **不是认证层** — 该栅栏将每个请求绑定到部署的 Host/Origin 权威，但不识别调用者；网络可达性与用户身份由 webserver 配置负责。
