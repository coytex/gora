import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const kvStore = new Map<string, string>()
vi.mock("../../../db/kv", () => ({ kv: { get: (k: string) => kvStore.get(k) ?? null, set: (k: string, v: string) => void kvStore.set(k, v) } }))

import { createHeadlessContext, type Context } from "../.."
import { configureUpdates } from "../../../updates/service"
import { generateReleaseKey } from "../../../updates/signing"
import { publishRelease } from "../../../updates/store"
import { createServerRouter } from "../../../../../server/router"
import type { DeviceRole } from "../../../../../shared/device-roles"

const router = createServerRouter({ registry: { roleOf: () => null } as never, health: () => ({}) as never, events: {} as never }) as never as { createCaller: (c: Context) => any }
const ctx = (role: DeviceRole): Context => ({ ...createHeadlessContext("test"), identity: { kind: "device", deviceId: "d" }, deviceRole: () => role })
const none: DeviceRole = { preset: "custom", permissions: { areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", personal: "none", team: "none", settings: "none", devices: "none", mac: "none", vault: "none" }, fileScope: "projects" } }
const settingsFull: DeviceRole = { preset: "custom", permissions: { ...none.permissions!, areas: { ...none.permissions!.areas, settings: "full" } } }

describe("updates procedures", () => {
  let dir: string
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gora-updrt-"))
    const k = generateReleaseKey(join(dir, "k"))
    writeFileSync(join(dir, "a"), "bytes")
    await publishRelease({ root: join(dir, "r"), product: "android-arm64", channel: "stable", version: "2.0.0", build: 5, minServerVersion: "0.0.114", artifactPath: join(dir, "a"), artifactName: "g.apk", notes: { ru: "", en: "" }, privateKeyPem: readFileSync(k.privatePath, "utf8") })
    configureUpdates({ root: join(dir, "r"), serverVersion: "0.0.114", publicKeys: [k.publicKey] })
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it("latest is open to a role with no areas; admin procedures are not", async () => {
    const caller = router.createCaller(ctx(none))
    const answer = await caller.updates.latest({ product: "android-arm64", currentVersion: "1.9.0", currentBuild: 1 })
    expect(answer.status).toBe("available")
    expect(JSON.parse(answer.release.manifestText).build).toBe(5)
    await expect(caller.updates.list()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(caller.updates.channel()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(caller.updates.latest({ product: "ios" })).rejects.toBeTruthy()
  })
  it("setChannel stays with the owner even when a custom role has settings at full", async () => {
    await expect(router.createCaller(ctx(settingsFull)).updates.setChannel({ channel: "beta" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect((await router.createCaller(ctx(settingsFull)).updates.list()).releases).toHaveLength(1)
    const owner = router.createCaller(ctx({ preset: "owner" }))
    await owner.updates.setChannel({ channel: "beta" })
    expect((await owner.updates.channel()).channel).toBe("beta")
    expect((await owner.updates.latest({ product: "android-arm64" })).status).toBe("none")
    await owner.updates.setChannel({ channel: "stable" })
  })
})
