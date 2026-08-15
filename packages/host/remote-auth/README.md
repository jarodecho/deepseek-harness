# @deepseek-ai/dsh-host-remote-auth

English | [中文](README.zh.md)

Phone pairing authentication for remote Web GUI access. When `enabled`, the service mints one six-digit pairing code at boot, prints it beside the machine's reachable `/pair` URLs, and serves the `/pair` exchange page: a submitted code buys an HttpOnly session cookie whose stateless HMAC token the `/api` transport consults after its browser-trust fence. Loopback stays exempt, so the machine's own browser never pairs. Disabled (the default), the service registers nothing and authorizes everything.

## Config

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Mount the gate; the composition wires this from the `--remote-auth` flag. |
| `secret` | — | HMAC signing secret, at least 16 characters; required when enabled. Supplied by the composition (e.g. `!!js process.env.DSH_REMOTE_SECRET`), never logged. |
| `trustedHosts` | `[]` | Non-loopback authorities the deployment serves, validated with the same bare-authority rule as the connection plugin's fence entries. |
| `pairingTtlMinutes` | `10` | Pairing code lifetime, counted from boot. |
| `sessionTtlHours` | `168` | Session cookie/token lifetime, counted from each successful exchange. |
| `maxPairAttempts` | `5` | Failed exchanges allowed per client address inside one pairing window before lockout. |

## Service and flow

The service mounts one exact `/pair` route on the `webServer` service, dispatching on method: `GET` answers the static pairing page (Chinese product copy, no script; the `?retry=1` marker renders the failure notice), `POST` runs the exchange. Both directions pass the browser-trust fence from [@deepseek-ai/dsh-web-trust](../../util/web-trust/README.md) against `trustedHosts`, so DNS-rebound or cross-site browsers never reach the exchange. A successful exchange answers `303 /` with `Set-Cookie: dsh_remote_auth=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=...` (`; Secure` on an encrypted socket).

Tokens are stateless: `v1.<expiresAtSeconds>.<base64url HMAC-SHA256>` over the versioned payload, verified with a constant-time comparison. Verification consults no durable state, so a server restart revokes nothing; the pairing code itself is in-memory and is re-minted on every boot. The code stays valid for its whole window (several devices may pair), while failures per client address count toward a lockout window bounded by pruning.

The authorization side is `RemoteAuth#isAuthorized(request)`: the [connection plugin](../../client/connection/README.md) reads `ctx.get('remoteAuth')` and, when present and enabled, answers `401 unauthorized` to any non-loopback `/api` request or WebSocket upgrade whose cookie does not verify. Loopback requests skip the check entirely, and the connection plugin's privileged methods stay loopback-pinned regardless of pairing.

## Model Experience

None, as the phone pairing gate guards the HTTP transport; its surface is the `/pair` page and the `/api` authorization check, nothing reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **One pairing window per boot** — the code lives in memory and a restart mints a new one; already-issued cookies stay valid because tokens are stateless.
- **No per-device revocation** — closing one paired phone requires rotating the `secret` (invalidating every token) rather than revoking one cookie.
- **No built-in TLS** — LAN serving is plain HTTP until a reverse proxy or tunnel terminates HTTPS; the cookie carries `Secure` only when the socket is encrypted.
- **Privileged methods remain loopback-only** — settings, credentials, and native dialogs stay pinned to the machine's own browser; the pairing gate does not widen them.
