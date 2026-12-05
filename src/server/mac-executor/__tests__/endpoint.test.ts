import { createServer, type Server } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { createNodeSecretStore } from '../../../main/runtime/node/secrets'
import { attachExecutorEndpoint, type ExecutorEndpoint } from '../endpoint'
import { connectInMemory } from './transport'
import { exportEd25519PublicKey, generateEd25519KeyPair } from '../../../shared/executor-protocol'
import { sessionReadySchema } from '../../../shared/executor-protocol/wire'
import { deriveExecutorId } from '../../../main/lib/mac-executor/identity'

describe('executor endpoint routing and authentication', () => {
  let server: Server, endpoint: ExecutorEndpoint, root: string
  const sockets: WebSocket[] = []
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate()
    await endpoint?.close()
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
    if (root) await rm(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })
  async function start() {
    root = await mkdtemp(join(tmpdir(), 'executor-endpoint-'))
    let revoked: (id: string) => void = () => {}
    const device = { id: 'api-device', label: 'Mac', platform: 'darwin', createdAt: 0, lastSeenAt: null, revokedAt: null, role: { preset: "owner" as const } }
    const registry = { authenticate: (token: string) => token === 'valid-token' ? device : null, get: () => device, onRevoked: (cb: typeof revoked) => { revoked = cb; return () => {} } }
    server = createServer()
    const forwarded: string[] = []
    const previous = (req: { url?: string }, socket: { destroy(): void }) => { forwarded.push(req.url!); socket.destroy() }
    server.on('upgrade', previous)
    endpoint = await attachExecutorEndpoint(server, { registry, profileId: 'profile', ownerId: 'owner', dataDir: root, secrets: createNodeSecretStore({ dataDir: root }) })
    return { url: 'ws://127.0.0.1:32100', forwarded, revoke: () => revoked(device.id), previous }
  }
  it('owns only executor upgrades and refuses a query string credential', async () => {
    const { url, forwarded } = await start()
    const socket = connectInMemory(server, `${url}/executor-ws`); sockets.push(socket)
    await once(socket, 'open')
    const closed = once(socket, 'close')
    socket.send(JSON.stringify({ version: 1, kind: 'executor.auth', token: 'invalid-token', deviceId: 'mac', pairingId: 'pair' }))
    expect((await closed)[0]).toBe(4401)
    expect(forwarded).toEqual([])
    const query = connectInMemory(server, `${url}/executor-ws?token=secret`); sockets.push(query)
    const failed = new Promise<string>(resolve => query.once('unexpected-response', (_req, res) => { res.resume(); query.terminate(); resolve(String(res.statusCode)) }))
    query.on('error', () => {})
    expect(await failed).toBe('400')
  })
  it('restores the existing upgrade router on detach', async () => {
    const { previous } = await start()
    await endpoint.close()
    expect(server.listeners('upgrade')).toContain(previous)
  })

  async function handshake() {
    const { url, revoke } = await start()
    const keys = generateEd25519KeyPair(), signingPublicKey = exportEd25519PublicKey(keys.publicKey)
    const deviceId = deriveExecutorId(signingPublicKey)
    const peer = await endpoint.pairDevice('valid-token', {
      deviceId, signingPublicKey,
      agreementPublicKey: generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x!, profileId: 'profile',
    })
    const socket = connectInMemory(server, `${url}/executor-ws`); sockets.push(socket)
    await once(socket, 'open')
    const readyMessage = once(socket, 'message')
    socket.send(JSON.stringify({ version: 1, kind: 'executor.auth', token: 'valid-token', deviceId, pairingId: peer.pairingId }))
    const ready = sessionReadySchema.parse(JSON.parse(String((await readyMessage)[0])))
    expect(ready).toMatchObject({ kind: 'session.ready', serverId: peer.serverId, profileId: 'profile' })
    return { socket, ready, deviceId, revoke, url, pairingId: peer.pairingId }
  }

  it('names a fresh session per socket and replaces the previous socket of the same Mac', async () => {
    const first = await handshake()
    const closed = once(first.socket, 'close')
    const again = connectInMemory(server, `${first.url}/executor-ws`); sockets.push(again)
    await once(again, 'open')
    const readyMessage = once(again, 'message')
    again.send(JSON.stringify({ version: 1, kind: 'executor.auth', token: 'valid-token', deviceId: first.deviceId, pairingId: first.pairingId }))
    const ready = sessionReadySchema.parse(JSON.parse(String((await readyMessage)[0])))
    expect(ready.sessionId).not.toBe(first.ready.sessionId)
    await closed
    expect(endpoint.clientFor(first.deviceId).connected).toBe(true)
    expect(endpoint.clientFor(first.deviceId).sessionId).toBe(ready.sessionId)
  })

  it('binds the authenticated API device to the paired Mac and detaches on revocation', async () => {
    const f = await handshake()
    expect(endpoint.clientFor(f.deviceId).connected).toBe(true)
    f.revoke()
    expect(endpoint.clientFor(f.deviceId).connected).toBe(false)
  })

  it('does not let a delayed authenticated heartbeat erase the twenty-second grace', async () => {
    let monotonic = 1_000_000_000n
    vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => monotonic)
    const f = await handshake()
    monotonic += 20_000_000_000n
    const closed = once(f.socket, 'close')
    f.socket.send(JSON.stringify({ kind: 'hb', sentAt: Date.now() }))
    await closed
    expect(endpoint.clientFor(f.deviceId).connected).toBe(false)
  })
  it('closes executor sockets before delegating HTTP shutdown', async () => {
    const f = await handshake()
    const closed = once(f.socket, 'close')
    const httpClosed = new Promise<void>(resolve => server.close(() => resolve()))
    expect(endpoint.clientFor(f.deviceId).connected).toBe(false)
    await httpClosed
    await closed
    expect(endpoint.clientFor(f.deviceId).connected).toBe(false)
  })
})
