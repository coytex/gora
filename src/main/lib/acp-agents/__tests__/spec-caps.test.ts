/**
 * The capability record and the registry, against the real `initialize` / `session/new` answers of the four
 * agents (fixtures/real-handshakes.json: each binary was installed in a throwaway container and asked, no account).
 */
import { describe, expect, it } from "vitest"
import { mapGoraMode, parseAcpCaps, sessionModeChoices, sessionModelChoices, withSessionCaps } from "../../../../shared/acp-agent-spec"
import { filterMcpServers, canLoadSession, canTakeImages } from "../capabilities"
import { ACP_SPECS, getAcpAgentSpec, installRecipeFor, isSpecAgentProviderId, specForProvider } from "../specs"
import real from "./fixtures/real-handshakes.json"

describe("the capability record of the real agents", () => {
  it("OpenCode: loads sessions, takes images, has plan and build as a `mode` config option, lists models in the session", () => {
    const caps = withSessionCaps(parseAcpCaps(real.opencode.initialize), real.opencode.sessionNew)
    expect(caps).toMatchObject({ loadSession: true, image: true, audio: false, mcpHttp: true, mcpSse: true, version: "1.19.6", agentName: "OpenCode", modeVia: "config-option", modeOptionId: "mode" })
    expect(caps.modes).toEqual(["build", "plan"])
    expect(caps.authMethods).toEqual(["opencode-login"])
    expect(caps.models.length).toBeGreaterThan(5)
    expect(caps.defaultModelId).toBe("opencode/big-pickle")
  })

  it("Qwen Code: asks for sign-in before a session, takes audio too", () => {
    const caps = parseAcpCaps(real.qwen.initialize)
    expect(caps).toMatchObject({ loadSession: true, image: true, audio: true, embeddedContext: true, mcpHttp: true, mcpSse: true, version: "0.29.0", agentName: "Qwen Code" })
    expect(caps.authMethods).toEqual(["openai"])
    expect(real.qwen.sessionNew.code).toBe(-32000)
  })

  it("Antigravity: loadSession arrives under both spellings, no audio, four sign-in methods, http MCP is not advertised", () => {
    const caps = parseAcpCaps(real.agy.initialize)
    expect(caps).toMatchObject({ loadSession: true, image: true, audio: false, mcpHttp: false, mcpSse: false, version: "1.5.19" })
    expect(caps.authMethods).toEqual(["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"])
  })

  it("Grok: lists its models with their reasoning levels in `initialize`", () => {
    const caps = parseAcpCaps(real.grok.initialize)
    expect(caps).toMatchObject({ loadSession: true, image: true, audio: false, mcpHttp: true, mcpSse: true, version: "1.0.92", defaultModelId: "grok-4.6" })
    expect(caps.models.map((m) => m.id)).toEqual(["grok-4.6", "grok-4.5"])
    expect(caps.models[0]!.reasoning).toEqual({ levels: ["low", "medium", "high", "xhigh"], defaultLevel: "high", ultra: null })
  })

  it("an empty or missing answer reads as «nothing supported», and the adapter still sends what it always did", () => {
    const caps = parseAcpCaps(undefined)
    expect(caps).toMatchObject({ loadSession: false, image: false, mcpHttp: false, models: [], authMethods: [] })
    expect(canLoadSession(null)).toBe(true)
    expect(canTakeImages(null)).toBe(true)
    expect(canLoadSession(caps)).toBe(false)
    expect(canTakeImages(caps)).toBe(false)
  })
})

describe("MCP servers a session may be given", () => {
  const stdio = { name: "gora", command: "node", args: [] }
  const http = { name: "remote", type: "http", url: "https://x" }
  const sse = { name: "legacy", type: "sse", url: "https://y" }
  it("keeps stdio always, http and sse only when advertised, everything when the agent is unknown", () => {
    expect(filterMcpServers([stdio, http, sse], null)).toHaveLength(3)
    expect(filterMcpServers([stdio, http, sse], parseAcpCaps(real.agy.initialize)).map((s) => s.name)).toEqual(["gora"])
    expect(filterMcpServers([stdio, http, sse], parseAcpCaps(real.grok.initialize)).map((s) => s.name)).toEqual(["gora", "remote", "legacy"])
    expect(filterMcpServers([stdio, http, sse], { ...parseAcpCaps(real.grok.initialize), mcpSse: false }).map((s) => s.name)).toEqual(["gora", "remote"])
  })
})

