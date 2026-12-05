import { describe, expect, it } from "vitest"
import { AGENT_TOOLSETS, AGENT_TOOLSET_IDS, agentStudioDefaultsSchema } from "../agent-toolsets"
import { readStudioAgentNote, studioAgentNoteKind } from "../studio-agent-note"
import { STUDIO_KINDS } from "../studio"

const note = (studio: Record<string, unknown>) => ({ studio: { generationId: "g1", status: "done", ...studio } })

describe("readStudioAgentNote", () => {
  it("reads every kind of the contract", () => {
    for (const kind of STUDIO_KINDS) expect(readStudioAgentNote(note({ kind }))?.kind, kind).toBe(kind)
    expect(studioAgentNoteKind("audio")).toBe("studio.audio")
  })
  it("returns null for an unknown kind or a broken payload instead of throwing", () => {
    for (const metadata of [note({ kind: "hologram" }), note({ kind: 3 }), note({}), { studio: null }, { studio: "x" }, null, undefined, 5, note({ kind: "image", status: "maybe" }), { studio: { kind: "image", status: "done" } }]) {
      expect(() => readStudioAgentNote(metadata)).not.toThrow()
      expect(readStudioAgentNote(metadata)).toBeNull()
    }
  })
  it("an old image note reads as before, with the new fields empty", () => {
    const read = readStudioAgentNote(note({ kind: "image", modelLabel: "FLUX", costUsd: 0.04, files: [{ path: "/p/a.png", name: "a.png", mime: "image/png", markdown: "![a](gora-asset://x)" }] }))
    expect(read).toMatchObject({ kind: "image", modelLabel: "FLUX", costUsd: 0.04, audioKind: null, transcriptExcerpt: null, transcriptPath: null, markdown: "![a](gora-asset://x)" })
  })
  it("reads audio kind, the transcript excerpt (cut to 1000) and path", () => {
    const read = readStudioAgentNote(note({ kind: "transcript", audioKind: "speech", transcriptExcerpt: "x".repeat(1500), transcriptPath: "/p/t.srt" }))
    expect(read?.transcriptExcerpt).toHaveLength(1000)
    expect(read?.transcriptPath).toBe("/p/t.srt")
    expect(read?.audioKind).toBe("speech")
    expect(readStudioAgentNote(note({ kind: "audio", audioKind: "weird" }))?.audioKind).toBeNull()
  })
})

describe("agent toolsets of the audio work", () => {
  it("lists the two new sets, may-cost and usable in the main chat", () => {
    expect(AGENT_TOOLSET_IDS.slice(0, 2)).toEqual(["studio-image", "studio-video"])
    expect(AGENT_TOOLSETS["studio-audio"]).toMatchObject({ kind: "gora", paid: true, hubCapable: true, tools: ["studio_models", "generate_speech", "generate_music", "generate_sound", "studio_job"] })
    expect(AGENT_TOOLSETS["studio-transcribe"]).toMatchObject({ kind: "gora", paid: true, hubCapable: true, tools: ["studio_models", "transcribe_audio", "studio_job"] })
  })
  it("stored defaults from before audio read with null for the new keys", () => {
    expect(agentStudioDefaultsSchema.parse({ image: "fal:x", video: null })).toEqual({ image: "fal:x", video: null, speech: null, music: null, sfx: null, transcribe: null })
    expect(agentStudioDefaultsSchema.safeParse({ image: null, video: null, speech: "openai:tts-1", music: null, sfx: null, transcribe: null }).success).toBe(true)
  })
})
