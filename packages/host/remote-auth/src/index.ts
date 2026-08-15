/**
 * @deepseek-ai/dsh-host-remote-auth — phone pairing authentication for remote
 * Web GUI access. When enabled, the service mints one pairing code at boot,
 * prints it beside the machine's reachable URLs, and serves the `/pair`
 * exchange page: a submitted code buys an HttpOnly session cookie whose
 * stateless HMAC token the `/api` transport consults after its browser-trust
 * fence. Loopback stays exempt, so the machine's own browser never pairs.
 * Disabled (the default), the service is inert and authorizes everything.
 * @module @deepseek-ai/dsh-host-remote-auth
 */

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { assertTrustedAuthority, isTrustedApiRequest } from '@deepseek-ai/dsh-web-trust'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { mintPairingCode, pairingCodeMatches, signToken, verifyToken } from './token.ts'
import { pairingPage } from './pair-page.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    remoteAuth: RemoteAuth
  }
}

/** Session cookie name the pairing exchange sets and later requests present. */
export const COOKIE_NAME = 'dsh_remote_auth'
/** Pathname serving the pairing page and accepting the code exchange. */
export const PAIR_PATH = '/pair'

/** The rejected-exchange redirect target, read by the pairing page as the failure marker. */
const RETRY_PATH = '/pair?retry=1'
/** Upper bound on a pairing exchange body: one code, no attachment surface. */
const MAX_PAIR_BODY_BYTES = 1024
/** Minimum deployment secret length; a shorter one makes the HMAC token forgeable offline. */
const MIN_SECRET_LENGTH = 16
/** Default pairing code lifetime, in minutes. */
const DEFAULT_PAIRING_TTL_MINUTES = 10
/** Default session cookie/token lifetime, in hours. */
const DEFAULT_SESSION_TTL_HOURS = 168
/** Default failed-exchange budget per client address inside one pairing window. */
const DEFAULT_MAX_PAIR_ATTEMPTS = 5

/** Deployment config: enablement, the signing secret, and pairing/lockout tunables. */
export interface Config {
  /** Mount the pairing gate; without this the service registers nothing and authorizes everything. */
  enabled?: boolean
  /**
   * HMAC signing secret, at least {@link MIN_SECRET_LENGTH} characters.
   * Required when enabled; the composition supplies it (e.g. from the
   * DSH_REMOTE_SECRET environment variable). Never logged.
   */
  secret?: string
  /** Non-loopback authorities the deployment serves, validated like the connection plugin's fence entries. */
  trustedHosts?: string[]
  /** Pairing code lifetime in minutes, counted from boot. */
  pairingTtlMinutes?: number
  /** Session cookie/token lifetime in hours, counted from each successful exchange. */
  sessionTtlHours?: number
  /** Failed exchanges allowed per client address inside one pairing window before lockout. */
  maxPairAttempts?: number
}

/** {@link Config} with every default resolved once, at construction. */
interface ResolvedConfig {
  enabled: boolean
  secret: string
  trustedHosts: string[]
  pairingTtlMinutes: number
  sessionTtlHours: number
  maxPairAttempts: number
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(false),
  secret: z.string().default(''),
  trustedHosts: z.array(String).default([]),
  pairingTtlMinutes: z.natural().default(DEFAULT_PAIRING_TTL_MINUTES),
  sessionTtlHours: z.natural().default(DEFAULT_SESSION_TTL_HOURS),
  maxPairAttempts: z.natural().default(DEFAULT_MAX_PAIR_ATTEMPTS),
})

/** Per-address failure bookkeeping inside one pairing window. */
interface AttemptWindow {
  /** Failures recorded since {@link windowStart}. */
  count: number
  /** Window start time. */
  windowStart: number
  /** Lockout deadline; zero means not locked. */
  lockedUntil: number
}

/** One minted pairing code and its issue time. */
interface PairingCode {
  /** The six-digit code. */
  code: string
  /** Mint time. */
  mintedAt: number
}

/**
 * The remote pairing gate service. Owns the pairing code, the failure
 * lockout windows, the `/pair` route, and the cookie-token verification the
 * `/api` transport consults. All token state is stateless HMAC plus
 * in-memory bookkeeping: a restart revokes nothing but requires re-pairing
 * only for a new code when the old one expired.
 */
