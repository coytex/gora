import { describe, expect, it, vi } from "vitest"
import { AGENT_TOOLSETS, type AgentToolsetId } from "../../../../shared/agent-toolsets"
import { agentToolSpecs, agentToolsetGuide, toolsetsOnFor, type AgentToolDeps } from "../tools"
import { createAgentToolsets } from "../policy"

const names = (specs: Array<{ name: string }>) => specs.map((spec) => spec.name).sort()

function rig(setup: (set: ReturnType<typeof createAgentToolsets>) => Promise<void> | void = () => {}, session = { hub: false, projectPath: "/proj" as string | null }, options: { providers?: boolean } = {}) {
  const memory = new Map<string, string>()
  const toolsets = createAgentToolsets({
    kv: { get: (key) => memory.get(key) ?? null, set: (key, value) => { memory.set(key, value) } },
    mcp: { read: async () => ({ scope: "global", projects: [], auth: "shared" }), write: async () => {} },
  })
  const studio = {
    models: vi.fn(async () => ({ ok: true })), generateImage: vi.fn(async () => ({ ok: true })), generateVideo: vi.fn(async () => ({ ok: true })), job: vi.fn(async () => ({ ok: true })),
    generateSpeech: vi.fn(async () => ({ ok: true })), generateMusic: vi.fn(async () => ({ ok: true })), generateSound: vi.fn(async () => ({ ok: true })), transcribeAudio: vi.fn(async () => ({ ok: true })),
  }
  const media = { info: vi.fn(async () => ({ ok: true })), convert: vi.fn(async () => ({ ok: true })), trim: vi.fn(), frames: vi.fn(), concat: vi.fn(), audio: vi.fn() }
  const providers = {
    list: vi.fn(async () => ({ ok: true })), add: vi.fn(async () => ({ ok: true })), update: vi.fn(async () => ({ ok: true })), test: vi.fn(async () => ({ ok: true })), remove: vi.fn(async () => ({ ok: true })),
  }
  const deps: AgentToolDeps = { toolsets: () => toolsets, session: () => session, studio: async () => studio as never, media: async () => media as never, providers: async () => providers as never }
  // «Новые сервисы в Студии» is on by default like the rest; the older tests below are about the other sets, so it starts off unless asked for.
  const ready = (async () => {
    if (!options.providers) await toolsets.update({ policies: { "studio-providers": policy({ enabled: false }) } })
    await setup(toolsets)
  })()
  return { toolsets, deps, studio, media, providers, ready }
}
const policy = (over: object = {}) => ({ enabled: true, hub: true, projects: "all" as const, projectPaths: [] as string[], ...over })

