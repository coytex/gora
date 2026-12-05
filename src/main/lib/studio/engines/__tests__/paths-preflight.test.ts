import { mkdir, symlink } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { assertMountsInside, engineSubpath, guardEnginesRoot, isForbiddenPath, modelFolder } from "../paths"
import { checkDockerGate, checkPreflight, PreflightFailure } from "../preflight"
import { DOCKER_ENV, GiB, tempProfile } from "./fakes"

let profile: Awaited<ReturnType<typeof tempProfile>>
beforeEach(async () => { profile = await tempProfile() })
afterEach(async () => { await profile.cleanup() })

describe("path guard", () => {
  it("creates the engines root under the profile", async () => {
    const root = await guardEnginesRoot(profile.dir)
    expect(root.endsWith("studio-engines")).toBe(true)
  })

  it("refuses a root that a symlink leads out of the profile, and forbidden model folders", async () => {
    await mkdir(join(profile.dir, "outside"))
    const other = await tempProfile()
    try {
      await symlink(other.dir, join(profile.dir, "studio-engines"))
      await expect(guardEnginesRoot(profile.dir)).rejects.toMatchObject({ code: "engine-unavailable" })
    } finally { await other.cleanup() }
    await expect(guardEnginesRoot("/srv/models/profile")).rejects.toMatchObject({ code: "engine-unavailable" })
    await expect(guardEnginesRoot(profile.dir, profile.dir)).rejects.toMatchObject({ code: "engine-unavailable" })
  })

  it("keeps every engine path inside its folder and never /srv/models", () => {
    expect(engineSubpath("/p/studio-engines", "speaches", "hf")).toBe("/p/studio-engines/speaches/hf")
    expect(() => engineSubpath("/p/studio-engines", "speaches", "..", "sdcpp")).toThrow()
    expect(() => engineSubpath("/p/studio-engines", "../x")).toThrow()
    expect(isForbiddenPath("/srv/models")).toBe(true)
    expect(isForbiddenPath("/srv/models/a")).toBe(true)
    expect(isForbiddenPath("/srv/gora/profile")).toBe(false)
    expect(() => assertMountsInside("/p/studio-engines", ["/srv/models/x"])).toThrow()
    expect(() => assertMountsInside("/p/studio-engines", ["/p/studio-engines"])).toThrow()
    expect(modelFolder("org/name")).toBe("org--name")
    expect(() => modelFolder("../x")).toThrow()
  })
})

const host = { ramAvailableBytes: 80 * GiB, diskFreeBytes: 2000 * GiB, diskUsedBytes: 0, diskBudgetBytes: 60 * GiB }
const reason = (fn: () => void): string | null => { try { fn(); return null } catch (e) { return e instanceof PreflightFailure ? e.reasonKey : "other" } }

describe("preflight", () => {
  it("passes with room", () => {
    expect(reason(() => checkPreflight({ host, memoryBytes: 8 * GiB, addBytes: 5 * GiB }))).toBeNull()
  })

  it("refuses when RAM minus the cap would leave less than 16 GB", () => {
    expect(reason(() => checkPreflight({ host: { ...host, ramAvailableBytes: 23 * GiB }, memoryBytes: 8 * GiB, addBytes: 1 }))).toBe("studio.engines.preflight.noRam")
    expect(reason(() => checkPreflight({ host: { ...host, ramAvailableBytes: 24 * GiB }, memoryBytes: 8 * GiB, addBytes: 1 }))).toBeNull()
  })

  it("refuses when the disk would keep less than 50 GB free", () => {
    expect(reason(() => checkPreflight({ host: { ...host, diskFreeBytes: 54 * GiB }, memoryBytes: 0, addBytes: 5 * GiB }))).toBe("studio.engines.preflight.noDisk")
  })

  it("refuses over the engine disk budget", () => {
    expect(reason(() => checkPreflight({ host: { ...host, diskUsedBytes: 58 * GiB }, memoryBytes: 0, addBytes: 5 * GiB }))).toBe("studio.engines.preflight.overBudget")
  })

  it("needs the agent Docker gate", () => {
    expect(reason(() => checkDockerGate({}))).toBe("studio.engines.preflight.noDocker")
    expect(reason(() => checkDockerGate({ ...DOCKER_ENV, GORA_AGENT_DOCKER_ADDR: "" }))).toBe("studio.engines.preflight.noDocker")
    expect(reason(() => checkDockerGate(DOCKER_ENV))).toBeNull()
  })
})