describe("Gora's plan / agent mode onto the agent's modes", () => {
  it("OpenCode's `mode` config option: plan → plan, agent → build", () => {
    const found = sessionModeChoices(real.opencode.sessionNew)
    expect(found.via).toBe("config-option")
    expect(mapGoraMode("plan", found.choices, getAcpAgentSpec("opencode")!.modes)?.id).toBe("plan")
    expect(mapGoraMode("agent", found.choices, getAcpAgentSpec("opencode")!.modes)?.id).toBe("build")
  })

  it("Antigravity's session modes (default / accept-edits / plan): the working mode is never the plan one", () => {
    const choices = ["default", "accept-edits", "plan"].map((id) => ({ id, name: id, description: "" }))
    const spec = getAcpAgentSpec("antigravity")!
    expect(mapGoraMode("plan", choices, spec.modes)?.id).toBe("plan")
    expect(mapGoraMode("agent", choices, spec.modes)?.id).toBe("default")
    expect(sessionModeChoices({ modes: { currentModeId: "default", availableModes: choices } }).via).toBe("mode")
  })

  it("the default plan patterns take an ask mode but not one that only contains the letters, like task", () => {
    const mode = (id: string) => ({ id, name: id, description: "" })
    expect(mapGoraMode("plan", [mode("code"), mode("ask")], undefined)?.id).toBe("ask")
    expect(mapGoraMode("plan", [mode("code"), mode("task")], undefined)).toBeNull()
  })

  it("an agent with no matching mode maps to nothing (the permission policy holds plan mode then)", () => {
    const choices = [{ id: "yolo", name: "yolo", description: "" }]
    expect(mapGoraMode("plan", choices, undefined)).toBeNull()
    expect(mapGoraMode("plan", [], undefined)).toBeNull()
  })

  it("the model choices come from `models` or the model config option", () => {
    expect(sessionModelChoices(real.opencode.sessionNew).models.some((m) => m.id === "opencode/big-pickle")).toBe(true)
    expect(sessionModelChoices({ models: { currentModelId: "a", availableModels: [{ modelId: "a", name: "A" }] } })).toEqual({ current: "a", models: [{ id: "a", name: "A" }] })
  })
})

describe("the registry", () => {
  it("has the four agents with stable ids; OpenCode and Qwen keep their provider ids, the others are acp:<id>", () => {
    expect(ACP_SPECS.map((s) => s.providerId)).toEqual(["opencode", "qwen", "acp:antigravity", "acp:grok"])
    expect(isSpecAgentProviderId("acp:grok")).toBe(true)
    expect(isSpecAgentProviderId("opencode")).toBe(false)
    expect(isSpecAgentProviderId("acp:my-own")).toBe(false)
    expect(specForProvider("acp:antigravity")?.id).toBe("antigravity")
    expect(specForProvider("kimi")).toBeNull()
  })

  it("pins every install to an exact version and carries a hash for every file that is downloaded", () => {
    for (const spec of ACP_SPECS) {
      expect(spec.hint.length).toBeGreaterThan(40)
      expect(spec.install.length).toBeGreaterThan(0)
      for (const recipe of spec.install) {
        expect(recipe.version).toMatch(/^\d+\.\d+\.\d+$/)
        if (recipe.kind === "npm") expect(recipe.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/)
        else {
          expect(Object.keys(recipe.files)).toEqual(expect.arrayContaining(["linux-x64"]))
          for (const file of Object.values(recipe.files)) {
            expect(file.url).toMatch(/^https:\/\//)
            const hashes = [file.hash, file.binaryHash].filter(Boolean) as Array<{ algo: string; value: string }>
            expect(hashes.length).toBeGreaterThan(0)
            for (const hash of hashes) expect(hash.value).toMatch(hash.algo === "sha256" ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{128}$/)
          }
        }
      }
    }
  })

  it("the launch commands are the ones the real binaries answered ACP on", () => {
    expect(getAcpAgentSpec("opencode")!.launch).toMatchObject({ bin: "opencode", args: ["acp"] })
    expect(getAcpAgentSpec("qwen")!.launch).toMatchObject({ bin: "qwen", args: ["--acp"] })
    expect(getAcpAgentSpec("antigravity")!.launch).toMatchObject({ bin: "agy", args: ["acp"] })
    expect(getAcpAgentSpec("grok")!.launch).toMatchObject({ bin: "grok", args: ["--no-auto-update", "agent", "stdio"] })
  })

  it("a download is installable only on a platform with a pinned file; an npm package everywhere", () => {
    expect(installRecipeFor(getAcpAgentSpec("grok")!, "linux-x64")?.version).toBe("1.0.92")
    expect(installRecipeFor(getAcpAgentSpec("grok")!, "win32-x64")).toBeNull()
    expect(installRecipeFor(getAcpAgentSpec("opencode")!, "win32-x64")?.kind).toBe("npm")
  })
})