describe("agent tool registration per session", () => {
  it("registers every tool of every set that is on (the defaults) in a project chat", async () => {
    const r = rig(() => {}, undefined, { providers: true })
    await r.ready
    expect(names(agentToolSpecs({ chatId: "c" }, r.deps))).toEqual([
      "generate_image", "generate_music", "generate_sound", "generate_speech", "generate_video", "media_audio", "media_concat", "media_convert", "media_frames", "media_info",
      "media_trim", "studio_job", "studio_models", "studio_provider_add", "studio_provider_list", "studio_provider_remove", "studio_provider_test", "studio_provider_update", "transcribe_audio",
    ])
  })

  it("the provider tools are on by default, work in the main chat, and follow their own switch", async () => {
    const r = rig(() => {}, { hub: true, projectPath: null }, { providers: true })
    await r.ready
    const only = (specs: Array<{ name: string }>) => names(specs).filter((name) => name.startsWith("studio_provider_"))
    expect(only(agentToolSpecs({ chatId: "hub" }, r.deps))).toHaveLength(5)
    await r.toolsets.update({ policies: { "studio-providers": policy({ hub: false }) } })
    expect(only(agentToolSpecs({ chatId: "hub" }, r.deps))).toEqual([])
    await r.toolsets.update({ policies: { "studio-providers": policy({ projects: "selected", projectPaths: ["/other"] }) } })
    expect(only(agentToolSpecs({ chatId: "c", hub: false, projectPath: "/proj" }, r.deps))).toEqual([])
    expect(AGENT_TOOLSETS["studio-providers"].paid).toBe(false)
  })

  it("the provider tools check their input, call the agent with this chat, answer a switched-off set, and never throw", async () => {
    const r = rig(() => {}, undefined, { providers: true })
    await r.ready
    const specs = Object.fromEntries(agentToolSpecs({ chatId: "chat9", subChatId: "sub9" }, r.deps).map((spec) => [spec.name, spec]))
    // no key can be passed or read through any of them
    expect(Object.values(specs).filter((spec) => spec.name.startsWith("studio_provider_")).flatMap((spec) => Object.keys(spec.shape)).filter((name) => /key|secret|token/i.test(name))).toEqual([])
    expect(await specs.studio_provider_add!.run({})).toMatchObject({ ok: false, error: expect.stringContaining("spec") })
    await specs.studio_provider_add!.run({ spec: { id: "acme-media" }, dryRun: true })
    expect(r.providers.add).toHaveBeenCalledWith({ chatId: "chat9", subChatId: "sub9" }, { spec: { id: "acme-media" }, dryRun: true })
    await specs.studio_provider_test!.run({ id: "acme-media", operation: "image", model: "img-1" })
    expect(r.providers.test).toHaveBeenCalledWith({ chatId: "chat9", subChatId: "sub9" }, { id: "acme-media", operation: "image", model: "img-1" })
    expect(await specs.studio_provider_test!.run({ id: "acme-media", operation: "not-a-kind" })).toMatchObject({ ok: false })
    r.providers.remove.mockRejectedValueOnce(new Error("boom"))
    expect(await specs.studio_provider_remove!.run({ id: "x" })).toEqual({ ok: false, error: "boom" })
    await r.toolsets.update({ policies: { "studio-providers": policy({ enabled: false }) } })
    expect(await specs.studio_provider_add!.run({ spec: {} })).toMatchObject({ ok: false, error: expect.stringContaining("turned off") })
  })

  it("the guide mentions the provider tools only while the set is on", () => {
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, studioProviders: false, media: false })).toBe("")
    const guide = agentToolsetGuide({ studioImage: false, studioVideo: false, studioProviders: true, media: false })
    expect(guide).toMatch(/studio_provider_add/)
    expect(guide).toMatch(/never see or set keys/)
  })

  it("registers nothing for a set the owner turned off, and shares studio_models / studio_job between the two Studio sets", async () => {
    const r = rig(async (t) => { await t.update({ policies: { "studio-video": policy({ enabled: false }), "studio-audio": policy({ enabled: false }), "studio-transcribe": policy({ enabled: false }), "media-process": policy({ enabled: false }) } }) })
    await r.ready
    expect(names(agentToolSpecs({ chatId: "c" }, r.deps))).toEqual(["generate_image", "studio_job", "studio_models"])
    const none = rig(async (t) => {
      await t.update({ policies: Object.fromEntries((["studio-image", "studio-video", "studio-audio", "studio-transcribe", "media-process"] as AgentToolsetId[]).map((id) => [id, policy({ enabled: false })])) })
    })
    await none.ready
    expect(agentToolSpecs({ chatId: "c" }, none.deps)).toEqual([])
    expect(agentToolsetGuide(toolsetsOnFor({ chatId: "c" }, none.deps))).toBe("")
  })

  it("follows the project scope: only the selected projects get the tools", async () => {
    const r = rig(async (t) => { await t.update({ policies: { "media-process": policy({ projects: "selected", projectPaths: ["/proj"] }), "studio-image": policy({ projects: "selected", projectPaths: ["/other"] }), "studio-video": policy({ enabled: false }), "studio-audio": policy({ enabled: false }), "studio-transcribe": policy({ enabled: false }) } }) })
    await r.ready
    expect(names(agentToolSpecs({ chatId: "c" }, r.deps))).toEqual(["media_audio", "media_concat", "media_convert", "media_frames", "media_info", "media_trim"])
  })

  it("the main chat gets the tools only through the main-chat switch, and its session is not a project", async () => {
    const r = rig(async (t) => { await t.update({ policies: { "studio-image": policy({ hub: false }), "studio-video": policy({ projects: "selected", projectPaths: ["/proj"] }), "studio-audio": policy({ enabled: false }), "studio-transcribe": policy({ enabled: false }) } }) }, { hub: true, projectPath: null })
    await r.ready
    // video is on in the main chat despite its project selection (hub is its own switch); image is off; media on by default
    expect(names(agentToolSpecs({ chatId: "hub" }, r.deps))).toEqual(["generate_video", "media_audio", "media_concat", "media_convert", "media_frames", "media_info", "media_trim", "studio_job", "studio_models"])
    // an explicit context beats the lookup
    expect(names(agentToolSpecs({ chatId: "hub", hub: false, projectPath: "/proj" }, r.deps))).toContain("generate_video")
  })

  it("a set that is turned off in the middle of a conversation disappears on the next turn", async () => {
    const r = rig()
    await r.ready
    expect(names(agentToolSpecs({ chatId: "c" }, r.deps))).toContain("generate_image")
    await r.toolsets.update({ policies: { "studio-image": policy({ enabled: false }) } })
    expect(names(agentToolSpecs({ chatId: "c" }, r.deps))).not.toContain("generate_image")
  })

  it("the tool names are the contract's", async () => {
    const r = rig(() => {}, undefined, { providers: true })
    await r.ready
    const all = new Set(names(agentToolSpecs({ chatId: "c" }, r.deps)))
    const contract = new Set(Object.values(AGENT_TOOLSETS).flatMap((spec) => spec.tools))
    expect(all).toEqual(contract)
  })

  it("a tool validates its input, calls the right function with this chat's id, and never throws", async () => {
    const r = rig()
    await r.ready
    const specs = Object.fromEntries(agentToolSpecs({ chatId: "chat9", subChatId: "sub9" }, r.deps).map((spec) => [spec.name, spec]))
    expect(await specs.generate_image!.run({ prompt: "" })).toMatchObject({ ok: false })
    expect(r.studio.generateImage).not.toHaveBeenCalled()
    await specs.generate_image!.run({ prompt: "fox", count: 2 })
    expect(r.studio.generateImage).toHaveBeenCalledWith({ chatId: "chat9", subChatId: "sub9" }, expect.objectContaining({ prompt: "fox", count: 2 }), undefined)
    await specs.media_info!.run({ path: "a.mp4" })
    expect(r.media.info).toHaveBeenCalledWith("chat9", { path: "a.mp4" }, undefined)
    r.studio.job.mockRejectedValueOnce(new Error("boom"))
    expect(await specs.studio_job!.run({ id: "x" })).toEqual({ ok: false, error: "boom" })
  })

  it("the audio and transcript sets register their own tools; studio_models and studio_job are shared", async () => {
    const audioOnly = rig(async (t) => { await t.update({ policies: { "studio-image": policy({ enabled: false }), "studio-video": policy({ enabled: false }), "studio-transcribe": policy({ enabled: false }), "media-process": policy({ enabled: false }) } }) })
    await audioOnly.ready
    expect(names(agentToolSpecs({ chatId: "c" }, audioOnly.deps))).toEqual(["generate_music", "generate_sound", "generate_speech", "studio_job", "studio_models"])
    const textOnly = rig(async (t) => { await t.update({ policies: { "studio-image": policy({ enabled: false }), "studio-video": policy({ enabled: false }), "studio-audio": policy({ enabled: false }), "media-process": policy({ enabled: false }) } }) })
    await textOnly.ready
    expect(names(agentToolSpecs({ chatId: "c" }, textOnly.deps))).toEqual(["studio_job", "studio_models", "transcribe_audio"])
  })

  it("the audio tools validate their input and call the agent with this chat", async () => {
    const r = rig()
    await r.ready
    const specs = Object.fromEntries(agentToolSpecs({ chatId: "chat9", subChatId: "sub9" }, r.deps).map((spec) => [spec.name, spec]))
    const target = { chatId: "chat9", subChatId: "sub9" }
    expect(await specs.generate_speech!.run({ text: "" })).toMatchObject({ ok: false })
    expect(await specs.generate_speech!.run({ text: "x".repeat(20_001) })).toMatchObject({ ok: false })
    expect(await specs.generate_sound!.run({ prompt: "rain", durationSec: 31 })).toMatchObject({ ok: false })
    expect(await specs.generate_music!.run({ prompt: "lofi", durationSec: 601 })).toMatchObject({ ok: false })
    expect(await specs.transcribe_audio!.run({ path: "a.mp3", format: "docx" })).toMatchObject({ ok: false })
    expect(await specs.transcribe_audio!.run({ path: "a.mp3", timestamps: "frames" })).toMatchObject({ ok: false })
    expect(r.studio.generateSpeech).not.toHaveBeenCalled()
    await specs.generate_speech!.run({ text: "Привет", voice: "irina", format: "wav" })
    expect(r.studio.generateSpeech).toHaveBeenCalledWith(target, expect.objectContaining({ text: "Привет", voice: "irina", format: "wav" }), undefined)
    await specs.generate_music!.run({ prompt: "lofi", lyrics: "la", durationSec: 60 })
    expect(r.studio.generateMusic).toHaveBeenCalledWith(target, expect.objectContaining({ prompt: "lofi", durationSec: 60 }), undefined)
    await specs.generate_sound!.run({ prompt: "door", durationSec: 3 })
    expect(r.studio.generateSound).toHaveBeenCalledWith(target, expect.objectContaining({ durationSec: 3 }), undefined)
    await specs.transcribe_audio!.run({ path: "talk.mp3", timestamps: "segments", format: "srt" })
    expect(r.studio.transcribeAudio).toHaveBeenCalledWith(target, expect.objectContaining({ path: "talk.mp3", format: "srt" }), undefined)
    await specs.studio_models!.run({ kind: "audio", audioKind: "speech" })
    expect(r.studio.models).toHaveBeenCalledWith({ kind: "audio", audioKind: "speech" })
  })

  it("an audio tool stops working in the middle of a turn when its set is switched off", async () => {
    const r = rig()
    await r.ready
    const specs = Object.fromEntries(agentToolSpecs({ chatId: "c" }, r.deps).map((spec) => [spec.name, spec]))
    await r.toolsets.update({ policies: { "studio-audio": policy({ enabled: false }) } })
    expect(await specs.generate_speech!.run({ text: "hi" })).toMatchObject({ ok: false, error: expect.stringMatching(/turned off/) })
    expect(r.studio.generateSpeech).not.toHaveBeenCalled()
    // the transcribe set is separate: still on
    await specs.transcribe_audio!.run({ path: "a.mp3" })
    expect(r.studio.transcribeAudio).toHaveBeenCalledTimes(1)
    // studio_models answers per kind
    const models = specs.studio_models!
    expect(await models.run({ kind: "audio" })).toMatchObject({ ok: false })
    expect(await models.run({ kind: "transcript" })).toMatchObject({ ok: true })
  })

  it("studio_models refuses a kind whose set is off", async () => {
    const r = rig(async (t) => { await t.update({ policies: { "studio-video": policy({ enabled: false }) } }) })
    await r.ready
    const models = agentToolSpecs({ chatId: "c" }, r.deps).find((spec) => spec.name === "studio_models")!
    expect(await models.run({ kind: "video" })).toMatchObject({ ok: false })
    await models.run({ kind: "image" })
    expect(r.studio.models).toHaveBeenCalledTimes(1)
  })

  it("guide lines only for the sets that are on", () => {
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, media: false })).toBe("")
    expect(agentToolsetGuide({ studioImage: true, studioVideo: false, media: false })).toMatch(/generate_image/)
    expect(agentToolsetGuide({ studioImage: true, studioVideo: false, media: false })).not.toMatch(/media_info/)
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, media: true })).toMatch(/media_info/)
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, studioAudio: true, media: false })).toMatch(/generate_speech/)
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, studioAudio: true, media: false })).not.toMatch(/transcribe_audio/)
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, studioTranscribe: true, media: false })).toMatch(/transcribe_audio/)
    expect(agentToolsetGuide({ studioImage: false, studioVideo: false, studioTranscribe: true, media: false })).toMatch(/free but slow/)
  })
})