export class RemoteAuth extends Service {
  static Config: z<Config> = Config

  private readonly config: ResolvedConfig
  private secret = ''
  private pairing: PairingCode | null = null
  private readonly attempts = new Map<string, AttemptWindow>()

  /**
   * The Loader resolves schema defaults; a hand-built test context may pass
   * a partial record, so the constructor applies the same defaults once.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'remoteAuth')
    this.config = {
      enabled: config.enabled ?? false,
      secret: config.secret ?? '',
      trustedHosts: config.trustedHosts ?? [],
      pairingTtlMinutes: config.pairingTtlMinutes ?? DEFAULT_PAIRING_TTL_MINUTES,
      sessionTtlHours: config.sessionTtlHours ?? DEFAULT_SESSION_TTL_HOURS,
      maxPairAttempts: config.maxPairAttempts ?? DEFAULT_MAX_PAIR_ATTEMPTS,
    }
  }

  /** Whether the gate is mounted; disabled means no pairing and no authorization check. */
  get enabled(): boolean {
    return this.config.enabled
  }

  /**
   * Decide whether one request carries a valid session cookie. Disabled
   * gate authorizes everything; an enabled one requires the cookie token to
   * verify against the secret and to be unexpired.
   * @param request - header-bearing request facts (Node or Fetch).
   * @returns true when the request may pass the transport's authorization check.
   */
  isAuthorized(request: { headers: IncomingHttpHeaders | Headers }): boolean {
    if (!this.config.enabled) return true
    const token = readCookie(request.headers, COOKIE_NAME)
    if (token === undefined) return false
    return verifyToken(this.secret, token, Date.now())
  }

