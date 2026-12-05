import { tm } from '../../main/lib/i18n'
import { randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, Server } from 'node:http'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket } from 'ws'
import { z } from 'zod'
import {
  HEARTBEAT_INTERVAL_MS, LIVENESS_GRACE_MS, MAX_EXECUTOR_FRAME_BYTES,
  decodeBase64Url, identifierSchema,
} from '../../shared/executor-protocol'
import { encodeExecutorMessage, executorAuthSchema, ExecutorMessageReader, heartbeatSchema, type SessionReady } from '../../shared/executor-protocol/wire'
import { deriveExecutorId } from '../../main/lib/mac-executor/identity'
import { pairingFingerprint, type PairingServerHello } from '../../main/lib/mac-executor/pairing-store'
import { getRuntime } from '../../main/runtime'
import type { SecretStore } from '../../main/runtime/secret-store'
import type { DeviceRegistry } from '../auth'
import { decideDeviceHttpPath } from '../../shared/device-roles'
import { ExecutorClient } from './client'
import { loadServerExecutorIdentity, type ServerExecutorIdentity } from './delegation-signer'
import { ExecutorLedger } from './ledger'
import { ExecutorFrameStaging } from './staging'
import { MacActivityLog } from './activity-log'
import type { ExecutorModeMessage } from '../../shared/executor-protocol/wire'

const rawPublicKey = z.string().refine(value => { try { decodeBase64Url(value, 32); return true } catch { return false } })
const pairingInputSchema = z.object({
  deviceId: identifierSchema, signingPublicKey: rawPublicKey,
  /** Kept in the pairing record for compatibility; the channel has no inner key agreement any more. */
  agreementPublicKey: rawPublicKey, profileId: identifierSchema,
}).strict()
const storedPairingSchema = pairingInputSchema.extend({ apiDeviceId: identifierSchema, pairingId: identifierSchema }).strict()
type PairingInput = z.infer<typeof pairingInputSchema>
type ServerPairing = z.infer<typeof storedPairingSchema>
type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void
const pendingStopSchema = z.object({ source: z.enum(['phone', 'desktop', 'server']), at: z.number().int().nonnegative(), delivered: z.boolean() }).strict()
type PendingStop = z.infer<typeof pendingStopSchema>
const pendingStopsFileSchema = z.record(z.string().max(256), pendingStopSchema).refine(value => Object.keys(value).length <= 1024)

export interface ExecutorEndpointDeps {
  registry: Pick<DeviceRegistry, 'authenticate' | 'get' | 'onRevoked'> & Partial<Pick<DeviceRegistry, 'roleOf' | 'onAccessChanged'>>
  profileId: string
  ownerId: string
  /** Profile data directory, defaults to the installed runtime's data path. */
  dataDir?: string
  secrets?: SecretStore
  now?: () => number
  onError?(error: unknown): void
}
export type ExecutorDeviceMode = Omit<ExecutorModeMessage, 'kind'> & { receivedAt: number }
export interface ExecutorEndpoint {
  readonly identity: ServerExecutorIdentity
  readonly ledger: ExecutorLedger
  /** Owner-facing history of what agents did on the Mac. */
  readonly activity: MacActivityLog
  clientFor(deviceId: string): ExecutorClient
  deviceStatus(apiDeviceId: string, executorDeviceId: string): { paired: boolean; connected: boolean }
  listDevices(apiDeviceId?: string): readonly { deviceId: string; apiDeviceId: string; connected: boolean; mode?: ExecutorDeviceMode; stopPending?: boolean }[]
  /** «Стоп» from any owner device: ends every grant here at once and tells the
   * Mac (now, or on its next connection) to revoke and leave standing mode. */
  stopAll(source: 'phone' | 'desktop' | 'server', deviceId?: string): { devices: number; revoked: number; delivered: number }
  /** A «Стоп» the Mac has not yet confirmed by reporting on-request mode.
   * Until then nothing may renew or reuse standing access on that Mac. */
  stopPending(deviceId: string): boolean
  /** The JPEG frame a ui.screenshot command produced, if it is still staged. */
  screenFrame(grantId: string, commandId: string): Buffer | undefined
  /** The server half of P2/P3; caller presents an existing device API token.
   * The Mac must separately call PairingStore.confirmPairing after owner consent.
   */
  pairDevice(token: string, input: PairingInput): Promise<PairingServerHello>
  disconnect(deviceId: string): void
  stagedFrames(grantId: string): readonly string[]
  close(): Promise<void>
}

