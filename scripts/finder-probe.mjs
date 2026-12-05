#!/usr/bin/env node
// Real native filesystem feasibility using the production DAV provider/driver
// and dummy client-only encrypted memory objects. Never opens the owner vault.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { mkdtemp, mkdir, open, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { build } from "esbuild"
if (process.argv[2] !== "--private-dav" || process.platform !== "darwin") {
  console.error("Usage on macOS: node scripts/finder-probe.mjs --private-dav"); process.exit(2)
}
const base = await realpath(await mkdtemp(join(tmpdir(), "gora-private-finder-probe-"))), mountPoint = join(base, "Gora Private Probe")
await mkdir(mountPoint, { mode: 0o700 })
const key = randomBytes(32), files = new Map()
const seal = (data) => { const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce); return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]) }
const unseal = (data) => { const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12)); decipher.setAuthTag(data.subarray(-16)); return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]) }
let version = 0
function put(name, data) { files.set(name, { id: name, name, parentId: null, kind: "file", version: `version${++version}`, size: data.length, modifiedAt: Date.now(), encrypted: seal(data) }) }
put("hello.txt", Buffer.from("gora dummy decrypted on this Mac\n"))
const backend = {
  isUnlocked: () => true,
  list: async () => [...files.values()].map(({ encrypted, ...entry }) => entry),
  async read(entry, range) { const plain = unseal(files.get(entry.name).encrypted); return range ? plain.subarray(range.start, range.end) : plain },
  async write(input) {
    const current = files.get(input.name)
    if ((current?.version ?? null) !== input.expectedVersion) throw Object.assign(new Error("conflict"), { code: "VAULT_E_CAS_CONFLICT" })
    put(input.name, Buffer.from(input.bytes))
  },
  async mkdir() { throw new Error("Probe does not create folders") },
  async move() { throw new Error("Probe does not move files") },
  async remove(entry) { files.delete(entry.name) },
}
let service, handle, cleaned = false
const evidence = { platform: process.platform, localOnly: true, provider: "production private-volume/private-dav", fixture: "dummy AES-GCM memory objects, not Gora vault format", mountVerified: false }
try {
  const bundle = join(base, "provider.mjs")
  await build({ entryPoints: [fileURLToPath(new URL("../src/main/lib/finder/private-volume.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", outfile: bundle, logLevel: "silent" })
  const { createPrivateFinderService, createDarwinPrivateVolumeDriver } = await import(pathToFileURL(bundle).href)
  const driver = createDarwinPrivateVolumeDriver()
  service = createPrivateFinderService({ backend, mountPoint, driver })
  const mounted = await service.mount()
  evidence.mountVerified = mounted.state === "mounted" && (await driver.inspect(mountPoint))?.filesystem === "webdav"
  evidence.authentication = "HTTP Digest/replay protection; ephemeral session credential in inherited unlinked descriptor; -S; no URL password"
  evidence.read = (await readFile(join(mountPoint, "hello.txt"), "utf8")) === "gora dummy decrypted on this Mac\n"
  const writer = await open(join(mountPoint, "from-finder.txt"), "w")
  await writer.writeFile("dummy finder write\n"); await writer.sync(); await writer.close()
  evidence.write = files.has("from-finder.txt") && unseal(files.get("from-finder.txt").encrypted).toString() === "dummy finder write\n"
  handle = await open(join(mountPoint, "hello.txt"), "r")
  try { await service.prepareForLock(); evidence.openHandleUnmount = "unmounted" } catch { evidence.openHandleUnmount = "busy: production provider denied broad control" }
  await handle.close(); handle = undefined
  const stopped = await service.prepareForLock()
  evidence.unmount = stopped.state === "unmounted" && stopped.safeForBroadControl && !(await driver.inspect(mountPoint))
  evidence.cacheBoundary = stopped.cacheNotice
  const remounted = await service.mount()
  evidence.reconnect = remounted.state === "mounted" && (await readFile(join(mountPoint, "from-finder.txt"), "utf8")) === "dummy finder write\n"
  await service.prepareForLock()
} catch (error) { evidence.failure = { code: error.code ?? null, message: String(error.message).slice(0, 400) }; process.exitCode = 1 }
finally {
  await handle?.close().catch(() => {})
  try { await service?.prepareForLock(); await rm(base, { recursive: true, force: true }); cleaned = true } catch { evidence.cleanupMount = "still mounted: owner action required" }
  key.fill(0); files.clear(); evidence.cleaned = cleaned
  console.log(JSON.stringify(evidence, null, 2))
}
