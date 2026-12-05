import { describe, expect, it } from "vitest"
import type { StudioProviderId, StudioProviderStatus } from "../../../../shared/studio"
import { buildAgentToolsetsOverview, type OverviewProbes } from "../overview"
import { createAgentToolsets } from "../policy"

const status = (id: StudioProviderId, over: Partial<StudioProviderStatus> = {}): StudioProviderStatus => ({
  id, connected: false, keySource: null, reusedFrom: null, keyTail: null, lastError: null, ...over,
})

async function overviewFor(providers: StudioProviderStatus[]) {
  const memory = new Map<string, string>()
  const toolsets = createAgentToolsets({
    kv: { get: (key) => memory.get(key) ?? null, set: (key, value) => { memory.set(key, value) } },
    mcp: { read: async () => ({ scope: "global", projects: [], auth: "shared" }), write: async () => {} },
  })
  const probes: OverviewProbes = { providers: async () => providers, ffmpeg: () => true, blender: () => false, builtinServers: () => [], agentSpend: () => ({ usd: 0, includesEstimates: false }) }
  const overview = await buildAgentToolsetsOverview(toolsets, probes)
  const set = (id: string) => overview.sets.find((entry) => entry.id === id)!
  return { overview, set }
}

describe("agent toolsets overview: audio sets", () => {
  it("both sets are unavailable with no provider, and the defaults carry the four audio keys", async () => {
    const { overview, set } = await overviewFor([])
    expect(set("studio-audio")).toMatchObject({ available: false, unavailableReason: "no-provider" })
    expect(set("studio-transcribe")).toMatchObject({ available: false, unavailableReason: "no-provider" })
    expect(overview.defaults).toEqual({ image: null, video: null, speech: null, music: null, sfx: null, transcribe: null })
  })

  it("a cloud provider with a key that makes audio opens both sets", async () => {
    const { set } = await overviewFor([status("fal", { connected: true, keySource: "studio" })])
    expect(set("studio-audio").available).toBe(true)
    expect(set("studio-transcribe").available).toBe(true)
    expect(set("studio-image").available).toBe(true)
  })

  it("a local engine counts while it is ready, starting or stopped (it starts on demand), not while absent, failed or offline", async () => {
    for (const state of ["ready", "stopped", "starting"] as const) {
      const { set } = await overviewFor([status("local-server", { connected: state !== "stopped", engine: { target: "server", state, online: null } })])
      expect(set("studio-audio").available, state).toBe(true)
      expect(set("studio-transcribe").available, state).toBe(true)
    }
    for (const state of ["absent", "unavailable", "installing", "error", "offline"] as const) {
      const { set } = await overviewFor([status("local-server", { connected: false, engine: { target: "server", state, online: null } })])
      expect(set("studio-audio").available, state).toBe(false)
      expect(set("studio-transcribe").available, state).toBe(false)
    }
  })

  it("a cloud provider without a key stays out, and a local provider without engine data falls back to connected", async () => {
    expect((await overviewFor([status("fal")])).set("studio-audio").available).toBe(false)
    expect((await overviewFor([status("local-mac", { connected: true })])).set("studio-transcribe").available).toBe(true)
  })
})