  /**
   * Mount the gate: validate the secret and authorities, mint the pairing
   * code, register /pair, and print the pairing line. Synchronous work
   * wrapped in a resolved promise keeps the fiber's await contract; a
   * thrown misconfiguration surfaces as the fiber rejection.
   */
  [Service.init](): Promise<void> {
    if (!this.config.enabled) return Promise.resolve()
    const secret = this.config.secret
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `remote-auth: enabled requires a secret of at least ${String(MIN_SECRET_LENGTH)} characters (supply the config secret, e.g. from DSH_REMOTE_SECRET)`,
      )
    }
    this.secret = secret
    for (const entry of this.config.trustedHosts) assertTrustedAuthority(entry)
    this.pairing = { code: mintPairingCode(), mintedAt: Date.now() }
    const route: WebRoute = {
      kind: 'exact',
      path: PAIR_PATH,
      handler: (req, res) => {
        if (req.method === 'POST') return this.handlePairExchange(req, res)
        this.handlePairPage(req, res)
      },
    }
    this.ctx.effect(() => this.ctx.webServer.register(route), 'remote-auth: /pair route')
    this.printPairingLine()
    return Promise.resolve()
  }

  /** Answer the pairing page, with the failure notice after a rejected exchange. */
  private handlePairPage(req: IncomingMessage, res: ServerResponse): void {
    if (!isTrustedApiRequest(req, this.config.trustedHosts)) {
      this.forbidden(res)
      return
    }
    const failed = new URL(req.url ?? '/', 'http://x').searchParams.get('retry') === '1'
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(pairingPage(failed))
  }

  /** Exchange a submitted code for a session cookie, or redirect back with the failure marker. */
  private async handlePairExchange(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isTrustedApiRequest(req, this.config.trustedHosts)) {
      this.forbidden(res)
      return
    }
    const now = Date.now()
    const address = req.socket.remoteAddress ?? 'unknown'
    if (!this.allowAttempt(address, now)) {
      this.redirect(res, RETRY_PATH)
      return
    }
    const code = await this.readPairCode(req)
    const pairing = this.pairing
    if (
      code === undefined
      || pairing === null
      || now - pairing.mintedAt >= this.pairingTtlMs()
      || !pairingCodeMatches(pairing.code, code)
    ) {
      this.recordFailure(address, now)
      this.redirect(res, RETRY_PATH)
      return
    }
    this.recordSuccess(address)
    const ttlSeconds = this.config.sessionTtlHours * 3600
    const token = signToken(this.secret, now, ttlSeconds)
    // net.Socket carries no encrypted fact; the live socket behind a TLS
    // terminator is a TLSSocket whose `encrypted` marks the secure path.
    const secure = (req.socket as { encrypted?: boolean }).encrypted === true ? '; Secure' : ''
    res.writeHead(303, {
      location: '/',
      'set-cookie': `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${String(ttlSeconds)}${secure}`,
    })
    res.end()
  }

  /** Pairing window length in milliseconds, from the resolved config. */
  private pairingTtlMs(): number {
    return this.config.pairingTtlMinutes * 60_000
  }

  /** Whether one address may attempt an exchange now (window reset or no lockout). */
  private allowAttempt(address: string, nowMs: number): boolean {
    const window = this.attempts.get(address)
    if (window === undefined) return true
    if (window.lockedUntil > nowMs) return false
    if (nowMs - window.windowStart >= this.pairingTtlMs()) {
      this.attempts.delete(address)
    }
    return true
  }

  /** Count one failed exchange and lock the address once the window budget is spent. */
  private recordFailure(address: string, nowMs: number): void {
    const window = this.attempts.get(address)
    if (window === undefined || nowMs - window.windowStart >= this.pairingTtlMs()) {
      this.attempts.set(address, { count: 1, windowStart: nowMs, lockedUntil: 0 })
    } else {
      window.count += 1
      if (window.count >= this.config.maxPairAttempts) {
        window.lockedUntil = nowMs + this.pairingTtlMs()
      }
    }
    this.pruneAttempts(nowMs)
  }

  /** Clear an address's window after a successful exchange. */
  private recordSuccess(address: string): void {
    this.attempts.delete(address)
  }

  /** Bound the lockout table: drop windows older than two pairing lifetimes. */
  private pruneAttempts(nowMs: number): void {
    const horizon = nowMs - 2 * this.pairingTtlMs()
    for (const [address, window] of this.attempts) {
      if (window.windowStart < horizon) this.attempts.delete(address)
    }
  }

  /** Read and decode the submitted code from an urlencoded or JSON body, bounded. */
  private async readPairCode(req: IncomingMessage): Promise<string | undefined> {
    let total = 0
    const chunks: Buffer[] = []
    for await (const chunk of req as AsyncIterable<Buffer>) {
      total += chunk.length
      if (total > MAX_PAIR_BODY_BYTES) return undefined
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks).toString('utf8')
    if (body.startsWith('code=')) {
      const value = body.slice(5).split('&')[0]
      if (value === undefined) return undefined
      try {
        return decodeURIComponent(value)
      } catch {
        return undefined
      }
    }
    try {
      const parsed: unknown = JSON.parse(body)
      return typeof parsed === 'object' && parsed !== null && typeof (parsed as { code?: unknown }).code === 'string'
        ? (parsed as { code: string }).code
        : undefined
    } catch {
      return undefined
    }
  }

  /** Print the pairing readiness line: the reachable /pair URLs and the boot-minted code. */
  private printPairingLine(): void {
    const port = this.ctx.webServer.port
    const lan = this.config.trustedHosts.filter(entry =>
      /^\d{1,3}(\.\d{1,3}){3}$/.test(entry) && entry !== '127.0.0.1')
    const urls = [
      `http://127.0.0.1:${String(port)}${PAIR_PATH}`,
      ...lan.map(entry => `http://${entry}:${String(port)}${PAIR_PATH}`),
    ]
    console.log(
      `remote-auth: pair your phone at ${urls.join(' or ')} with code ${this.pairing?.code ?? ''} (valid ${String(this.config.pairingTtlMinutes)} minutes)`,
    )
  }

  /** Answer an untrusted request without body detail. */
  private forbidden(res: ServerResponse): void {
    res.writeHead(403)
    res.end('forbidden')
  }

  /** Answer an exchange outcome with a same-origin redirect. */
  private redirect(res: ServerResponse, location: string): void {
    res.writeHead(303, { location })
    res.end()
  }
}

/** Extract one cookie value from Node or Fetch headers. */
function readCookie(headers: IncomingHttpHeaders | Headers, name: string): string | undefined {
  const raw = headers instanceof Headers
    ? headers.get('cookie') ?? undefined
    : typeof headers.cookie === 'string' ? headers.cookie : undefined
  if (raw === undefined) return undefined
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return undefined
}

export default RemoteAuth
