import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { desktopRouteManifest } from "../index"
import { parseRuntimeTarget, RuntimeTargetStore } from "../store"
import { readInstallerConfig } from "../../lib/server-installer"
import { UNSET_IMAGE_REF } from "../../../shared/server-installer"

describe("serverInstaller.* routes", () => {
  it("every procedure runs on the desktop, whatever the runtime target", () => {
    const manifest = desktopRouteManifest()
    const own = Object.entries(manifest).filter(([path]) => path.startsWith("serverInstaller."))
    expect(own.length).toBeGreaterThan(15)
    for (const [path, cls] of own) expect(cls, path).toBe("desktop-local")
    expect(manifest["serverInstaller.authorize"]).toBe("desktop-local")
    expect(manifest["serverInstaller.connectOwner"]).toBe("desktop-local")
  })
})

describe("installer configuration", () => {
  it("has no image until the public registry exists, and reads the three sources from the environment", () => {
    expect(readInstallerConfig({}).image.ref).toBe(UNSET_IMAGE_REF)
    expect(readInstallerConfig({ GORA_SERVER_IMAGE: "ghcr.io/x/gora-server:1@sha256:abc" }).image).toEqual({ kind: "registry", ref: "ghcr.io/x/gora-server:1@sha256:abc", digest: "sha256:abc" })
    expect(readInstallerConfig({ GORA_SERVER_IMAGE: "gora-server:local", GORA_SERVER_IMAGE_TAR: "/tmp/i.tar" }).image).toMatchObject({ kind: "local-tar", tarPath: "/tmp/i.tar" })
    expect(readInstallerConfig({ GORA_ENROLL_PUBKEY: "ssh-ed25519 AAAA x" }).enrollPublicKey).toBe("ssh-ed25519 AAAA x")
    expect(readInstallerConfig({}).enrollPublicKey).toBeNull()
  })
})

describe("Gora's own known_hosts in the runtime target", () => {
  const base = { kind: "server", serverId: "s", profileId: "p", deviceId: "d", baseUrl: "http://127.0.0.1:4820", protocolVersion: 1, sshHost: "h" }
  it("is parsed, and absent for targets that never had one", () => {
    expect(parseRuntimeTarget({ ...base, sshKnownHostsFile: "/data/known_hosts/x" })).toMatchObject({ sshKnownHostsFile: "/data/known_hosts/x" })
    expect(parseRuntimeTarget(base)).not.toHaveProperty("sshKnownHostsFile")
    expect(parseRuntimeTarget({ ...base, sshKnownHostsFile: 5 })).not.toHaveProperty("sshKnownHostsFile")
  })
})
