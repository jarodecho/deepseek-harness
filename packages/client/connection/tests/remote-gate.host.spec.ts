/** The optional remote pairing gate the connection node half consults after its trust fence. */
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ApiProxy } from '@deepseek-ai/dsh-host-apiproxy/api'
import type { WebRoute, WebServer, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { API_PATH, apply, inject, MUX_EVENTS_PATH } from '../src/index.ts'

function fakeHttpServer(
  routes: WebRoute[],
  upgrades: WebUpgradeRoute[],
): Pick<WebServer, 'register' | 'registerUpgrade' | 'tapIndex' | 'port'> {
  return {
    register(route) {
      if (routes.some(candidate => candidate.kind === route.kind && candidate.path === route.path)) {
        throw new Error(`duplicate route ${route.path}`)
      }
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
    registerUpgrade(route) {
      upgrades.push(route)
      return () => { upgrades.splice(upgrades.indexOf(route), 1) }
    },
    tapIndex: () => () => {},
    port: 0,
  }
}

function fakeRequest(headers: Record<string, string>): IncomingMessage {
  const request = Readable.from([]) as unknown as IncomingMessage
  Object.assign(request, { url: `${API_PATH}/session.list`, method: 'GET', headers })
  return request
}

function fakeResponse(): { response: ServerResponse; state: { status?: number; body?: string } } {
  const state: { status?: number; body?: string } = {}
  const chunks: Buffer[] = []
  const response = Object.assign(new EventEmitter(), {
    writableEnded: false,
    writeHead(value: number) { state.status = value; return this },
    write(value: string | Uint8Array) { chunks.push(Buffer.from(value)); return true },
    end(this: { writableEnded: boolean }, value?: unknown) {
      if (typeof value === 'string' || value instanceof Uint8Array) chunks.push(Buffer.from(value))
      if (chunks.length > 0) state.body = Buffer.concat(chunks).toString()
      this.writableEnded = true
      return this
    },
  }) as unknown as ServerResponse
  return { response, state }
}

/** Read one cookie value from either header representation, mirroring the gate's request shape. */
function cookieOf(headers: Record<string, string> | Headers): string | undefined {
  if (headers instanceof Headers) return headers.get('cookie') ?? undefined
  return headers.cookie
}

/** Mount the connection plugin with a stub pairing gate and return the route plus teardown. */
async function mounted(
  gate: { enabled: boolean; isAuthorized: (request: { headers: Record<string, string> | Headers }) => boolean },
): Promise<{
  routes: WebRoute[]
  upgrades: WebUpgradeRoute[]
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const routes: WebRoute[] = []
  const upgrades: WebUpgradeRoute[] = []
  ctx.provide('webServer', fakeHttpServer(routes, upgrades) as WebServer)
  ctx.provide('apiProxy', {} as ApiProxy)
  ctx.provide('remoteAuth', gate)
  const fiber = ctx.plugin({ inject: [...inject], apply }, { trustedHosts: ['192.168.1.5'] })
  await fiber.await()
  return { routes, upgrades, dispose: () => fiber.dispose() }
}

describe('connection remote pairing gate', () => {
  it('refuses an unpaired trusted authority with 401 and passes a paired one', async () => {
    const { routes, dispose } = await mounted({
      enabled: true,
      isAuthorized: request => cookieOf(request.headers) === 'dsh_remote_auth=good',
    })
    const handler = routes[0]!.handler

    const unpaired = fakeResponse()
    await handler(fakeRequest({ host: '192.168.1.5:3080' }), unpaired.response)
    expect(unpaired.state.status).toBe(401)
    expect(unpaired.state.body).toBe('unauthorized')

    const paired = fakeResponse()
    await handler(fakeRequest({ host: '192.168.1.5:3080', cookie: 'dsh_remote_auth=good' }), paired.response)
    expect(paired.state.status).toBe(404) // gate passed; no apiProxy serves this method

    await dispose()
  })

  it('exempts loopback from the pairing check', async () => {
    const { routes, dispose } = await mounted({
      enabled: true,
      isAuthorized: () => false,
    })
    const loopback = fakeResponse()
    await routes[0]!.handler(fakeRequest({ host: '127.0.0.1:3080' }), loopback.response)
    expect(loopback.state.status).toBe(404)
    await dispose()
  })

  it('passes everything while the gate is absent or disabled', async () => {
    const enabledOff = await mounted({ enabled: false, isAuthorized: () => false })
    const off = fakeResponse()
    await enabledOff.routes[0]!.handler(fakeRequest({ host: '192.168.1.5:3080' }), off.response)
    expect(off.state.status).toBe(404)
    await enabledOff.dispose()

    const ctx = new Context()
    const routes: WebRoute[] = []
    ctx.provide('webServer', fakeHttpServer(routes, []) as WebServer)
    ctx.provide('apiProxy', {} as ApiProxy)
    const fiber = ctx.plugin({ inject: [...inject], apply }, { trustedHosts: ['192.168.1.5'] })
    await fiber.await()
    const absent = fakeResponse()
    await routes[0]!.handler(fakeRequest({ host: '192.168.1.5:3080' }), absent.response)
    expect(absent.state.status).toBe(404)
    await fiber.dispose()
  })

  it('rejects an unpaired WebSocket upgrade with 401 before negotiation', async () => {
    const { upgrades, dispose } = await mounted({
      enabled: true,
      isAuthorized: () => false,
    })
    const mux = upgrades.find(route => route.path === MUX_EVENTS_PATH)
    expect(mux).toBeDefined()
    const socket = Object.assign(new EventEmitter(), {
      end: (chunk?: string) => { socket.ended = chunk ?? '' },
      ended: '',
    })
    const request = Readable.from([]) as unknown as IncomingMessage
    Object.assign(request, { url: MUX_EVENTS_PATH, headers: { host: '192.168.1.5:3080' } })
    await mux!.handler(request, socket as never, Buffer.alloc(0))
    expect(socket.ended).toContain('HTTP/1.1 401 Unauthorized')
    expect(socket.ended).toContain('unauthorized')
    await dispose()
  })
})
