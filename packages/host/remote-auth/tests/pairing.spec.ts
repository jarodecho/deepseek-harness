/** The pairing gate service: boot validation, /pair exchange flow, lockout, and cookie authorization. */
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import RemoteAuth, { COOKIE_NAME, PAIR_PATH, type Config } from '../src/index.ts'

const SECRET = 'test-secret-0123456789abcdef'
const PORT = 4321

function fakeWebServer(routes: WebRoute[]): Pick<WebServer, 'register' | 'port'> {
  return {
    register(route) {
      if (routes.some(candidate => candidate.kind === route.kind && candidate.path === route.path)) {
        throw new Error(`duplicate route ${route.path}`)
      }
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
    port: PORT,
  }
}

function fakeRequest(url: string, headers: Record<string, string>, method = 'GET'): IncomingMessage {
  const request = Readable.from([]) as unknown as IncomingMessage
  Object.assign(request, { url, method, headers, socket: { remoteAddress: '192.168.1.9', encrypted: false } })
  return request
}

function fakePost(url: string, headers: Record<string, string>, body: string): IncomingMessage {
  const request = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage
  Object.assign(request, { url, method: 'POST', headers, socket: { remoteAddress: '192.168.1.9', encrypted: false } })
  return request
}

function fakeResponse(): { response: ServerResponse; state: { status?: number; headers?: Record<string, string>; body?: string } } {
  const state: { status?: number; headers?: Record<string, string>; body?: string } = {}
  const chunks: Buffer[] = []
  const response = Object.assign(new EventEmitter(), {
    writeHead(status: number, headers?: Record<string, string>) {
      state.status = status
      if (headers !== undefined) state.headers = headers
      return this
    },
    write(value: string | Uint8Array) { chunks.push(Buffer.from(value)); return true },
    end(value?: unknown) {
      if (typeof value === 'string' || value instanceof Uint8Array) chunks.push(Buffer.from(value))
      if (chunks.length > 0) state.body = Buffer.concat(chunks).toString()
      return this
    },
  }) as unknown as ServerResponse
  return { response, state }
}

/** The one /pair route an enabled boot registers, or throws (a missing route is a test-harness bug). */
function onlyRoute(routes: WebRoute[]): WebRoute {
  expect(routes).toHaveLength(1)
  const route = routes[0]
  if (route === undefined) throw new Error('pairing route missing')
  return route
}

/** Mount an enabled gate and return its route, the boot-minted code, and the teardown. */
async function mounted(overrides: Partial<Config> = {}): Promise<{
  route: WebRoute
  routes: WebRoute[]
  code: string
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const routes: WebRoute[] = []
  ctx.provide('webServer', fakeWebServer(routes) as WebServer)
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  const fiber = ctx.plugin(RemoteAuth, {
    enabled: true,
    secret: SECRET,
    trustedHosts: ['192.168.1.5'],
    ...overrides,
  } satisfies Config)
  await fiber.await()
  const line = logSpy.mock.calls.map(call => call.join(' ')).find(text => text.startsWith('remote-auth:'))
  expect(line).toBeDefined()
  const route = onlyRoute(routes)
  expect(route).toMatchObject({ kind: 'exact', path: PAIR_PATH })
  const code = /code (\d{6})/.exec(line ?? '')?.[1]
  expect(code).toBeDefined()
  return { route, routes, code: code ?? '', dispose: () => fiber.dispose() }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-08-15T00:00:00Z'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('boot validation', () => {
  it('fails loud when enabled without a secret', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    ctx.provide('webServer', fakeWebServer(routes) as WebServer)
    const fiber = ctx.plugin(RemoteAuth, { enabled: true, trustedHosts: [] })
    await expect(fiber.await()).rejects.toThrow(/requires a secret of at least 16 characters/)
    expect(routes).toHaveLength(0)
  })

  it('fails loud when the secret is too short', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    ctx.provide('webServer', fakeWebServer(routes) as WebServer)
    const fiber = ctx.plugin(RemoteAuth, { enabled: true, secret: 'short', trustedHosts: [] })
    await expect(fiber.await()).rejects.toThrow(/at least 16 characters/)
  })

  it('fails loud on a trustedHosts entry that is not a bare authority', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    ctx.provide('webServer', fakeWebServer(routes) as WebServer)
    const fiber = ctx.plugin(RemoteAuth, { enabled: true, secret: SECRET, trustedHosts: ['host/path'] })
    await expect(fiber.await()).rejects.toThrow(/not a bare host\[:port\] authority/)
  })
})

