import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ root: "" }))
vi.mock("../../mobile-preview/ios", async (importOriginal) => ({ ...(await importOriginal<typeof import("../ios")>()), iosAvailable: () => false }))
vi.mock("../../preview-version", () => ({ chatVersionTarget: () => ({ projectId: "p1", projectPath: state.root, worktreePath: null }) }))

import { mobileToolsOfferedForChat, resetMobilePreviewForTests } from "../index"
import { resetMobileDetectCacheForTests } from "../project-detect"

const saved = { ...process.env }
beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), "gora-mobile-gate-"))
  process.env.DOCKER_HOST = "unix:///dev/null"
  process.env.GORA_AGENT_DOCKER_ADDR = "172.21.0.1"
  delete process.env.GORA_MOBILE_DISABLED
  resetMobileDetectCacheForTests()
  resetMobilePreviewForTests()
})
afterEach(() => { process.env = { ...saved }; rmSync(state.root, { recursive: true, force: true }) })

describe("mobileToolsOfferedForChat", () => {
  it("a web project gets nothing, a mobile project gets the tools", () => {
    writeFileSync(join(state.root, "package.json"), JSON.stringify({ dependencies: { next: "1" } }))
    expect(mobileToolsOfferedForChat("c")).toBe(false)
    resetMobileDetectCacheForTests()
    writeFileSync(join(state.root, "package.json"), JSON.stringify({ dependencies: { expo: "1" } }))
    expect(mobileToolsOfferedForChat("c")).toBe(true)
  })
  it("no chat id, or no agent Docker, means none", () => {
    mkdirSync(join(state.root, "android"))
    writeFileSync(join(state.root, "android", "build.gradle"), "")
    expect(mobileToolsOfferedForChat(undefined)).toBe(false)
    delete process.env.DOCKER_HOST
    expect(mobileToolsOfferedForChat("c")).toBe(false)
  })
})
