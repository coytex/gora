/**
 * `server-endpoint.json`: the stable discovery file for local automation
 * (the `gora` CLI, `packages/gora-cli`).
 *
 * The SSH tunnel's loopback port changes on every app launch, so the desktop
 * publishes where the server is reachable right now, next to its other data
 * files. Rewritten whenever the connection status changes (tunnel up, down,
 * reconnect) and marked "down" on shutdown. Contains ids and a loopback URL
 * only — never a token.
 */
import { renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { SERVER_ENDPOINT_FILE, type ServerEndpointDocument } from "../../shared/agent-scopes"

export function serverEndpointPath(dataDir: string): string {
  return join(dataDir, SERVER_ENDPOINT_FILE)
}

export interface EndpointSnapshot {
  up: boolean
  baseUrl: string | null
  serverId: string
  profileId: string
  protocolVersion: number
  sshHost: string | null
}

function portOf(baseUrl: string | null): number | null {
  if (!baseUrl) return null
  try {
    const port = Number(new URL(baseUrl).port)
    return Number.isInteger(port) && port > 0 ? port : null
  } catch {
    return null
  }
}

/**
 * Writes the file when its meaningful content changes (timestamps alone never
 * trigger a write). Atomic: temp file + rename.
 */
export class ServerEndpointWriter {
  private lastKey: string | null = null

  constructor(
    private readonly file: string,
    private readonly log: (message: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  publish(snapshot: EndpointSnapshot): void {
    const document: ServerEndpointDocument = {
      version: 1,
      status: snapshot.up ? "up" : "down",
      baseUrl: snapshot.baseUrl,
      port: portOf(snapshot.baseUrl),
      serverId: snapshot.serverId,
      profileId: snapshot.profileId,
      protocolVersion: snapshot.protocolVersion,
      sshHost: snapshot.sshHost,
      desktopPid: process.pid,
      updatedAt: "",
    }
    const key = JSON.stringify(document)
    if (key === this.lastKey) return
    document.updatedAt = this.now().toISOString()
    const temp = `${this.file}.${process.pid}.tmp`
    try {
      writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
      renameSync(temp, this.file)
      this.lastKey = key
    } catch (error) {
      this.log(`[server-connection] could not write ${this.file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
