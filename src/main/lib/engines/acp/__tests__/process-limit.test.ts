/** A heavy agent's cached processes are capped by its spec: the oldest idle ones close, a running one never does. */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

const agentDir = mkdtempSync(join(tmpdir(), "gora-acp-limit-"))
const active = new Set<string>()
vi.mock("../../../runs/registry", async (orig) => ({ ...(await orig<object>()), getRunRegistry: () => ({ isActive: (id: string) => active.has(id) }) }))
vi.mock("../../../runs/cancel-intent", () => ({ markCancelIntent: () => undefined }))
vi.mock("../definitions", async (orig) => ({
  ...(await orig<object>()),
  resolveAcpLaunch: async () => ({ command: process.execPath, args: [resolve(import.meta.dirname, "fixtures/fake-acp-agent.mjs")], env: { ...process.env, FAKE_ACP_DIR: agentDir } as Record<string, string>, mcpServers: [], fingerprint: "fp" }),
}))
vi.mock("../../../acp-agents/capabilities", async (orig) => ({ ...(await orig<object>()), readAcpCaps: () => null, recordInitialize: () => ({}), recordSession: () => null, recordAuthRequired: () => undefined }))

import { cleanupSubChatProvider, getCachedSubChatProvider, getOrCreateSubChatProvider } from "../provider"

const ids: string[] = []
const start = (engine: string, id: string) => {
  ids.push(id)
  return getOrCreateSubChatProvider(id, { engine: engine as never, cwd: agentDir, model: "", secrets: {} as never, sessionName: id }, undefined)
}
afterEach(async () => { active.clear(); await Promise.all(ids.splice(0).map((id) => cleanupSubChatProvider(id))) })
afterAll(() => rmSync(agentDir, { recursive: true, force: true }))

describe("process limit of a registry agent", () => {
  it("Antigravity keeps two cached processes: a third closes the oldest idle one", async () => {
    await start("acp:antigravity", "a1")
    await start("acp:antigravity", "a2")
    expect(getCachedSubChatProvider("a1")).not.toBeNull()
    await start("acp:antigravity", "a3")
    expect(getCachedSubChatProvider("a1")).toBeNull()
    expect(getCachedSubChatProvider("a2")).not.toBeNull()
    expect(getCachedSubChatProvider("a3")).not.toBeNull()
  })

  it("a process whose sub-chat is running a turn is never closed, even over the limit", async () => {
    await start("acp:antigravity", "b1")
    await start("acp:antigravity", "b2")
    active.add("b1")
    active.add("b2")
    await start("acp:antigravity", "b3")
    expect(["b1", "b2", "b3"].map((id) => getCachedSubChatProvider(id) !== null)).toEqual([true, true, true])
  })

  it("another engine's processes are not counted, and an agent without a limit has none", async () => {
    await start("acp:antigravity", "c1")
    await start("acp:antigravity", "c2")
    await start("acp:custom-agent", "d1")
    await start("acp:custom-agent", "d2")
    await start("acp:custom-agent", "d3")
    expect(["c1", "c2", "d1", "d2", "d3"].map((id) => getCachedSubChatProvider(id) !== null)).toEqual([true, true, true, true, true])
  })
})
