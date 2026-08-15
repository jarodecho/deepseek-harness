/**
 * ConnectionController terminal-state behavior: a pairing-gate 401 or
 * trust-fence 403 stops the loop in 'unauthorized' with no retry, while any
 * other failure (including a non-refusal HTTP status) keeps the backoff
 * cycle. Streams stand in as abort-only generators, mirroring the real
 * carriers' end-on-abort contract.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IApiClient } from '../src/client/api.ts'
import { HttpStatusError } from '../src/client/api.ts'
import type { MuxFrame, RpcRequest } from '../src/client/api.ts'
import { ConnectionController, type ConnectionState } from '../src/client/connection.ts'

function stream(signal: AbortSignal): AsyncGenerator<RpcRequest<MuxFrame>> {
  return (async function* () {
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
    })
  })()
}

function fakeApi(describe: () => Promise<unknown>): IApiClient {
  return {
    host: { describe },
    events: {
      mux: (_payload: unknown, signal: AbortSignal) => stream(signal),
      host: (_payload: unknown, signal: AbortSignal) => stream(signal),
    },
  } as unknown as IApiClient
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ConnectionController', () => {
  it('stops in the unauthorized terminal state on a pairing-gate refusal', async () => {
    const states: ConnectionState[] = []
    const api = fakeApi(async () => { throw new HttpStatusError(401, '/api/host.describe') })
    const controller = new ConnectionController(api, { onStateChange: state => states.push(state) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    controller.start()
    await vi.waitFor(() => { expect(states).toEqual(['unauthorized']) })
    // Terminal: a long span of fake time produces no retry attempts.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(states).toEqual(['unauthorized'])
    expect(warn).not.toHaveBeenCalled()
    controller.stop()
  })

  it('treats a trust-fence 403 as a terminal refusal too', async () => {
    const states: ConnectionState[] = []
    const api = fakeApi(async () => { throw new HttpStatusError(403, '/api/host.describe') })
    const controller = new ConnectionController(api, { onStateChange: state => states.push(state) })
    controller.start()
    await vi.waitFor(() => { expect(states).toEqual(['unauthorized']) })
    controller.stop()
  })

  it('keeps the backoff cycle for ordinary failures, including a 500 status', async () => {
    const transient = fakeApi(async () => { throw new Error('network down') })
    const transientStates: ConnectionState[] = []
    const transientController = new ConnectionController(transient, {
      onStateChange: state => transientStates.push(state),
    })
    transientController.start()
    await vi.waitFor(() => { expect(transientStates).toContain('reconnecting') })
    expect(transientStates).not.toContain('unauthorized')
    transientController.stop()

    const statusError = fakeApi(async () => { throw new HttpStatusError(500, '/api/host.describe') })
    const statusStates: ConnectionState[] = []
    const statusController = new ConnectionController(statusError, {
      onStateChange: state => statusStates.push(state),
    })
    statusController.start()
    await vi.waitFor(() => { expect(statusStates).toContain('reconnecting') })
    expect(statusStates).not.toContain('unauthorized')
    statusController.stop()
  })
})
