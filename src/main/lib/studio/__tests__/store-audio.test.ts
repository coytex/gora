/** The Студия store with the audio columns: old and new rows round-trip, and the legacy list rule holds. */
import { afterEach, describe, expect, it } from "vitest"
import { eq } from "drizzle-orm"
import { studioGenerations } from "../../db/schema"
import { withStudioParamsDefaults, type StudioTranscript } from "../../../../shared/studio"
import { newRow, setup } from "./harness"

let rig: ReturnType<typeof setup> | null = null
afterEach(() => { rig?.cleanup(); rig = null })
const fresh = () => (rig = setup())

const TRANSCRIPT: StudioTranscript = { language: "ru", durationSec: 5, text: "Привет", segments: [{ start: 0, end: 5, text: "Привет", speaker: null }], words: null, truncated: false }

describe("store rows", () => {
  it("an image row written the old way reads with every new param null and no transcript", () => {
    const { store, db } = fresh()
    const row = newRow()
    store.insert(row)
    // What an older build stored: only the six params.
    db.update(studioGenerations).set({ paramsJson: JSON.stringify({ aspectRatio: "1:1", resolution: null, duration: null, count: 1, audio: null, seed: null }) }).where(eq(studioGenerations.id, row.id)).run()
    const read = store.get(row.id)!.generation
    expect(read.params).toEqual(withStudioParamsDefaults({ aspectRatio: "1:1" }))
    expect(read.transcript).toBeNull()
    expect(read.kind).toBe("image")
  })
  it("an audio row keeps its params and an output", () => {
    const { store } = fresh()
    const row = newRow({
      kind: "audio", provider: "local-server", model: "piper-ru", modelLabel: "Piper",
      params: { aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, seed: null, audioKind: "speech", voice: "irina", language: "ru", speed: 1.1, format: "wav" },
    })
    store.insert(row)
    store.update(row.id, { status: "done", outputs: [{ assetId: "a1", mime: "audio/wav", bytes: 10, width: null, height: null, durationSec: 3.2 }], costUsd: 0, costEstimated: false })
    const read = store.get(row.id)!.generation
    expect(read.kind).toBe("audio")
    expect(read.provider).toBe("local-server")
    expect(read.params).toMatchObject({ audioKind: "speech", voice: "irina", language: "ru", speed: 1.1, format: "wav", lyrics: null, inputSeconds: null })
    expect(read.outputs[0]).toMatchObject({ mime: "audio/wav", durationSec: 3.2 })
    expect(read.costUsd).toBe(0)
  })
  it("a transcript row stores and clears its transcript", () => {
    const { store } = fresh()
    const row = newRow({ kind: "transcript", provider: "local-server", model: "whisper", modelLabel: "Whisper", prompt: "", params: { aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, seed: null, inputAudioAssetId: "in1", timestamps: "segments", diarize: false, inputSeconds: 5 } })
    store.insert(row)
    expect(store.get(row.id)!.generation.transcript).toBeNull()
    store.update(row.id, { status: "done", transcript: TRANSCRIPT })
    expect(store.get(row.id)!.generation.transcript).toEqual(TRANSCRIPT)
    expect(store.get(row.id)!.generation.params).toMatchObject({ inputAudioAssetId: "in1", timestamps: "segments", inputSeconds: 5 })
    store.update(row.id, { transcript: null })
    expect(store.get(row.id)!.generation.transcript).toBeNull()
  })
  it("garbage JSON in the new column reads as no transcript", () => {
    const { store, db } = fresh()
    const row = newRow({ kind: "transcript" })
    store.insert(row)
    db.update(studioGenerations).set({ transcriptJson: "{nope" }).where(eq(studioGenerations.id, row.id)).run()
    expect(store.get(row.id)!.generation.transcript).toBeNull()
  })
})

describe("the legacy list rule", () => {
  const seed = () => {
    const { store } = fresh()
    const ids: Record<string, string> = {}
    for (const kind of ["image", "video", "audio", "transcript"] as const) {
      const row = newRow({ kind })
      ids[kind] = row.id
      store.insert(row)
    }
    return { store, ids }
  }
  const kinds = (items: { kind: string }[]) => items.map((item) => item.kind).sort()
  const page = { favorites: false, limit: 40 } as const

  it("\"all\" without `kinds` (an old client) is image and video only", () => {
    const { store } = seed()
    expect(kinds(store.list({ ...page, kind: "all" }))).toEqual(["image", "video"])
  })
  it("\"all\" with `kinds` is exactly those kinds", () => {
    const { store } = seed()
    expect(kinds(store.list({ ...page, kind: "all", kinds: ["image", "video", "audio", "transcript"] }))).toEqual(["audio", "image", "transcript", "video"])
    expect(kinds(store.list({ ...page, kind: "all", kinds: ["audio", "transcript"] }))).toEqual(["audio", "transcript"])
    expect(store.list({ ...page, kind: "all", kinds: [] })).toEqual([])
  })
  it("a named kind is that kind, with or without `kinds`", () => {
    const { store } = seed()
    expect(kinds(store.list({ ...page, kind: "audio" }))).toEqual(["audio"])
    expect(kinds(store.list({ ...page, kind: "transcript", kinds: ["image"] }))).toEqual(["transcript"])
    expect(kinds(store.list({ ...page, kind: "image" }))).toEqual(["image"])
  })
  it("paging and favourites still apply", () => {
    const { store, ids } = seed()
    store.update(ids.audio!, { favorite: true })
    expect(kinds(store.list({ ...page, kind: "all", kinds: ["audio", "image"], favorites: true }))).toEqual(["audio"])
    expect(store.list({ ...page, kind: "all", kinds: ["audio", "image"], limit: 1 })).toHaveLength(2)
  })
})
