/**
 * Smoke test against the REAL rootless agent Docker (the production runtime), run on the server as the `gora` user:
 *
 *   GORA_MOBILE_SMOKE=1 DOCKER_HOST=unix:///srv/gora/profile/docker/docker.sock GORA_MOBILE_SMOKE_DIR=/srv/gora/staging/mp-smoke \
 *     GORA_AGENT_DOCKER_ADDR=172.21.0.1 GORA_AGENT_DOCKER_PORTS=20000-20999 node scripts/test.mjs <this file>
 *
 * It checks what the fake Docker cannot: the daemon check (rootless), the isolated network, the read-only start line, the image
 * label, and that a device that cannot boot (no KVM for `gora` until the owner allows it) is reported as NO_KVM with its container
 * REMOVED again. With KVM allowed it must reach `ready` and stream with its token.
 */
import { mkdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { execDocker } from "../../local-models/docker"
import { ENTRY_PY, INDEX_HTML } from "../assets"
import { createMobileService, defaultRamAvailable, defaultWriteEntryFiles } from "../service"

const RUN = process.env.GORA_MOBILE_SMOKE === "1"
const base = process.env.GORA_MOBILE_SMOKE_DIR ?? "/tmp/mp-smoke"
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe.skipIf(!RUN)("mobile preview, rootless agent Docker", () => {
  it("starts under the rootless daemon and cleans up a device that cannot boot", async () => {
    await rm(base, { recursive: true, force: true })
    await mkdir(base, { recursive: true })
    const service = createMobileService({
      exec: execDocker,
      env: { ...process.env, GORA_MOBILE_MIN_FREE_GB: "2" },
      profileDir: base,
      now: Date.now,
      sleep,
      ramAvailable: defaultRamAvailable,
      slots: { acquire: () => ({ granted: true, id: "smoke", position: null }), poll: () => ({ granted: true, id: "smoke", position: null }), release: () => undefined, renew: () => undefined },
      pathExists: async (path) => stat(path).then(() => true, () => false),
      writeEntryFiles: (dir) => defaultWriteEntryFiles(dir, { entry: ENTRY_PY, page: INDEX_HTML }),
      pollMs: 1000,
    })
    try {
      const started = await service.start("smoke-rootless", { profile: "phone" })
      expect(started.port).toBeGreaterThan(20000)
      const inspected = (await execDocker(["inspect", "--format", "{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.NetworkMode}} {{.HostConfig.Memory}}", (await execDocker(["ps", "-a", "--filter", "label=gora.mobile-project=smoke-rootless", "--format", "{{.Names}}"])).stdout.trim()])).stdout.trim()
      expect(inspected).toBe("true gora-mobile 6442450944")
      const done = await service.waitReady("smoke-rootless", 120_000)
      if (done.phase === "ready") {
        const page = await fetch(`http://${process.env.GORA_AGENT_DOCKER_ADDR}:${done.port}/?token=${done.streamToken}`)
        expect(page.status).toBe(200)
        console.log("SMOKE ready (KVM available to the rootless daemon)")
      } else {
        expect(done.phase).toBe("failed")
        expect(done.error?.code).toBe("NO_KVM")
        // the failed device's container is gone and no longer counts
        await sleep(1500)
        const rows = (await execDocker(["ps", "-a", "--filter", "label=gora.mobile-project=smoke-rootless", "--format", "{{.Names}}"])).stdout.trim()
        expect(rows).toBe("")
        expect(service.status("smoke-rootless").limits.running).toBe(0)
        console.log("SMOKE failed as NO_KVM, container removed")
      }
    } finally {
      await service.stop("smoke-rootless")
    }
  }, 240_000)
})
