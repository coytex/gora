/**
 * Test helpers that use the real server half of the contract: the release CLI publishes into a store,
 * `findLatest` answers `updates.latest`, and `createUpdatesHandler` serves `/updates/...` over loopback.
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findLatest } from "../../lib/updates/service"
import { generateReleaseKey } from "../../lib/updates/signing"
import { runReleaseCli } from "../../../server/release-cli"
import { createUpdatesHandler } from "../../../server/updates-http"
import type { ResourceFetch } from "../download"

export async function tempDir(label: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `gora-${label}-`))
}

export async function writeArtifact(dir: string, name: string, bytes: Buffer): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, bytes)
  return path
}

export interface TestKey { privatePath: string; publicKey: string }

/** Public keys of the test keys made here: what an operator would put in the server's `GORA_RELEASE_PUBKEY`. */
const trusted = new Set<string>()
export const serverEnv = (): NodeJS.ProcessEnv => ({ GORA_RELEASE_PUBKEY: [...trusted].join(",") })

export async function makeKey(label: string): Promise<TestKey> {
  const made = generateReleaseKey(join(await tempDir(label), "keys"))
  trusted.add(made.publicKey)
  return { privatePath: made.privatePath, publicKey: made.publicKey }
}

export interface CliPublish {
  product?: string
  channel?: string
  version?: string
  build?: number
  minServer?: string
  maxServer?: string
  notes?: { ru: string; en: string }
  name?: string
  rotateKey?: boolean
}

/** Publishes with the real release CLI (the argv an operator or scripts/publish-update.sh uses); throws when it refuses. */
export async function publishWithCli(root: string, key: TestKey, bytes: Buffer, over: CliPublish = {}): Promise<{ dir: string }> {
  const name = over.name ?? "Gora.AppImage"
  const artifact = await writeArtifact(await tempDir("art"), name, bytes)
  const out: string[] = []
  const err: string[] = []
  const argv = [
    "publish", "--json", "--root", root, "--key", key.privatePath,
    "--product", over.product ?? "desktop-linux-x64", "--channel", over.channel ?? "stable", "--version", over.version ?? "0.0.114", "--build", String(over.build ?? 200),
    "--min-server", over.minServer ?? "0.0.114", "--artifact", artifact,
    "--notes-ru", over.notes?.ru ?? "Новое", "--notes-en", over.notes?.en ?? "New",
    ...(over.maxServer ? ["--max-server", over.maxServer] : []), ...(over.rotateKey ? ["--rotate-key"] : []),
  ]
  const code = await runReleaseCli(argv, { out: (l) => out.push(l), err: (l) => err.push(l), env: {} })
  if (code !== 0) throw new Error(`release CLI exited ${code}: ${err.join(" ")}`)
  return { dir: (JSON.parse(out[0]!) as { dir: string }).dir }
}

/** The real `updates.latest` answer, passed through JSON like the wire does. */
export function serverQuery(root: string, serverVersion: () => string): (path: string, input: unknown) => Promise<unknown> {
  return async (_path, input) => JSON.parse(JSON.stringify(findLatest(input as Parameters<typeof findLatest>[0], { root, serverVersion: serverVersion() }, serverEnv())))
}

/** Serves `/updates/...` from `root` on loopback with the real handler; `fetchResource` talks to it like the desktop does. */
export async function serveUpdates(root: string): Promise<{ server: Server; fetchResource: ResourceFetch; url: string; requests: string[]; close: () => Promise<void> }> {
  const handler = createUpdatesHandler({ root, log: () => {}, env: serverEnv() })
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers.range ?? ""}`.trim())
    void handler(req, res, new URL(req.url!, "http://x").pathname)
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    server, url, requests,
    fetchResource: (path, init) => fetch(`${url}${path}`, init),
    close: () => new Promise<void>((done) => server.close(() => done())),
  }
}

export { readFile }