describe('disabled gate', () => {
  it('registers nothing and authorizes everything', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    ctx.provide('webServer', fakeWebServer(routes) as WebServer)
    const fiber = ctx.plugin(RemoteAuth, { enabled: false, trustedHosts: [] })
    await fiber.await()
    const service = ctx.remoteAuth
    expect(service.enabled).toBe(false)
    expect(routes).toHaveLength(0)
    expect(service.isAuthorized({ headers: { cookie: `${COOKIE_NAME}=bogus` } })).toBe(true)
    expect(service.isAuthorized({ headers: {} })).toBe(true)
    await fiber.dispose()
  })
})

describe('pairing page', () => {
  it('prints the loopback and LAN pairing URLs with the code', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { dispose } = await mounted()
    const line = logSpy.mock.calls.map(call => call.join(' ')).find(text => text.startsWith('remote-auth:'))
    expect(line).toContain(`http://127.0.0.1:${PORT}${PAIR_PATH}`)
    expect(line).toContain(`http://192.168.1.5:${PORT}${PAIR_PATH}`)
    expect(line).toContain('valid 10 minutes')
    await dispose()
  })

  it('serves the page to a trusted host and refuses an untrusted one', async () => {
    const { route, dispose } = await mounted()
    const trusted = fakeResponse()
    void route.handler(fakeRequest(PAIR_PATH, { host: '192.168.1.5:4321' }), trusted.response)
    expect(trusted.state.status).toBe(200)
    expect(trusted.state.body).toContain('设备配对')
    expect(trusted.state.body).not.toContain('配对码错误')
    const untrusted = fakeResponse()
    void route.handler(fakeRequest(PAIR_PATH, { host: 'evil.example:4321' }), untrusted.response)
    expect(untrusted.state.status).toBe(403)
    expect(untrusted.state.body).toBe('forbidden')
    await dispose()
  })

  it('shows the failure notice after a rejected exchange redirect', async () => {
    const { route, dispose } = await mounted()
    const retry = fakeResponse()
    void route.handler(fakeRequest(`${PAIR_PATH}?retry=1`, { host: '192.168.1.5:4321' }), retry.response)
    expect(retry.state.status).toBe(200)
    expect(retry.state.body).toContain('配对码错误、已过期或尝试次数过多')
    await dispose()
  })
})

