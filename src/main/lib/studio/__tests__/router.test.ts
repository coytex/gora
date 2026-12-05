/** The `studio` router: validation of every input, the owner guard, error codes for the client, and nothing for agents. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../shared/agent-scopes"
import { DEVICE_PROCEDURE_AREAS } from "../../../../shared/device-role-map"
import { AGENT_TOOLSETS_PROCEDURES, STUDIO_AGENT_REQUEST_PROCEDURES } from "../../../../shared/agent-toolsets"
import { STUDIO_PROCEDURES } from "../../../../shared/studio"
import { STUDIO_CUSTOM_PROVIDER_PROCEDURES } from "../../../../shared/studio-custom-providers"

const service = vi.hoisted(() => ({
  providers: vi.fn(async () => []), setKey: vi.fn(), clearKey: vi.fn(), testKey: vi.fn(), catalog: vi.fn(), addInput: vi.fn(), generate: vi.fn(),
  list: vi.fn(), get: vi.fn(), cancel: vi.fn(), remove: vi.fn(), setFavorite: vi.fn(), spend: vi.fn(),
  addAudioInput: vi.fn(), engines: vi.fn(), engineInstall: vi.fn(), engineCancelInstall: vi.fn(), engineRemove: vi.fn(), engineInstallModel: vi.fn(),
  engineRemoveModel: vi.fn(), engineStart: vi.fn(), engineStop: vi.fn(), engineSetLimits: vi.fn(),
  engineHfInspect: vi.fn(), engineHfPlan: vi.fn(), engineHfInstall: vi.fn(), engineHfTokenStatus: vi.fn(), engineHfTokenSet: vi.fn(), engineHfTokenClear: vi.fn(),
}))
const custom = vi.hoisted(() => ({
  list: vi.fn(async () => []), detail: vi.fn(), validate: vi.fn(), add: vi.fn(), update: vi.fn(), approve: vi.fn(), decline: vi.fn(), remove: vi.fn(),
  setKey: vi.fn(), clearKey: vi.fn(), confirmPrices: vi.fn(), setEnabled: vi.fn(), test: vi.fn(),
}))
vi.mock("../index", () => ({ getStudio: () => service, getCustomProviders: () => custom }))
const agentApi = vi.hoisted(() => ({ request: vi.fn(), approve: vi.fn(), decline: vi.fn() }))
vi.mock("../../agent-toolsets/studio-wiring", () => ({ getStudioAgent: () => agentApi }))

import { StudioFailure } from "../errors"
import { studioRouter } from "../../trpc/routers/studio"
import { agentToolsetsRouter } from "../../trpc/routers/agent-toolsets"
import { AgentRequestError } from "../agent"

const owner = () => studioRouter.createCaller({ identity: { kind: "internal", source: "test" }, getWindow: () => null } as never)
const agent = () => studioRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: [] }, getWindow: () => null } as never)
const valid = { provider: "openrouter", model: "vendor/image-1", kind: "image", prompt: "a fox" } as const

beforeEach(() => vi.clearAllMocks())

describe("studio router: contract", () => {
  it("implements exactly the procedures of the contract", () => {
    expect(Object.keys(studioRouter._def.procedures).sort()).toEqual([...STUDIO_PROCEDURES, ...STUDIO_AGENT_REQUEST_PROCEDURES, ...STUDIO_CUSTOM_PROVIDER_PROCEDURES, "uploadAudioInput"].sort())
  })

  it("has a role-map entry per procedure; writes and key handling are the owner's alone", () => {
    for (const name of [...STUDIO_PROCEDURES, ...STUDIO_AGENT_REQUEST_PROCEDURES, ...STUDIO_CUSTOM_PROVIDER_PROCEDURES]) expect(DEVICE_PROCEDURE_AREAS[`studio.${name}`], name).toBeDefined()
    // Custom providers hold prompts, prices and keys: every procedure is the owner's, reads included.
    for (const name of STUDIO_CUSTOM_PROVIDER_PROCEDURES) expect(DEVICE_PROCEDURE_AREAS[`studio.${name}`], name).toMatchObject({ ownerOnly: true })
    for (const name of AGENT_TOOLSETS_PROCEDURES) expect(DEVICE_PROCEDURE_AREAS[`agentToolsets.${name}`], name).toBeDefined()
    for (const name of ["setKey", "clearKey", "testKey", "generate", "addInput", "cancel", "remove", "setFavorite"]) {
      expect(DEVICE_PROCEDURE_AREAS[`studio.${name}`], name).toMatchObject({ access: "write", ownerOnly: true })
    }
    for (const name of ["providers", "catalog", "list", "get", "spend"]) expect(DEVICE_PROCEDURE_AREAS[`studio.${name}`], name).toMatchObject({ access: "read" })
  })

  it("is outside every agent token scope, and refuses an agent identity in the router itself", async () => {
    expect(STUDIO_PROCEDURES.filter((name) => isProcedureAllowedForScopes(`studio.${name}`, Object.keys(AGENT_SCOPES)))).toEqual([])
    await expect(agent().providers()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().generate(valid as never)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().setKey({ provider: "fal", key: "abcdefghijkl" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(service.generate).not.toHaveBeenCalled()
  })
})

describe("studio router: input validation", () => {
  it("rejects a malformed generate request without reaching the service", async () => {
    const bad: Record<string, unknown>[] = [
      { ...valid, provider: "google" }, { ...valid, kind: "sound" }, { ...valid, prompt: "   " }, { ...valid, prompt: "x".repeat(8001) }, { ...valid, model: "" },
      { ...valid, count: 5 }, { ...valid, count: 0 }, { ...valid, duration: 61 }, { ...valid, duration: 1.5 }, { ...valid, seed: -1 },
      { ...valid, inputAssetIds: Array(9).fill("a") }, { ...valid, extra: "field" }, { ...valid, aspectRatio: "x".repeat(13) },
    ]
    for (const input of bad) await expect(owner().generate(input as never), JSON.stringify(input).slice(0, 80)).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(service.generate).not.toHaveBeenCalled()
  })

  it("passes a valid generate request with its defaults", async () => {
    service.generate.mockResolvedValue({ id: "g1" })
    await expect(owner().generate({ ...valid, aspectRatio: "16:9" } as never)).resolves.toEqual({ id: "g1" })
    expect(service.generate).toHaveBeenCalledWith({ ...valid, aspectRatio: "16:9", inputAssetIds: [], count: 1 })
  })

  it("validates keys, ids, list paging and reference pictures", async () => {
    await expect(owner().setKey({ provider: "fal", key: "short" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().setKey({ provider: "syntx" as never, key: "abcdefghijkl" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().clearKey({ provider: "google" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().get({ id: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().list({ limit: 101 })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().list({ before: -5 })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().catalog({ kind: "sound" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().addInput({ name: "a.gif", mime: "image/gif" as never, base64: "AAAA" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().addInput({ name: "", mime: "image/png", base64: "AAAA" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().setFavorite({ id: "g1", favorite: "yes" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(Object.values(service).filter((fn) => fn !== service.providers).every((fn) => fn.mock.calls.length === 0)).toBe(true)
  })

  it("trims the key and hands the contract's defaults to the service", async () => {
    service.setKey.mockResolvedValue({ id: "fal" })
    await owner().setKey({ provider: "fal", key: "  fal-id:fal-secret  " })
    expect(service.setKey).toHaveBeenCalledWith("fal", "fal-id:fal-secret")
    service.list.mockReturnValue({ items: [], nextBefore: null, active: false })
    await owner().list({})
    expect(service.list).toHaveBeenCalledWith({ kind: "all", favorites: false, limit: 40 })
  })
})

describe("studio router: results and errors", () => {
  it("gives a studio failure to the client with its code in data.reason", async () => {
    service.generate.mockRejectedValue(new StudioFailure("no-key", "There is no key"))
    const error = await owner().generate(valid as never).catch((e) => e)
    expect(error).toMatchObject({ code: "PRECONDITION_FAILED", message: "There is no key" })
    // The errorFormatter reads the allow-listed `reason` from the cause chain.
    expect((error.cause as { procedureErrorData: Record<string, unknown> }).procedureErrorData).toEqual({ reason: "no-key" })
    service.setKey.mockRejectedValue(new StudioFailure("unauthorized", "Invalid key"))
    expect(await owner().setKey({ provider: "fal", key: "abcdefghijkl" }).catch((e) => e)).toMatchObject({ code: "PRECONDITION_FAILED" })
    service.generate.mockRejectedValue(new StudioFailure("bad-request", "no 21:9"))
    expect(await owner().generate(valid as never).catch((e) => e)).toMatchObject({ code: "BAD_REQUEST" })
    service.generate.mockRejectedValue(new Error("disk on fire"))
    expect(await owner().generate(valid as never).catch((e) => e)).toMatchObject({ code: "INTERNAL_SERVER_ERROR" })
  })

  it("answers NOT_FOUND for a missing generation on cancel and favorite, null on get, and ok on remove", async () => {
    service.cancel.mockResolvedValue(null)
    service.setFavorite.mockReturnValue(null)
    service.get.mockReturnValue(null)
    await expect(owner().cancel({ id: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(owner().setFavorite({ id: "nope", favorite: true })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(owner().get({ id: "nope" })).resolves.toBeNull()
    await expect(owner().remove({ id: "nope" })).resolves.toEqual({ ok: true })
    expect(service.remove).toHaveBeenCalledWith("nope")
  })

  it("returns the generation a cancel and a favorite change produce", async () => {
    service.cancel.mockResolvedValue({ id: "g1", status: "canceled" })
    service.setFavorite.mockReturnValue({ id: "g1", favorite: true })
    await expect(owner().cancel({ id: "g1" })).resolves.toMatchObject({ status: "canceled" })
    await expect(owner().setFavorite({ id: "g1", favorite: true })).resolves.toMatchObject({ favorite: true })
  })

  it("passes testKey, catalog and spend through", async () => {
    service.testKey.mockResolvedValue({ ok: true })
    service.catalog.mockResolvedValue({ kind: "image", models: [], errors: [], fetchedAt: 1 })
    service.spend.mockReturnValue({ todayUsd: 0, monthUsd: 0, byProvider: [], includesEstimates: false })
    await expect(owner().testKey({ provider: "openai" })).resolves.toEqual({ ok: true })
    await owner().catalog({ kind: "video", refresh: true })
    expect(service.catalog).toHaveBeenCalledWith("video", true)
    await expect(owner().spend()).resolves.toMatchObject({ todayUsd: 0 })
  })
})

describe("studio router: the owner's answer to an agent's request", () => {
  it("is the owner's alone: an agent token gets nothing, and the service is never reached", async () => {
    await expect(agent().agentRequest({ id: "r1" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().approveAgentRequest({ id: "r1" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().declineAgentRequest({ id: "r1" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    const asAgentTools = agentToolsetsRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: [] }, getWindow: () => null } as never)
    await expect(asAgentTools.overview()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(asAgentTools.update({ guard: { approveAboveUsd: 0, monthlyCapUsd: 1000 } })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(agentApi.approve).not.toHaveBeenCalled()
    expect(STUDIO_AGENT_REQUEST_PROCEDURES.filter((name) => isProcedureAllowedForScopes(`studio.${name}`, Object.keys(AGENT_SCOPES)))).toEqual([])
    expect(AGENT_TOOLSETS_PROCEDURES.filter((name) => isProcedureAllowedForScopes(`agentToolsets.${name}`, Object.keys(AGENT_SCOPES)))).toEqual([])
    for (const name of ["approveAgentRequest", "declineAgentRequest"]) expect(DEVICE_PROCEDURE_AREAS[`studio.${name}`]).toMatchObject({ access: "write", ownerOnly: true })
    expect(DEVICE_PROCEDURE_AREAS["agentToolsets.update"]).toMatchObject({ access: "write", ownerOnly: true })
  })

  it("passes the answer through and gives the card a reason when the request cannot be approved", async () => {
    agentApi.request.mockReturnValue({ id: "r1", status: "awaiting" })
    await expect(owner().agentRequest({ id: "r1" })).resolves.toMatchObject({ status: "awaiting" })
    agentApi.approve.mockResolvedValue({ id: "r1", status: "approved" })
    await expect(owner().approveAgentRequest({ id: "r1" })).resolves.toMatchObject({ status: "approved" })
    agentApi.decline.mockReturnValue({ id: "r1", status: "declined" })
    await expect(owner().declineAgentRequest({ id: "r1" })).resolves.toMatchObject({ status: "declined" })
    agentApi.approve.mockRejectedValue(new AgentRequestError("cap", "limit reached"))
    await expect(owner().approveAgentRequest({ id: "r1" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "limit reached" })
    agentApi.approve.mockRejectedValue(new AgentRequestError("not-found", "No such request."))
    await expect(owner().approveAgentRequest({ id: "zz" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(owner().agentRequest({ id: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})

describe("studio router: sound, transcripts and engines", () => {
  const audio = { provider: "openai", model: "tts-1", kind: "audio", prompt: "Hello", voice: "alloy", speed: 1.5, format: "mp3" } as const

  it("passes the sound and transcript fields of a generate request through, and checks them", async () => {
    service.generate.mockResolvedValue({ id: "g1" })
    await owner().generate(audio as never)
    expect(service.generate).toHaveBeenCalledWith({ ...audio, inputAssetIds: [], count: 1 })
    await owner().generate({ provider: "openai", model: "whisper-1", kind: "transcript", inputAudioAssetId: "a1", timestamps: "words", diarize: true } as never)
    expect(service.generate).toHaveBeenLastCalledWith({ provider: "openai", model: "whisper-1", kind: "transcript", prompt: "", inputAudioAssetId: "a1", timestamps: "words", diarize: true, inputAssetIds: [], count: 1 })
    service.generate.mockClear()
    const bad: Record<string, unknown>[] = [
      { ...audio, speed: 3 }, { ...audio, format: "aac" }, { ...audio, instructions: "x".repeat(1001) }, { ...audio, lyrics: "x".repeat(4001) }, { ...audio, duration: 601 },
      { ...audio, timestamps: "chars" }, { ...audio, inputAudioAssetId: "a1" }, { provider: "openai", model: "whisper-1", kind: "transcript" },
      { provider: "openai", model: "whisper-1", kind: "transcript", inputAudioAssetId: "a1", duration: 5 }, { provider: "local-disk", model: "x", kind: "audio", prompt: "x" },
    ]
    for (const input of bad) await expect(owner().generate(input as never), JSON.stringify(input).slice(0, 90)).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(service.generate).not.toHaveBeenCalled()
  })

  it("lists and filters by kinds, and reads the audio kinds in the catalog", async () => {
    service.list.mockReturnValue({ items: [], nextBefore: null, active: false })
    await owner().list({ kinds: ["audio", "transcript"] })
    expect(service.list).toHaveBeenCalledWith({ kind: "all", kinds: ["audio", "transcript"], favorites: false, limit: 40 })
    await expect(owner().list({ kinds: ["sound"] as never })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    service.catalog.mockResolvedValue({ kind: "audio", models: [], errors: [], fetchedAt: 1 })
    await owner().catalog({ kind: "transcript" })
    expect(service.catalog).toHaveBeenCalledWith("transcript", undefined)
  })

  it("adds an audio input by asset id, with its failures coded for the client", async () => {
    service.addAudioInput.mockResolvedValue({ assetId: "a1", mime: "audio/mpeg", bytes: 10, durationSec: 5, hasVideo: false })
    await expect(owner().addAudioInput({ assetId: "a1" })).resolves.toMatchObject({ durationSec: 5 })
    expect(service.addAudioInput).toHaveBeenCalledWith("a1")
    await expect(owner().addAudioInput({ assetId: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().addAudioInput({ assetId: "a1", extra: 1 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" })
    for (const [code, trpc] of [["unsupported-media", "BAD_REQUEST"], ["input-too-long", "BAD_REQUEST"], ["too-large", "BAD_REQUEST"], ["engine-starting", "PRECONDITION_FAILED"]] as const) {
      service.addAudioInput.mockRejectedValueOnce(new StudioFailure(code, "no"))
      const error = await owner().addAudioInput({ assetId: "a1" }).catch((e) => e)
      expect(error, code).toMatchObject({ code: trpc })
      expect((error.cause as { procedureErrorData: Record<string, unknown> }).procedureErrorData).toEqual({ reason: code })
    }
  })

  it("delegates every engine procedure with its input", async () => {
    const o = owner()
    service.engines.mockResolvedValue({ specs: [], engines: [], host: {} })
    await expect(o.engines()).resolves.toMatchObject({ engines: [] })
    await o.engineInstall({ engineId: "speaches" })
    await o.engineCancelInstall({ engineId: "speaches" })
    await o.engineRemove({ engineId: "speaches", removeImage: true })
    await o.engineRemove({ engineId: "sdcpp" })
    await o.engineInstallModel({ engineId: "speaches", modelId: "m" })
    await o.engineRemoveModel({ engineId: "speaches", modelId: "m" })
    await o.engineStart({ engineId: "speaches" })
    await o.engineStop({ engineId: "speaches" })
    await o.engineSetLimits({ engineId: "speaches", threads: 4, idleStopSec: 0 })
    expect(service.engineInstall).toHaveBeenCalledWith("speaches")
    expect(service.engineCancelInstall).toHaveBeenCalledWith("speaches")
    expect(service.engineRemove).toHaveBeenNthCalledWith(1, "speaches", true)
    expect(service.engineRemove).toHaveBeenNthCalledWith(2, "sdcpp", false)
    expect(service.engineInstallModel).toHaveBeenCalledWith("speaches", "m")
    expect(service.engineRemoveModel).toHaveBeenCalledWith("speaches", "m")
    expect(service.engineStart).toHaveBeenCalledWith("speaches")
    expect(service.engineStop).toHaveBeenCalledWith("speaches")
    expect(service.engineSetLimits).toHaveBeenCalledWith({ engineId: "speaches", threads: 4, idleStopSec: 0 })
  })

  it("validates engine inputs before the service, and maps engine failures to their codes", async () => {
    const o = owner()
    await expect(o.engineSetLimits({ engineId: "e", threads: 99 })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(o.engineSetLimits({ engineId: "e", memoryBytes: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(o.engineInstall({} as never)).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(o.engineInstallModel({ engineId: "e" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(service.engineSetLimits).not.toHaveBeenCalled()
    for (const [code, trpc] of [["engine-unavailable", "SERVICE_UNAVAILABLE"], ["engine-out-of-memory", "SERVICE_UNAVAILABLE"], ["engine-not-installed", "PRECONDITION_FAILED"], ["engine-offline", "PRECONDITION_FAILED"], ["interrupted-local", "INTERNAL_SERVER_ERROR"]] as const) {
      service.engineStart.mockRejectedValueOnce(new StudioFailure(code, "x"))
      const error = await o.engineStart({ engineId: "e" }).catch((e) => e)
      expect(error, code).toMatchObject({ code: trpc })
      expect((error.cause as { procedureErrorData: Record<string, unknown> }).procedureErrorData).toEqual({ reason: code })
    }
    service.engines.mockRejectedValueOnce(new StudioFailure("engine-unavailable", "Local engines are not available"))
    await expect(o.engines()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: "Local engines are not available" })
  })

  it("delegates the add-from-Hugging-Face procedures and validates their inputs first", async () => {
    const o = owner()
    const sha = "a".repeat(40)
    const install = { engineId: "sdcpp", fitId: "sdcpp:flux2-klein", url: "https://huggingface.co/a/b", revision: sha, roles: { vae: [{ repo: "a/c", revision: "abcdef1", path: "x/vae.safetensors" }] } }
    service.engineHfInspect.mockResolvedValue({ repo: "a/b" })
    service.engineHfInstall.mockResolvedValue({ engineId: "sdcpp", modelId: "hf-x" })
    service.engineHfTokenStatus.mockResolvedValue({ set: false, tail: null })
    await expect(o.engineHfInspect({ url: "a/b" })).resolves.toEqual({ repo: "a/b" })
    expect(service.engineHfInspect).toHaveBeenCalledWith({ url: "a/b", purpose: "model" })
    await o.engineHfPlan(install)
    await expect(o.engineHfInstall(install)).resolves.toEqual({ engineId: "sdcpp", modelId: "hf-x" })
    expect(service.engineHfInstall).toHaveBeenCalledWith({ ...install, roles: install.roles })
    await o.engineHfTokenStatus()
    await o.engineHfTokenSet({ token: "hf_abcdefghijkl" })
    await o.engineHfTokenClear()
    expect(service.engineHfTokenSet).toHaveBeenCalledWith("hf_abcdefghijkl")
    expect(service.engineHfTokenClear).toHaveBeenCalled()
    for (const bad of [
      () => o.engineHfInspect({ url: "" } as never), () => o.engineHfInspect({ url: "x".repeat(2049) }), () => o.engineHfInspect({ url: "a/b", extra: 1 } as never),
      () => o.engineHfInstall({ ...install, revision: "main" }), () => o.engineHfInstall({ ...install, roles: { nonsense: [] } } as never),
      () => o.engineHfInstall({ ...install, roles: { vae: [{ repo: "a/c", revision: "abcdef1", path: "x", bytes: 5 }] } } as never), () => o.engineHfInstall({ ...install, label: "" }),
      () => o.engineHfTokenSet({ token: "short" }),
    ]) await expect(bad()).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(service.engineHfInstall).toHaveBeenCalledTimes(1)
    service.engineHfInstall.mockRejectedValueOnce(new StudioFailure("unauthorized", "needs a token"))
    expect(await o.engineHfInstall(install).catch((e) => e)).toMatchObject({ code: "PRECONDITION_FAILED", message: "needs a token" })
    await expect(agent().engineHfInspect({ url: "a/b" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().engineHfTokenSet({ token: "hf_abcdefghijkl" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(service.engineHfTokenSet).toHaveBeenCalledTimes(1)
  })

  it("keeps every new procedure owner-only, role-mapped and away from agent tokens", async () => {
    const names = ["addAudioInput", "engines", "engineInstall", "engineCancelInstall", "engineRemove", "engineInstallModel", "engineRemoveModel", "engineStart", "engineStop", "engineSetLimits",
      "engineHfInspect", "engineHfPlan", "engineHfInstall", "engineHfTokenStatus", "engineHfTokenSet", "engineHfTokenClear"]
    for (const name of names) {
      expect(STUDIO_PROCEDURES).toContain(name)
      expect(DEVICE_PROCEDURE_AREAS[`studio.${name}`], name).toMatchObject({ area: "settings", ownerOnly: true })
      expect(isProcedureAllowedForScopes(`studio.${name}`, Object.keys(AGENT_SCOPES)), name).toBe(false)
    }
    await expect(agent().engines()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().engineStart({ engineId: "e" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().engineSetLimits({ engineId: "e", threads: 2 })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().addAudioInput({ assetId: "a1" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(service.engineStart).not.toHaveBeenCalled()
    expect(service.addAudioInput).not.toHaveBeenCalled()
  })
})

describe("studio router: custom providers", () => {
  const spec = { id: "acme-media", label: "Acme" }

  it("is the owner's alone: an agent identity reaches none of it, and it is outside every agent scope", async () => {
    expect(STUDIO_CUSTOM_PROVIDER_PROCEDURES.filter((name) => isProcedureAllowedForScopes(`studio.${name}`, Object.keys(AGENT_SCOPES)))).toEqual([])
    const calls: Array<() => Promise<unknown>> = [
      () => agent().customProviders(), () => agent().customProvider({ id: "acme-media" }), () => agent().customProviderValidate({ spec }), () => agent().customProviderAdd({ spec }),
      () => agent().customProviderUpdate({ id: "acme-media", spec }), () => agent().customProviderApprove({ id: "acme-media", version: "v1" }), () => agent().customProviderDecline({ id: "acme-media", version: "v1" }),
      () => agent().customProviderRemove({ id: "acme-media" }), () => agent().customProviderSetKey({ id: "acme-media", key: "abcdefghijkl" }), () => agent().customProviderClearKey({ id: "acme-media" }),
      () => agent().customProviderConfirmPrices({ id: "acme-media" }), () => agent().customProviderSetEnabled({ id: "acme-media", enabled: true }), () => agent().customProviderTest({ id: "acme-media" }),
    ]
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" })
    for (const fn of Object.values(custom)) expect(fn).not.toHaveBeenCalled()
  })

  it("validates inputs before the service sees them", async () => {
    for (const call of [
      () => owner().customProvider({ id: "Bad Id" }), () => owner().customProviderApprove({ id: "x", version: "v1" }), () => owner().customProviderApprove({ id: "acme-media" } as never), () => owner().customProviderDecline({ id: "acme-media", version: "" }), () => owner().customProviderSetKey({ id: "acme-media", key: "short" }),
      () => owner().customProviderSetKey({ id: "acme-media", key: "has a space inside" }), () => owner().customProviderSetKey({ id: "acme-media", key: `abcdefgh\nijkl` }),
      () => owner().customProviderSetKey({ id: "acme-media", key: "x".repeat(501) }), () => owner().customProviderSetEnabled({ id: "acme-media", enabled: "yes" as never }),
      () => owner().customProviderTest({ id: "acme-media", operation: "dance" as never }), () => owner().customProviderAdd({ spec, extra: 1 } as never),
    ]) await expect(call()).rejects.toMatchObject({ code: "BAD_REQUEST" })
    for (const fn of Object.values(custom)) expect(fn).not.toHaveBeenCalled()
  })

  it("passes the owner's answers through, and keeps a refusal's reason for the card", async () => {
    custom.detail.mockResolvedValue({ id: "acme-media" })
    expect(await owner().customProvider({ id: "acme-media" })).toEqual({ id: "acme-media" })
    custom.approve.mockResolvedValue({ id: "acme-media", state: "ready" })
    await owner().customProviderApprove({ id: "acme-media", version: "v1" })
    expect(custom.approve).toHaveBeenCalledWith("acme-media", "v1")
    await owner().customProviderDecline({ id: "acme-media", version: "v1" })
    expect(custom.decline).toHaveBeenCalledWith("acme-media", "v1")
    expect(await owner().customProviderRemove({ id: "acme-media" })).toEqual({ ok: true })
    await owner().customProviderSetKey({ id: "acme-media", key: "sk-0123456789" })
    expect(custom.setKey).toHaveBeenCalledWith("acme-media", "sk-0123456789")
    await owner().customProviderAdd({ spec, confirmPrices: true })
    expect(custom.add).toHaveBeenCalledWith(spec, { confirmPrices: true })
    await owner().customProviderAdd({ spec })
    expect(custom.add).toHaveBeenLastCalledWith(spec, {})
    await owner().customProviderTest({ id: "acme-media", operation: "image", model: "img-1" })
    expect(custom.test).toHaveBeenCalledWith("acme-media", { operation: "image", model: "img-1" })
    custom.approve.mockRejectedValue(new StudioFailure("bad-request", "Nothing waits for approval"))
    await expect(owner().customProviderApprove({ id: "acme-media", version: "v1" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Nothing waits for approval" })
  })
})
