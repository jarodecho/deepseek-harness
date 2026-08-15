/**
 * Zero-dependency browser-trust fence for the local Web GUI. `isLoopbackHostname`
 * classifies a normalized URL hostname as the loopback authority, while
 * `isTrustedApiRequest` / `assertTrustedAuthority` defend every `/api` request
 * against DNS-rebinding and cross-site confused-deputy paths. The package is a
 * pure library: no runtime dependencies, no state, no events.
 * @module @deepseek-ai/dsh-web-trust
 */

export * from './api-request-trust.ts'
export * from './loopback-hostname.ts'