describe('pairing exchange', () => {
  it('rejects the untrusted host before reading the body', async () => {
    const { route, dispose } = await mounted()
    const result = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: 'evil.example:4321' }, 'code=000000'), result.response)
    expect(result.state.status).toBe(403)
    await dispose()
  })

  it('redirects without a cookie on a wrong code', async () => {
    const { route, code, dispose } = await mounted()
    const wrong = code === '000000' ? '111111' : '000000'
    const result = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${wrong}`), result.response)
    expect(result.state.status).toBe(303)
    expect(result.state.headers?.location).toBe('/pair?retry=1')
    expect(result.state.headers?.['set-cookie']).toBeUndefined()
    await dispose()
  })

  it('issues a session cookie for the correct code and authorizes the request thereafter', async () => {
    const { route, code, dispose } = await mounted()
    const result = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), result.response)
    expect(result.state.status).toBe(303)
    expect(result.state.headers?.location).toBe('/')
    const setCookie = result.state.headers?.['set-cookie']
    expect(setCookie).toContain(`${COOKIE_NAME}=`)
    expect(setCookie).toContain('Path=/; HttpOnly; SameSite=Strict')
    expect(setCookie).toContain('Max-Age=604800')
    const cookie = /dsh_remote_auth=([^;]+)/.exec(setCookie ?? '')?.[1]
    expect(cookie).toBeDefined()
    const ctx2 = new Context()
    ctx2.provide('webServer', fakeWebServer([]) as WebServer)
    const fiber2 = ctx2.plugin(RemoteAuth, { enabled: true, secret: SECRET, trustedHosts: ['192.168.1.5'] })
    await fiber2.await()
    expect(ctx2.remoteAuth.isAuthorized({ headers: { cookie: `dsh_remote_auth=${cookie}` } })).toBe(true)
    await fiber2.dispose()
    await dispose()
  })

  it('accepts a JSON body and marks the cookie Secure on an encrypted socket', async () => {
    const { route, code, dispose } = await mounted()
    const request = fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, JSON.stringify({ code }))
    Object.assign(request, { socket: { remoteAddress: '192.168.1.9', encrypted: true } })
    const result = fakeResponse()
    await route.handler(request, result.response)
    expect(result.state.status).toBe(303)
    expect(result.state.headers?.['set-cookie']).toContain('; Secure')
    await dispose()
  })

  it('rejects an expired pairing code', async () => {
    const { route, code, dispose } = await mounted()
    vi.setSystemTime(new Date('2026-08-15T00:11:00Z'))
    const result = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), result.response)
    expect(result.state.status).toBe(303)
    expect(result.state.headers?.['set-cookie']).toBeUndefined()
    await dispose()
  })

  it('rejects malformed and oversized bodies', async () => {
    const { route, code, dispose } = await mounted()
    for (const body of ['not-a-form', JSON.stringify({ code: 42 }), 'x'.repeat(2048), 'code=']) {
      const result = fakeResponse()
      await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, body), result.response)
      expect(result.state.status).toBe(303)
      expect(result.state.headers?.['set-cookie']).toBeUndefined()
    }
    const result = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), result.response)
    expect(result.state.status).toBe(303)
    await dispose()
  })

  it('locks an address after the attempt budget and keeps other addresses usable', async () => {
    const { route, code, dispose } = await mounted()
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i += 1) {
      const result = fakeResponse()
      await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${wrong}`), result.response)
      expect(result.state.headers?.['set-cookie']).toBeUndefined()
    }
    const locked = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), locked.response)
    expect(locked.state.status).toBe(303)
    expect(locked.state.headers?.['set-cookie']).toBeUndefined()
    const other = fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`)
    Object.assign(other, { socket: { remoteAddress: '192.168.1.10', encrypted: false } })
    const unaffected = fakeResponse()
    await route.handler(other, unaffected.response)
    expect(unaffected.state.headers?.['set-cookie']).toContain(COOKIE_NAME)
    await dispose()
  })

  it('clears the failure window on success', async () => {
    const { route, code, dispose } = await mounted()
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 4; i += 1) {
      const result = fakeResponse()
      await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${wrong}`), result.response)
    }
    const success = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), success.response)
    expect(success.state.headers?.['set-cookie']).toContain(COOKIE_NAME)
    const after = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${wrong}`), after.response)
    expect(after.state.headers?.['set-cookie']).toBeUndefined()
    const stillUsable = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), stillUsable.response)
    expect(stillUsable.state.headers?.['set-cookie']).toContain(COOKIE_NAME)
    await dispose()
  })
})

describe('authorization check', () => {
  it('rejects foreign-secret and expired cookies and tolerates cookie parsing noise', async () => {
    const { route, code, dispose } = await mounted()
    const exchange = fakeResponse()
    await route.handler(fakePost(PAIR_PATH, { host: '192.168.1.5:4321' }, `code=${code}`), exchange.response)
    const cookie = /dsh_remote_auth=([^;]+)/.exec(exchange.state.headers?.['set-cookie'] ?? '')?.[1]
    expect(cookie).toBeDefined()
    const ctx2 = new Context()
    ctx2.provide('webServer', fakeWebServer([]) as WebServer)
    const fiber2 = ctx2.plugin(RemoteAuth, { enabled: true, secret: SECRET, trustedHosts: [] })
    await fiber2.await()
    const service = ctx2.remoteAuth
    expect(service.isAuthorized({ headers: { cookie: `other=1; dsh_remote_auth=${cookie}` } })).toBe(true)
    expect(service.isAuthorized({ headers: { cookie: `dsh_remote_auth=${cookie!.slice(0, -1)}x` } })).toBe(false)
    vi.setSystemTime(new Date('2026-08-22T01:00:00Z'))
    expect(service.isAuthorized({ headers: { cookie: `dsh_remote_auth=${cookie}` } })).toBe(false)
    await fiber2.dispose()
    await dispose()
  })

  it('disposes the route with the fiber', async () => {
    const { routes, dispose } = await mounted()
    expect(routes).toHaveLength(1)
    await dispose()
    expect(routes).toHaveLength(0)
  })
})