/** Attach after the HTTP transport has installed its upgrade router. Existing
 * routers (including /trpc-ws's catch-all 404) receive only their own upgrades.
 * This keeps the integration to one call without changing server/auth/http code.
 *
 * Channel authentication is the Mac's device token in the first message, over
 * the owner's SSH tunnel; the server then names a fresh 16-byte session id and
 * its pairing identity (`session.ready`). Authority never comes from the
 * channel: access requests and delegations are signed by the server key and
 * verified on the Mac, grants are signed by the Mac key and verified here.
 */
export async function attachExecutorEndpoint(httpServer: Server, deps: ExecutorEndpointDeps): Promise<ExecutorEndpoint> {
  identifierSchema.parse(deps.profileId); identifierSchema.parse(deps.ownerId)
  const dataDir = deps.dataDir ?? getRuntime().host.paths.data
  const secrets = deps.secrets ?? getRuntime().secrets
  const now = deps.now ?? Date.now
  const identity = await loadServerExecutorIdentity({ dataDir, secrets })
  const ledger = new ExecutorLedger({ dataDir, serverId: identity.serverId, profileId: deps.profileId, now })
  const staging = new ExecutorFrameStaging({ dataDir })
  const activity = new MacActivityLog({ dataDir, now })
  const report = (error: unknown) => { try { deps.onError?.(error) } catch { /* Observers cannot affect transport cleanup. */ } }
  const detach = (client: ExecutorClient) => { try { client.detach() } catch (error) { report(error) } }
  const directory = join(dataDir, 'mac-executor')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  /** «Стоп» pressed while the Mac was offline (or not yet confirmed by it).
   * Saved next to the ledger, so a server restart cannot drop it: it is sent
   * on every new session until the Mac reports on-request mode. */
  const pendingStopsPath = join(directory, 'pending-stops.json')
  const pendingStops = new Map<string, PendingStop>()
  try {
    const saved = pendingStopsFileSchema.parse(JSON.parse(readFileSync(pendingStopsPath, 'utf8')))
    for (const [deviceId, stop] of Object.entries(saved)) if (identifierSchema.safeParse(deviceId).success) pendingStops.set(deviceId, { ...stop, delivered: false })
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') report(error) }
  const savePendingStops = () => {
    try {
      const temporary = `${pendingStopsPath}.tmp`
      writeFileSync(temporary, JSON.stringify(Object.fromEntries(pendingStops)), { mode: 0o600 })
      chmodSync(temporary, 0o600)
      renameSync(temporary, pendingStopsPath)
    } catch (error) { report(error) }
  }
  const deliverStop = (client: ExecutorClient, deviceId: string) => {
    const stop = pendingStops.get(deviceId)
    if (!stop) return false
    client.clearMode()
    const delivered = client.ownerStop(stop.source)
    if (delivered !== stop.delivered) { stop.delivered = delivered; savePendingStops() }
    return delivered
  }
  const pairingPath = join(directory, 'server-pairings.jsonl')
  const pairings = new Map<string, ServerPairing>()
  try {
    for (const line of readFileSync(pairingPath, 'utf8').split('\n').filter(Boolean)) {
      const pairing = storedPairingSchema.parse(JSON.parse(line))
      if (pairing.profileId !== deps.profileId || deriveExecutorId(pairing.signingPublicKey) !== pairing.deviceId) throw new Error('Invalid executor pairing')
      pairings.set(pairing.deviceId, Object.freeze(pairing))
    }
    chmodSync(pairingPath, 0o600)
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const clients = new Map<string, ExecutorClient>()
  const live = new Map<string, { socket: WebSocket; apiDeviceId: string; client: ExecutorClient }>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_EXECUTOR_FRAME_BYTES, perMessageDeflate: false })
  let closed = false
  const clientFor = (deviceId: string): ExecutorClient => {
    identifierSchema.parse(deviceId)
    let client = clients.get(deviceId)
    if (!client) {
      client = new ExecutorClient(deviceId, {
        ledger, now,
        onScreenFrame: frame => {
          const grant = ledger.getGrant(frame.grantId)
          if (grant?.state === 'active') {
            try { staging.stage(frame, grant.remainingMs) } catch (error) { report(error) }
          }
        },
        onGrantEnded: grantId => staging.end(grantId),
        onTaskCompleted: grantId => staging.end(grantId),
        // The Mac confirms «Стоп» by reporting on-request mode after receiving it.
        onMode: mode => {
          const stop = pendingStops.get(deviceId)
          if (stop?.delivered && mode.mode === 'on-request') { pendingStops.delete(deviceId); savePendingStops() }
        },
      })
      clients.set(deviceId, client)
    }
    return client
  }
  const disconnect = (deviceId: string): void => {
    const current = live.get(deviceId)
    if (current) { detach(current.client); current.socket.terminate() }
  }
  const unsubscribeAccess = deps.registry.onAccessChanged?.(apiDeviceId => {
    const role = deps.registry.roleOf?.(apiDeviceId)
    if (!role || decideDeviceHttpPath(role, '/executor', 'POST').allowed) return
    for (const current of live.values()) if (current.apiDeviceId === apiDeviceId) {
      detach(current.client)
      current.socket.close(4403, 'executor not allowed by the device role')
      current.socket.terminate()
    }
  }) ?? (() => {})
  const unsubscribe = deps.registry.onRevoked(apiDeviceId => {
    for (const current of live.values()) if (current.apiDeviceId === apiDeviceId) {
      detach(current.client)
      current.socket.close(4401, 'device revoked')
      current.socket.terminate()
    }
  })

  wss.on('connection', socket => {
    let pairing: ServerPairing | undefined
    let apiDeviceId: string | undefined
    let session: SessionReady | undefined
    let reader: ExecutorMessageReader | undefined
    let client: ExecutorClient | undefined
    let stage: 'auth' | 'ready' = 'auth'
    let lastAuthenticated = process.hrtime.bigint()
    let expired = false
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    const sendPlain = (message: unknown) => {
      if (socket.readyState !== WebSocket.OPEN) throw new Error('Executor socket closed')
      socket.send(JSON.stringify(message))
    }
    const send = (message: unknown) => {
      if (!session) throw new Error('Executor session not established')
      for (const frame of encodeExecutorMessage(message)) sendPlain(frame)
    }
    const fail = (code = 4400, reason = 'executor protocol refused') => {
      expired = true
      if (pairing && live.get(pairing.deviceId)?.socket === socket && client) detach(client)
      socket.close(code, reason)
      // Admission is closed already; briefly allow the close frame to flush.
      closeTimer = setTimeout(() => socket.terminate(), 1_000)
      closeTimer.unref?.()
    }
    const authTimer = setTimeout(() => fail(4401, 'executor authentication timeout'), LIVENESS_GRACE_MS)
    authTimer.unref?.()
    const heartbeat = setInterval(() => {
      if (stage !== 'ready' || expired) return
      if (Number(process.hrtime.bigint() - lastAuthenticated) / 1_000_000 >= LIVENESS_GRACE_MS) { fail(); return }
      try { send({ kind: 'hb', sentAt: now() }) } catch { fail() }
    }, HEARTBEAT_INTERVAL_MS)
    heartbeat.unref?.()
    const cleanup = () => {
      expired = true; clearTimeout(authTimer); clearInterval(heartbeat); reader?.clear()
      if (closeTimer) clearTimeout(closeTimer)
      if (pairing && live.get(pairing.deviceId)?.socket === socket) {
        live.delete(pairing.deviceId); if (client) detach(client)
      }
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
    socket.on('message', (raw, binary) => {
      if (expired) return
      try {
        const bytes = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
        if (binary || bytes.byteLength > MAX_EXECUTOR_FRAME_BYTES) throw new Error('Invalid executor frame')
        const message: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        if (stage === 'auth') {
          const auth = executorAuthSchema.parse(message)
          const device = deps.registry.authenticate(auth.token)
          const candidate = pairings.get(auth.deviceId)
          if (!device || !candidate || candidate.apiDeviceId !== device.id || candidate.pairingId !== auth.pairingId) { fail(4401, 'executor authentication refused'); return }
          // The Mac's executor channel needs the device's role to open AI access to the Mac.
          if (device.role && !decideDeviceHttpPath(device.role, '/executor', 'POST').allowed) { fail(4403, 'executor not allowed by the device role'); return }
          pairing = candidate; apiDeviceId = device.id
          // A fresh id per socket: the Mac's GrantStore refuses to resume a grant on a session id it has seen.
          session = { kind: 'session.ready', sessionId: randomBytes(16).toString('base64url'), serverId: identity.serverId, profileId: deps.profileId }
          reader = new ExecutorMessageReader(now)
          disconnect(pairing.deviceId)
          client = clientFor(pairing.deviceId)
          live.set(pairing.deviceId, { socket, apiDeviceId: device.id, client })
          client.attach({ sessionId: session.sessionId, macPublicKey: pairing.signingPublicKey, send })
          stage = 'ready'; clearTimeout(authTimer)
          lastAuthenticated = process.hrtime.bigint()
          sendPlain(session)
          try { client.hello() } catch (error) { report(error) }
          deliverStop(client, pairing.deviceId)
        } else {
          const device = apiDeviceId ? deps.registry.get(apiDeviceId) : null
          if (!device || device.revokedAt !== null || !pairing || pairings.get(pairing.deviceId) !== pairing) { fail(4401); return }
          if (live.get(pairing.deviceId)?.socket !== socket) { fail(); return }
          // A delayed frame must not erase a grace expiry after event-loop sleep.
          if (Number(process.hrtime.bigint() - lastAuthenticated) / 1_000_000 >= LIVENESS_GRACE_MS) { fail(); return }
          const plaintext = reader!.open(message)
          // Chunks also count: the frame arrived on the authenticated socket.
          lastAuthenticated = process.hrtime.bigint()
          if (plaintext === undefined) return
          if ((plaintext as { kind?: unknown })?.kind === 'hb') heartbeatSchema.parse(plaintext)
          else client!.receive(plaintext)
        }
      } catch { fail() }
    })
  })

  // `createServerHttp` has a catch-all upgrade rejection. Multiplex rather than
  // adding another listener that would race it and destroy a valid executor WS.
  const previous = httpServer.rawListeners('upgrade') as UpgradeHandler[]
  for (const handler of previous) httpServer.removeListener('upgrade', handler)
  const upgrade: UpgradeHandler = (request, socket, head) => {
    let url: URL
    try { url = new URL(request.url ?? '/', 'http://localhost') } catch { socket.destroy(); return }
    if (url.pathname !== '/executor-ws') {
      if (previous.length) for (const handler of previous) handler.call(httpServer, request, socket, head)
      else socket.destroy()
      return
    }
    if (closed || url.search || request.url !== '/executor-ws') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws, request))
  }
  httpServer.on('upgrade', upgrade)
  const originalClose = httpServer.close
  const endpoint: ExecutorEndpoint = {
    identity, ledger, activity, clientFor, disconnect, stagedFrames: grantId => staging.files(grantId),
    screenFrame: (grantId, commandId) => staging.latest(grantId, commandId),
    stopAll(source, deviceId) {
      let devices = 0, revoked = 0, delivered = 0
      for (const pairing of pairings.values()) {
        if (deviceId && pairing.deviceId !== deviceId) continue
        const device = deps.registry.get(pairing.apiDeviceId)
        if (!device || device.revokedAt !== null) continue
        devices++
        const client = clientFor(pairing.deviceId)
        for (const entry of ledger.listGrants()) if (entry.grant.deviceId === pairing.deviceId && entry.state !== 'ended' && client.revokeLocally(entry.grant.grantId)) revoked++
        // Kept until the Mac confirms with on-request mode, even when sent now.
        pendingStops.set(pairing.deviceId, { source, at: now(), delivered: false }); savePendingStops()
        if (deliverStop(client, pairing.deviceId)) delivered++
        activity.record({ kind: 'stop', deviceId: pairing.deviceId, summary: source === 'phone' ? tm('srvVault.stop.phone') : source === 'desktop' ? tm('srvVault.stop.desktop') : tm('srvVault.stop.server'), result: 'stopped' })
      }
      return { devices, revoked, delivered }
    },
    stopPending: deviceId => pendingStops.has(deviceId),
    deviceStatus(apiDeviceId, executorDeviceId) { const pairing = pairings.get(executorDeviceId); const paired = pairing?.apiDeviceId === apiDeviceId; return { paired, connected: paired && clients.get(executorDeviceId)?.connected === true } },
    listDevices(apiDeviceId) { return [...pairings.values()].filter(pairing => { const device = deps.registry.get(pairing.apiDeviceId); return !!device && device.revokedAt === null && (!apiDeviceId || pairing.apiDeviceId === apiDeviceId) }).map(pairing => {
      const client = clients.get(pairing.deviceId), stopPending = pendingStops.has(pairing.deviceId)
      // While a «Стоп» is unconfirmed, a standing report is stale by definition.
      const mode = stopPending && client?.mode?.mode === 'standing' ? undefined : client?.mode
      return { deviceId: pairing.deviceId, apiDeviceId: pairing.apiDeviceId, connected: client?.connected === true, ...(mode ? { mode: { mode: mode.mode, scopes: [...mode.scopes], deadlineAt: mode.deadlineAt, vaultPaused: mode.vaultPaused, homeDirectory: mode.homeDirectory, ...(mode.previewProtocol ? { previewProtocol: mode.previewProtocol } : {}), receivedAt: mode.receivedAt } } : {}), ...(stopPending ? { stopPending: true } : {}) }
    }) },
    async pairDevice(token, input) {
      if (closed) throw new Error('Executor endpoint closed')
      const device = deps.registry.authenticate(token)
      if (!device) throw new Error('UNAUTHORIZED')
      const parsed = pairingInputSchema.parse(input)
      if (parsed.profileId !== deps.profileId || deriveExecutorId(parsed.signingPublicKey) !== parsed.deviceId) throw new Error('Invalid executor pairing')
      const pairing = Object.freeze({ ...parsed, apiDeviceId: device.id, pairingId: `pair-${randomBytes(16).toString('base64url')}` })
      appendFileSync(pairingPath, `${JSON.stringify(pairing)}\n`, { mode: 0o600 })
      chmodSync(pairingPath, 0o600)
      disconnect(parsed.deviceId); pairings.set(parsed.deviceId, pairing)
      return {
        pairingId: pairing.pairingId, serverId: identity.serverId, profileId: deps.profileId,
        serverSigningPublicKey: identity.signingPublicKey, serverAgreementPublicKey: identity.agreementPublicKey,
        fingerprint: pairingFingerprint(identity.signingPublicKey, pairing.signingPublicKey, deps.profileId),
      }
    },
    async close() {
      if (closed) return
      closed = true; unsubscribe(); unsubscribeAccess()
      if (httpServer.close === closeServer) httpServer.close = originalClose
      httpServer.removeListener('upgrade', upgrade)
      for (const handler of previous) httpServer.on('upgrade', handler)
      httpServer.removeListener('close', onServerClose)
      for (const client of clients.values()) detach(client)
      for (const socket of wss.clients) socket.terminate()
      try { staging.close() } catch (error) { report(error) }
      await new Promise<void>(resolve => wss.close(() => resolve()))
    },
  }
  // Existing HTTP shutdown knows only its own tRPC WebSocketServer. Close our
  // upgraded sockets before calling it, otherwise its close event can deadlock.
  const closeServer = ((callback?: (error?: Error) => void) => {
    void endpoint.close().then(
      () => originalClose.call(httpServer, callback),
      error => { report(error); originalClose.call(httpServer, callback) },
    )
    return httpServer
  }) as Server['close']
  httpServer.close = closeServer
  const onServerClose = () => { void endpoint.close() }
  httpServer.once('close', onServerClose)
  return endpoint
}
