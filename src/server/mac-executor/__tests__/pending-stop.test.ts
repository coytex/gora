import { createServer, type Server } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createNodeSecretStore } from '../../../main/runtime/node/secrets'
import { attachExecutorEndpoint, type ExecutorEndpoint } from '../endpoint'
import { connectInMemory } from './transport'
import { exportEd25519PublicKey, generateEd25519KeyPair } from '../../../shared/executor-protocol'
import { encodeExecutorMessage, ExecutorMessageReader } from '../../../shared/executor-protocol/wire'
import { deriveExecutorId } from '../../../main/lib/mac-executor/identity'

/** «Стоп» pressed while the Mac is offline must survive a server restart and
 * keep standing access from being renewed until the Mac confirms it. */
describe('pending Stop for an offline Mac', () => {
  let server: Server | undefined, endpoint: ExecutorEndpoint | undefined, root = ''
  const sockets: WebSocket[] = []
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate()
    await endpoint?.close()
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()))
    if (root) await rm(root, { recursive: true, force: true })
  })
  const device = { id: 'api-device', label: 'Mac', platform: 'darwin', createdAt: 0, lastSeenAt: null, revokedAt: null, role: { preset: "owner" as const } }
  const registry = { authenticate: (token: string) => token === 'valid-token' ? device : null, get: () => device, onRevoked: () => () => {} }
  async function start() {
    await endpoint?.close()
    server = createServer()
    endpoint = await attachExecutorEndpoint(server, { registry, profileId: 'profile', ownerId: 'owner', dataDir: root, secrets: createNodeSecretStore({ dataDir: root }) })
    return endpoint
  }
  async function connect(deviceId: string, pairingId: string) {
    const socket = connectInMemory(server!, 'ws://127.0.0.1:32100/executor-ws'); sockets.push(socket)
    await once(socket, 'open')
    const reader = new ExecutorMessageReader(Date.now), received: any[] = []
    socket.on('message', raw => {
      const frame = JSON.parse(String(raw))
      if (frame.kind === 'session.ready') { received.push(frame); return }
      const message = reader.open(frame)
      if (message !== undefined) received.push(message)
    })
    socket.send(JSON.stringify({ version: 1, kind: 'executor.auth', token: 'valid-token', deviceId, pairingId }))
    const send = (message: unknown) => { for (const frame of encodeExecutorMessage(message)) socket.send(JSON.stringify(frame)) }
    const until = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 5)) }
    await until(() => received.some(message => message.kind === 'executor.hello'))
    return { socket, received, send, until }
  }
  const mode = (value: 'on-request' | 'standing') => ({ kind: 'executor.mode', mode: value, scopes: value === 'standing' ? ['terminal'] : [], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/owner' })

  it('saves the Stop, replays it after a restart, hides a stale standing report and clears on on-request', async () => {
    root = await mkdtemp(join(tmpdir(), 'executor-pending-stop-'))
    await start()
    const keys = generateEd25519KeyPair(), signingPublicKey = exportEd25519PublicKey(keys.publicKey), deviceId = deriveExecutorId(signingPublicKey)
    const peer = await endpoint!.pairDevice('valid-token', { deviceId, signingPublicKey, agreementPublicKey: generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x!, profileId: 'profile' })

    expect(endpoint!.stopAll('phone')).toEqual({ devices: 1, revoked: 0, delivered: 0 })
    expect(endpoint!.stopPending(deviceId)).toBe(true)
    const path = join(root, 'mac-executor', 'pending-stops.json')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(path, 'utf8'))[deviceId]).toMatchObject({ source: 'phone', delivered: false })

    // Server restart: the Stop is still there.
    await start()
    expect(endpoint!.stopPending(deviceId)).toBe(true)

    const mac = await connect(deviceId, peer.pairingId)
    await mac.until(() => mac.received.some(message => message.kind === 'owner.stop'))
    expect(mac.received.find(message => message.kind === 'owner.stop')).toMatchObject({ source: 'phone' })
    // The Mac still reports its old standing mode first: not trusted while the Stop is unconfirmed.
    mac.send(mode('standing'))
    await mac.until(() => endpoint!.listDevices()[0]?.stopPending === true && endpoint!.clientFor(deviceId).mode?.mode === 'standing')
    expect(endpoint!.listDevices()[0]).toMatchObject({ deviceId, stopPending: true })
    expect(endpoint!.listDevices()[0]!.mode).toBeUndefined()
    expect(endpoint!.stopPending(deviceId)).toBe(true)
    // After processing owner.stop the Mac reports on-request: confirmed.
    mac.send(mode('on-request'))
    await mac.until(() => !endpoint!.stopPending(deviceId))
    expect(endpoint!.stopPending(deviceId)).toBe(false)
    expect(endpoint!.listDevices()[0]).toMatchObject({ mode: { mode: 'on-request' } })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({})
  })

  it('a Stop to a connected Mac clears its cached mode at once and waits for on-request', async () => {
    root = await mkdtemp(join(tmpdir(), 'executor-pending-stop-'))
    await start()
    const keys = generateEd25519KeyPair(), signingPublicKey = exportEd25519PublicKey(keys.publicKey), deviceId = deriveExecutorId(signingPublicKey)
    const peer = await endpoint!.pairDevice('valid-token', { deviceId, signingPublicKey, agreementPublicKey: generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x!, profileId: 'profile' })
    const mac = await connect(deviceId, peer.pairingId)
    mac.send(mode('standing'))
    await mac.until(() => endpoint!.clientFor(deviceId).mode?.mode === 'standing')
    expect(endpoint!.stopAll('desktop')).toMatchObject({ devices: 1, delivered: 1 })
    expect(endpoint!.clientFor(deviceId).mode).toBeUndefined()
    expect(endpoint!.stopPending(deviceId)).toBe(true)
    mac.send(mode('on-request'))
    await mac.until(() => !endpoint!.stopPending(deviceId))
    expect(endpoint!.stopPending(deviceId)).toBe(false)
  })
})
