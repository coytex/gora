/**
 * End to end against a REAL emulator: boot, stream endpoint, screenshot, tap, rotate, install, logcat, stop. Skipped unless
 * GORA_MOBILE_E2E=1 (it needs Docker, /dev/kvm, the emulator image and the SDK mounts; see the run notes in the commit).
 *
 *   GORA_MOBILE_E2E=1 GORA_MOBILE_E2E_APK=/path/app.apk GORA_MOBILE_E2E_DIR=/srv/.../scratch node scripts/test.mjs <this file>
 *
 * A root Docker is used here (a disposable container), with the image's own user and kvm group, because the production
 * rootless daemon cannot open /dev/kvm until the owner allows it.
 */
import { chown, copyFile, mkdir, readdir, rm, stat } from "node:fs/promises"
import { readFileSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import WebSocket from "ws"
import { execDocker } from "../../local-models/docker"
import { ENTRY_PY, INDEX_HTML } from "../assets"
import { createMobileService, defaultRamAvailable, defaultWriteEntryFiles } from "../service"

const RUN = process.env.GORA_MOBILE_E2E === "1"
const base = process.env.GORA_MOBILE_E2E_DIR ?? "/tmp/mp-e2e"
const apk = process.env.GORA_MOBILE_E2E_APK ?? ""
const KEY = "e2e-mobprev"

async function chownTree(path: string, uid: number, gid: number): Promise<void> {
  await chown(path, uid, gid)
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await chownTree(join(path, entry.name), uid, gid)
    else await chown(join(path, entry.name), uid, gid)
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe.skipIf(!RUN)("mobile preview, real emulator", () => {
  it("boots, streams, taps, rotates, installs an APK and reads logcat", async () => {
    const profile = join(base, "profile")
    const project = join(base, "project")
    await rm(base, { recursive: true, force: true })
    const folder = `${KEY}-${createHash("sha256").update(KEY).digest("hex").slice(0, 10)}`
    await mkdir(join(profile, "mobile-preview", folder, "state"), { recursive: true })
    await mkdir(join(profile, "mobile-preview", folder, "gm"), { recursive: true })
    await mkdir(join(project, "app/build/outputs/apk/release"), { recursive: true })
    await copyFile(apk, join(project, "app/build/outputs/apk/release/app-release.apk"))
    await chownTree(profile, 999, 995)

    const service = createMobileService({
      exec: execDocker,
      env: { ...process.env, DOCKER_HOST: "unix:///var/run/docker.sock", GORA_AGENT_DOCKER_ADDR: "127.0.0.1", GORA_AGENT_DOCKER_PORTS: "20000-20999", GORA_MOBILE_USER: "999:995", GORA_MOBILE_ALLOW_ROOT_DAEMON: "1", GORA_MOBILE_GROUP_ADD: "104", GORA_MOBILE_MIN_FREE_GB: "2" },
      profileDir: profile,
      now: Date.now,
      sleep,
      ramAvailable: defaultRamAvailable,
      slots: { acquire: () => ({ granted: true, id: "e2e", position: null }), poll: () => ({ granted: true, id: "e2e", position: null }), release: () => undefined, renew: () => undefined },
      pathExists: async (path) => stat(path).then(() => true, () => false),
      writeEntryFiles: (dir) => defaultWriteEntryFiles(dir, { entry: ENTRY_PY, page: INDEX_HTML }),
      pollMs: 2000,
    })
    const log: string[] = []
    const t0 = Date.now()
    try {
      const started = await service.start(KEY, { profile: "phone" })
      expect(started.port).toBeGreaterThan(20000)
      const ready = await service.waitReady(KEY, 280_000)
      log.push(`ready after ${Math.round((Date.now() - t0) / 1000)} s (${ready.phase})`)
      expect(ready.phase).toBe("ready")

      // the stream endpoint: the page and the VNC websocket greeting, only with the device's secret
      const token = ready.streamToken!
      expect(token).toMatch(/^[0-9a-f]{48}$/)
      const page = await fetch(`http://127.0.0.1:${ready.port}/?token=${token}`)
      expect(page.status).toBe(200)
      expect(await page.text()).toContain("Gora device")
      const open = (query: string) => new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${ready.port}/websockify${query}`, ["binary"])
        const timer = setTimeout(() => { socket.terminate(); reject(new Error("no RFB greeting")) }, 15_000)
        socket.on("message", (data) => { clearTimeout(timer); socket.close(); resolve(Buffer.from(data as Buffer).toString("latin1").slice(0, 12)) })
        socket.on("error", (error) => { clearTimeout(timer); reject(error) })
        socket.on("close", () => { clearTimeout(timer); reject(new Error("closed without greeting")) })
      })
      // no secret, a wrong one: no screen and no input
      await expect(open("")).rejects.toThrow()
      await expect(open("?token=" + "0".repeat(48))).rejects.toThrow()
      const greeting = await open(`?token=${token}`)
      expect(greeting).toMatch(/^RFB 003\.\d{3}/)
      log.push(`stream greeting ${greeting.trim()}`)

      // look: a real PNG at the profile size
      // the launcher takes a few seconds after boot_completed to paint: wait for a real picture, not a black frame
      let png = Buffer.alloc(0)
      for (let attempt = 0; attempt < 20 && png.length <= 20_000; attempt += 1) {
        if (attempt > 0) await sleep(3000)
        const shot = await service.screenshot(KEY)
        png = readFileSync(shot.hostPath)
      }
      expect(png.subarray(0, 4).toString("hex")).toBe("89504e47")
      expect(png.readUInt32BE(16)).toBe(720)
      expect(png.readUInt32BE(20)).toBe(1440)
      expect(png.length).toBeGreaterThan(20_000)
      if (process.env.GORA_MOBILE_E2E_SHOT) writeFileSync(process.env.GORA_MOBILE_E2E_SHOT, png)
      log.push(`screenshot ${png.length} bytes`)

      // act: keys, a tap on a ref from the UI tree, rotation
      await service.key(KEY, "home")
      const tree = await service.snapshot(KEY)
      expect(tree.length).toBeGreaterThan(0)
      log.push(`ui tree ${tree.length} elements, first: ${tree[0]}`)
      await service.tap(KEY, { x: 360, y: 700 })
      // install the sample APK from the project and open it
      const installed = await service.install(KEY, project)
      expect(installed.packageId).toMatch(/^[a-z][\w]*(\.\w+)+$/i)
      log.push(`installed ${installed.apk} as ${installed.packageId}`)
      await sleep(6000)
      const after = await service.screenshot(KEY)
      expect(after.width).toBe(720)
      // rotate with the app in front (the launcher keeps portrait): the status says what the screen really did
      const turned = await service.rotate(KEY, true)
      log.push(`rotate to landscape -> ${turned}`)
      if (turned) {
        await sleep(2000)
        const wide = await service.screenshot(KEY)
        expect(readFileSync(wide.hostPath).readUInt32BE(16)).toBe(1440)
        expect(service.screenSize(KEY)).toEqual({ width: 1440, height: 720 })
        expect(await service.rotate(KEY, false)).toBe(false)
      }
      const lines = await service.logcat(KEY, 50, { packageId: installed.packageId! })
      log.push(`logcat lines for the app: ${lines.length}`)
      expect(Array.isArray(lines)).toBe(true)
      await service.openUrl(KEY, "https://example.com/")
      expect((await service.status(KEY)).phase).toBe("ready")
      console.log("E2E " + log.join(" | "))
      // keep the device up for a look at the panel (GORA_MOBILE_E2E_HOLD seconds), e.g. with a screenshot rig
      const hold = Number(process.env.GORA_MOBILE_E2E_HOLD ?? 0)
      if (hold > 0) {
        writeFileSync(join(base, "hold.json"), JSON.stringify({ port: ready.port, token }))
        await sleep(hold * 1000)
      }
    } finally {
      await service.stop(KEY)
      const rows = (await execDocker(["ps", "-a", "--filter", "label=gora.mobile-project", "--format", "{{.Names}}"])).stdout.trim()
      expect(rows).not.toContain("gora-mdev-")
    }
  }, 1_800_000)
})
