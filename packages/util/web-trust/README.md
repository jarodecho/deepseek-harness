# dsh-web-trust

English | [中文](README.zh.md)

Zero-dependency browser-trust fence for the local Web GUI — the pure functions shared by every package that must tell a trusted `/api` request from a confused-deputy one. It is a library, not a plugin or service: no `ctx`, registers nothing, and holds no state.

## API

```ts
import { assertTrustedAuthority, isLoopbackHostname, isTrustedApiRequest } from '@deepseek-ai/dsh-web-trust'
```

| Export | Role |
|---|---|
| `isLoopbackHostname(hostname)` | Whether a WHATWG-normalized URL hostname names the local loopback authority: `localhost`, IPv6 `::1`, or any IPv4 address in `127/8`. |
| `isTrustedApiRequest(request, trustedHosts)` | Whether one `/api` request may reach the RPC bridge: the `Host` is loopback or a declared authority, and any attached browser markers are same-origin. |
| `assertTrustedAuthority(entry)` | Asserts one configured `trustedHosts` entry is a bare, canonical `host[:port]` authority; anything WHATWG parsing would rewrite fails the load loudly. |

The fence defends the two confused-deputy paths a browser opens against a local HTTP API: DNS rebinding (Host names the attacker's domain while the socket reaches this server) and cross-site requests fired from a malicious page. Network reachability and authentication stay out of scope.

## Model Experience

None, as the pure browser-trust fence functions register nothing model-facing.

#### KV Cache effect

None; nothing here enters a request prefix.

## Known Limitations and Deferred Work

- **Not an authentication layer** — the fence binds each request to the deployment's Host/Origin authority but does not identify the caller; network reachability and user identity stay with the webserver configuration.
