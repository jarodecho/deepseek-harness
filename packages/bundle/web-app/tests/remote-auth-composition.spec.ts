/**
 * REAL-composition coverage for the remote pairing feature: a test-only
 * cordis.yml boots the real webserver, the remote-auth gate, and the
 * connection transport through the vendored Loader, then drives the /pair
 * flow and the /api authorization chain against the real HTTP server.
 * webRuntime stands in as a fixture provider (in the shipped bundle the
 * web-app row provides it from the resolved bind).
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import RemoteAuth, { COOKIE_NAME } from '@deepseek-ai/dsh-host-remote-auth'
import * as Connection from '@deepseek-ai/dsh-client-connection'

const SECRET = 'composition-secret-0123456789abcdef'
const LAN = '192.168.1.5'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  root = undefined
  vi.restoreAllMocks()
})

/** Boot the four-row composition through the real Loader with a module map. */
async function loadComposition(): Promise<{ ctx: Context; port: number; code: string }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-remote-auth-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@fixture/web-runtime'",
    "- name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '0.0.0.0'",
    '    port: 0',
    "- name: '@deepseek-ai/dsh-host-remote-auth'",
    '  inject: [webRuntime, webServer]',
    '  config:',
    '    enabled: true',
    `    secret: '${SECRET}'`,
    '    trustedHosts: !!js ctx.webRuntime.trustedHosts',
    "- name: '@deepseek-ai/dsh-client-connection'",
    '  inject: [webRuntime, webServer]',
    '  config:',
    '    trustedHosts: !!js ctx.webRuntime.trustedHosts',
    '',
  ].join('\n'))

  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@fixture/web-runtime', {
      name: '@fixture/web-runtime',
      apply: (ctx: Context): void => {
        ctx.provide('webRuntime', { lanAddresses: [LAN], trustedHosts: [LAN] })
      },
    }],
    ['@deepseek-ai/dsh-host-webserver', HttpServer],
    ['@deepseek-ai/dsh-host-remote-auth', RemoteAuth],
    ['@deepseek-ai/dsh-client-connection', Connection],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  await context.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await context.loader.await()
  const port = context.webServer.port
  const line = logSpy.mock.calls.map(call => call.join(' ')).find(text => text.startsWith('remote-auth:'))
  expect(line).toContain(`http://${LAN}:${String(port)}/pair`)
  const code = /code (\d{6})/.exec(line ?? '')?.[1]
  expect(code).toBeDefined()
  return { ctx: context, port, code: code ?? '' }
}

/** Raw node:http request with a chosen Host header (fetch forbids overriding Host). */
function request(
  port: number,
  path: string,
  host: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number | undefined; headers: IncomingHttpHeaders; text: () => Promise<string> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: init.method ?? 'GET',
      headers: { host, ...init.headers },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(chunk as Buffer))
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: async () => Buffer.concat(chunks).toString(),
        })
      })
    })
    req.on('error', reject)
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })
}

describe('remote pairing real composition', () => {
  it('boots the gate, pairs a phone, and enforces the /api authorization chain', { timeout: 60_000 }, async () => {
    const { ctx, port, code } = await loadComposition()
    expect(ctx.remoteAuth.enabled).toBe(true)

    // Trust fence still answers first: an untrusted Host never reaches /pair or /api.
    expect((await request(port, '/pair', 'evil.example')).status).toBe(403)
    expect((await request(port, '/api/session.list', 'evil.example')).status).toBe(403)

    // The pairing page is served to the trusted LAN authority.
    const page = await request(port, '/pair', `${LAN}:${String(port)}`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('设备配对')

    // An unpaired phone is refused 401 on /api; loopback stays exempt.
    const refused = await request(port, '/api/session.list', `${LAN}:${String(port)}`)
    expect(refused.status).toBe(401)
    expect((await request(port, '/api/session.list', `127.0.0.1:${String(port)}`)).status).toBe(404)

    // A wrong code redirects without a cookie.
    const wrong = code === '000000' ? '111111' : '000000'
    const rejected = await request(port, '/pair', `${LAN}:${String(port)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `code=${wrong}`,
    })
    expect(rejected.status).toBe(303)
    expect(rejected.headers['set-cookie']).toBeUndefined()

    // The printed code buys a session cookie, which then passes the /api gate.
    const paired = await request(port, '/pair', `${LAN}:${String(port)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `code=${code}`,
    })
    expect(paired.status).toBe(303)
    expect(paired.headers.location).toBe('/')
    const rawSetCookie = paired.headers['set-cookie']
    const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie[0] ?? '' : typeof rawSetCookie === 'string' ? rawSetCookie : ''
    const token = /dsh_remote_auth=([^;]+)/.exec(setCookie)?.[1] ?? ''
    const cookie = `${COOKIE_NAME}=${token}`
    const { verifyToken } = await import('@deepseek-ai/dsh-host-remote-auth/src/token.ts')
    expect(token).not.toBe('')
    expect(verifyToken(SECRET, token, Date.now())).toBe(true)
    const authorized = await request(port, '/api/session.list', `${LAN}:${String(port)}`, {
      headers: { cookie },
    })
    // 404, not 401: the pairing gate passed and the router answered (no apiProxy in this composition).
    expect(authorized.status).toBe(404)

    // The retry marker renders the failure notice.
    const retry = await request(port, '/pair?retry=1', `${LAN}:${String(port)}`)
    expect(await retry.text()).toContain('配对码错误、已过期或尝试次数过多')
  })

  it('fails the boot loudly when the gate is enabled without a secret', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-remote-auth-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@deepseek-ai/dsh-host-webserver'",
      '  config:',
      "    host: '127.0.0.1'",
      '    port: 0',
      "- name: '@deepseek-ai/dsh-host-remote-auth'",
      '  config:',
      '    enabled: true',
      '',
    ].join('\n'))
    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (specifier === '@deepseek-ai/dsh-host-webserver') return HttpServer
        if (specifier === '@deepseek-ai/dsh-host-remote-auth') return RemoteAuth
        throw new Error(`unexpected Loader import: ${specifier}`)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    // The misconfigured gate fails during entry application, which surfaces
    // through create(); await() rejects the same way when it runs second.
    await expect((async () => {
      await context.loader.create({
        name: 'cordis:include',
        config: { path: pathToFileURL(configPath).href },
      })
      await context.loader.await()
    })()).rejects.toThrow(/requires a secret of at least 16 characters/)
  })
})
