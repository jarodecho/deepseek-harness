// Keyless remote-pairing smoke: boot the real CLI with the pairing gate and
// drive the phone flow over raw HTTP — unpaired trusted authority gets 401,
// the printed code buys a session cookie on /pair, the cookie then passes the
// gate, loopback stays exempt, and an untrusted authority stays 403. No
// browser and no model calls, so this runs without a key.
import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT, requireDist } from './support.ts'

const TRUSTED_AUTHORITY = 'remote-pairing.test'
const COOKIE_NAME = 'dsh_remote_auth'

/** Boot output accumulator plus both readiness lines (pairing prints before the URL line). */
async function boot(): Promise<{ child: ChildProcess; url: string; code: string; cleanup: () => Promise<void> }> {
  const sessionsDir = mkdtempSync(join(tmpdir(), 'dsh-web-pairing-'))
  const tsxLoader = pathToFileURL(createRequire(join(REPO_ROOT, 'package.json')).resolve('tsx')).href
  const child = spawn(
    process.execPath,
    ['--import', tsxLoader, join(REPO_ROOT, 'apps/cli/src/bin.ts'), 'web', '--host', '0.0.0.0', '--port', '0', '--remote-auth', '--trusted-host', TRUSTED_AUTHORITY],
    {
      cwd: sessionsDir,
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: 'keyless-web-no-call',
        DSH_HOME: join(sessionsDir, '.dsh'),
        DSH_AGENTS_HOME: join(sessionsDir, '.agents'),
        DSH_REMOTE_SECRET: 'pairing-e2e-secret-0123456789abcdef',
        TSX_TSCONFIG_PATH: join(REPO_ROOT, 'tsconfig.json'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const ready = new Promise<{ url: string; code: string }>((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => { reject(new Error(`dsh web not ready in 90s; output:\n${out}`)) }, 90_000)
    const onData = (chunk: Buffer): void => {
      out += chunk.toString()
      const urlMatch = /dsh web: (http:\/\/[^\s]+)/.exec(out)
      const codeMatch = /remote-auth: .*code (\d{6})/.exec(out)
      if (urlMatch?.[1] !== undefined && codeMatch?.[1] !== undefined) {
        clearTimeout(timer)
        resolve({ url: urlMatch[1], code: codeMatch[1] })
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`dsh web exited early (code ${String(code)}); output:\n${out}`))
    })
  })
  try {
    const { url, code } = await ready
    return {
      child,
      url,
      code,
      cleanup: async () => {
        const closed = child.exitCode === null
          ? new Promise<void>((resolveClose) => { child.once('close', () => { resolveClose() }) })
          : Promise.resolve()
        if (child.exitCode === null) child.kill('SIGTERM')
        await closed
        rmSync(sessionsDir, { recursive: true, force: true })
      },
    }
  } catch (error) {
    child.kill('SIGTERM')
    rmSync(sessionsDir, { recursive: true, force: true })
    throw error
  }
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

describe('dsh web remote pairing smoke', () => {
  afterEach(async () => {
    // Cleanup is per-test via the closure below; nothing shared to reset.
  })

  it('pairs a phone through the real CLI and enforces the authorization chain', { timeout: 180_000 }, async () => {
    requireDist()
    const { url, code, cleanup } = await boot()
    try {
      const port = Number(new URL(url).port)

      // The pairing page serves to the trusted authority and refuses strangers.
      const page = await request(port, '/pair', `${TRUSTED_AUTHORITY}:${String(port)}`)
      expect(page.status).toBe(200)
      expect(await page.text()).toContain('设备配对')
      expect((await request(port, '/pair', 'evil.test')).status).toBe(403)

      // An unpaired remote authority is refused on /api; loopback stays exempt.
      const refused = await request(port, '/api/session.list', `${TRUSTED_AUTHORITY}:${String(port)}`)
      expect(refused.status).toBe(401)
      expect(await refused.text()).toBe('unauthorized')
      const loopback = await request(port, '/api/session.list', `127.0.0.1:${String(port)}`)
      expect(loopback.status).not.toBe(401)
      expect(loopback.status).not.toBe(403)
      expect((await request(port, '/api/session.list', 'evil.test')).status).toBe(403)

      // A wrong code redirects back without a cookie.
      const wrong = code === '000000' ? '111111' : '000000'
      const rejected = await request(port, '/pair', `${TRUSTED_AUTHORITY}:${String(port)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `code=${wrong}`,
      })
      expect(rejected.status).toBe(303)
      expect(rejected.headers.location).toBe('/pair?retry=1')
      expect(rejected.headers['set-cookie']).toBeUndefined()

      // The printed code buys a session cookie.
      const paired = await request(port, '/pair', `${TRUSTED_AUTHORITY}:${String(port)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `code=${code}`,
      })
      expect(paired.status).toBe(303)
      expect(paired.headers.location).toBe('/')
      const rawSetCookie = paired.headers['set-cookie']
      const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie[0] ?? '' : typeof rawSetCookie === 'string' ? rawSetCookie : ''
      expect(setCookie).toContain(`${COOKIE_NAME}=`)

      // The cookie passes the gate for the remote authority.
      const authorized = await request(port, '/api/session.list', `${TRUSTED_AUTHORITY}:${String(port)}`, {
        headers: { cookie: `${COOKIE_NAME}=${/dsh_remote_auth=([^;]+)/.exec(setCookie)?.[1] ?? ''}` },
      })
      expect(authorized.status).not.toBe(401)
      expect(authorized.status).not.toBe(403)
    } finally {
      await cleanup()
    }
  })
})
