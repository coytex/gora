/** Startup wiring: builds the SSH pool and registers the ServersBackend (design §7 WS-C). */
import { getRuntime } from "../../runtime"
import { generateKeyPair, validatePrivateKey } from "./keygen"
import { scanHostKeys, writeKnownHostsFile } from "./known-hosts"
import { getServersBackend, registerServersBackend } from "./index"
import * as registry from "./registry"
import { secretsApi } from "./secrets"
import { createSshPool } from "./ssh-pool"
import type { ConnectionTarget, ServerRecord, ServersBackend } from "./types"

function toTarget(server: ServerRecord, depth = 0): ConnectionTarget | null {
  if (!server.host || depth > 4) return null
  const via = server.viaServerId ? registry.getServer(server.viaServerId) : null
  return {
    serverId: server.id,
    host: server.host,
    sshPort: server.sshPort,
    username: server.username,
    hostKeys: server.hostKeys,
    via: via ? toTarget(via, depth + 1) : null,
  }
}

export function buildServersBackend(dataDir: string): ServersBackend {
  const pool = createSshPool({
    dataDir,
    resolveTarget: async (serverId) => {
      const server = registry.getServer(serverId)
      return server ? toTarget(server) : null
    },
    readPrivateKey: async (serverId) => {
      const res = secretsApi.get(serverId, "ssh-private-key")
      return res.ok ? res.value : null
    },
    onStatus: (serverId, status, detail) => {
      try {
        registry.setServerStatus(serverId, status, detail)
      } catch {
        /* server removed meanwhile */
      }
    },
  })
  const keyOpts = { dataDir }
  return {
    pool,
    async generateKeyPair(serverName) {
      const key = await generateKeyPair(serverName, keyOpts)
      return { privateKey: key.privateKeyPem, publicKey: key.publicKey, keyFingerprint: key.fingerprint }
    },
    async validatePrivateKey(privateKey) {
      const key = await validatePrivateKey(privateKey, keyOpts)
      return { publicKey: key.publicKey, keyFingerprint: key.fingerprint }
    },
    async scanHostKeys(server) {
      if (!server.host) throw new Error("Server has no host to scan")
      const via = server.viaServerId
      const result = await scanHostKeys(server.host, server.sshPort, via
        ? { execOnVia: async (command) => {
            const r = await pool.exec({ serverId: via, command, timeoutMs: 30_000 })
            return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }
          } }
        : {})
      return { lines: result.lines, fingerprints: result.fingerprints }
    },
    async writeKnownHosts(serverId, lines) {
      await writeKnownHostsFile(dataDir, serverId, lines)
    },
  }
}

let started = false

/** Idempotent. Needs an installed runtime; the database may open later (all DB reads are lazy). */
export function startServersRuntime(): void {
  if (started && getServersBackend()) return
  started = true
  registerServersBackend(buildServersBackend(getRuntime().host.paths.data))
}

export async function stopServersRuntime(): Promise<void> {
  const backend = getServersBackend()
  started = false
  registerServersBackend(null)
  await backend?.pool.closeAll()
}
