# Agent Note: Phone pairing gate for remote Web access

Status: implemented

English | [中文](2026-08-15-remote-pairing-auth.zh.md)

## Problem

The web GUI's agent runs bash: `/api` is a remote-code-execution-grade surface. The [browser-trust boundary](../architecture/2026-07-28-api-browser-trust-boundary.md) closes the browser confused-deputy holes but is explicitly not authentication, and that note records authentication for genuinely remote deployments as deferred work. Until this change the CLI therefore rejected `--host 0.0.0.0` outright — a usage error stating that the bind would expose remote code execution — which left phone/LAN control of the PC reachable only through a tunnel whose Host the fence happened to accept, still resting on the trusted-network assumption. A phone-driving-the-GUI deployment needs a pairing flow that works in a phone browser, adds a real authentication layer after the fence, and leaves the configuration plane (settings, credentials, native dialogs) loopback-only.

## Decision

`dsh --profile web --host 0.0.0.0` requires `--remote-auth` and exits with a usage error otherwise. The flag enables the `@deepseek-ai/dsh-host-remote-auth` row in the web-app bundle patch; its signing secret comes from `DSH_REMOTE_SECRET` (at least 16 characters — a shorter or missing one fails the boot loudly). A loopback-bound server may also carry `--remote-auth` (tunnel deployments whose requests arrive with a non-loopback Host).

The `remoteAuth` service mints one six-digit pairing code per boot (10-minute TTL, multi-use within the window, per-address lockout after 5 failed exchanges, lockout table pruned), prints it beside the loopback and LAN `/pair` URLs, and serves `/pair`: `GET` answers a static page (Chinese product copy, no script), `POST` validates the code and answers `303 /` with `Set-Cookie: dsh_remote_auth=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=...` (`; Secure` only on an encrypted socket). `/pair` passes the same browser-trust fence against the row's `trustedHosts`, so a DNS-rebound browser never reaches the exchange; the pairing code itself is the only credential the page ever carries.

Tokens are stateless — `v1.<expiresAtSeconds>.<base64url HMAC-SHA256>` over the versioned payload, constant-time verification, 168-hour default lifetime. Verification reads no durable state: a server restart revokes nothing, and the pairing code re-mints on every boot.

The consumer is dsh-client-connection: after its fence, `ctx.get('remoteAuth')` present-and-enabled adds the cookie check to every non-loopback `/api` request and WebSocket upgrade (401 `unauthorized`; the upgrade rejection carries the same status). Loopback stays exempt, and `PRIVILEGED_METHODS` stay loopback-pinned regardless of pairing — pairing authenticates the agent-driving surface, not the configuration plane.

The browser client turns a 401/403 into a terminal state instead of infinite backoff: `HttpStatusError` carries the HTTP status out of the fetch carrier, `ConnectionController` stops in the new `unauthorized` state, the runtime emits `connection/unauthorized`, and the web shell navigates to `/pair` — the successful exchange's `303 /` reloads the app with the cookie and closes the recovery loop.

The fence modules move from dsh-client-connection into a new pure utility package `@deepseek-ai/dsh-web-trust` (`packages/util/web-trust`), because the pairing gate (host) and the browser client (`isLoopbackHostname` inside the client bundle) both consume them and neither direction may create a host↔client package dependency.

## Alternatives considered

- **Tunnel-only instructions, no code change.** Rejected: LAN reachability stays unusable from the product itself, and trust remains a network assumption; the pairing gate replaces the trusted-network assumption with an operator-typed credential.
- **Single-use pairing code.** Rejected: one device per boot window forces server restarts for a second phone; multi-use inside a short TTL plus per-address lockout bounds guessing at the same order without the operational cost.
- **Bearer token in page storage instead of an HttpOnly cookie.** Rejected: any XSS-readable store widens the theft surface; the cookie keeps the token out of page JavaScript.
- **Runtime calls `location.replace('/pair')` directly on the state callback.** Rejected: navigation is shell presentation; the `connection/unauthorized` event keeps the runtime layer presentation-free and lets non-HTTP shells (file:// hosts) opt out of a page that cannot exist for them.
- **Keep the fence in dsh-client-connection and import it from dsh-host-remote-auth.** Rejected: a host package depending on a client-group package inverts the stack; the dependency-free util package is the shared home.
- **Pairing on loopback too.** Rejected: the machine's own browser stays frictionless; the fence plus privileged-method pinning already bound what a loopback caller can reach.

## Consequences

- Phone/LAN use: `dsh web --host 0.0.0.0 --remote-auth` with `DSH_REMOTE_SECRET` set; the phone opens the printed LAN URL, its first `/api` call 401s into `/pair`, and the terminal-printed code opens the session. The PC's own browser never pairs.
- The fence keeps its confused-deputy role and the pairing check runs strictly after it: Host trust and operator authentication are separate, ordered layers. settings/credentials/native dialogs remain loopback-only.
- Known limits, stated in the package README: no per-device revocation (rotate the secret to revoke everything), no built-in TLS (the cookie gains `Secure` only behind an HTTPS-terminating proxy or tunnel), one pairing window per boot.

## Testing

Package units pin token signing/verification (expiry boundary, tamper, wrong secret), the pairing exchange (fence, wrong code, JSON/urlencoded/oversized bodies, expiry, lockout and per-address isolation, window reset on success), and route disposal. A real-composition spec in the web-app bundle boots webserver + remote-auth + connection through the Loader and drives `/pair` and the `/api` 401/cookie chain against the real HTTP server. Startup tests and the built-bin e2e pin the `--host 0.0.0.0` flag pairing, and connection-controller tests pin the terminal `unauthorized` state against 401/403 versus continued backoff for ordinary failures.
