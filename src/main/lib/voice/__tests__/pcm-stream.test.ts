import { describe, expect, it } from "vitest"
import { alignPcm16, readWavPcm16, synthesizeWith } from "../engines"
import { defaultVoiceSettings } from "../settings"

async function* from(parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield p
}
async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const out: Uint8Array[] = []
  for await (const c of chunks) out.push(c)
  return out
}

/** A streamed WAV header (data size 0xFFFFFFFF as speaches streams it) + PCM16 mono. */
function wav(sampleRate: number, pcm: Uint8Array, extraChunk = false): Uint8Array {
  const extra = extraChunk ? 8 + 4 : 0
  const out = new Uint8Array(44 + extra + pcm.length)
  const v = new DataView(out.buffer)
  const put = (at: number, text: string) => [...text].forEach((ch, i) => (out[at + i] = ch.charCodeAt(0)))
  put(0, "RIFF"); v.setUint32(4, 0xffffffff, true); put(8, "WAVE")
  put(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  let at = 36
  if (extraChunk) { put(at, "LIST"); v.setUint32(at + 4, 4, true); put(at + 8, "INFO"); at += 12 }
  put(at, "data"); v.setUint32(at + 4, 0xffffffff, true)
  out.set(pcm, at + 8)
  return out
}

describe("PCM16 streaming", () => {
  it("never splits a sample across chunks", async () => {
    const parts = await collect(alignPcm16(from([new Uint8Array([1, 2, 3]), new Uint8Array([4]), new Uint8Array([5, 6, 7, 8, 9])])))
    expect(parts.every((p) => p.length % 2 === 0)).toBe(true)
    expect(parts.flatMap((p) => [...p])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]) // a trailing odd byte is dropped
  })

  it("reads the real sample rate from a WAV header split across chunks and streams only aligned PCM", async () => {
    const pcm = Uint8Array.from({ length: 1000 }, (_, i) => i % 251)
    const bytes = wav(22050, pcm, true)
    const parts = [bytes.subarray(0, 7), bytes.subarray(7, 41), bytes.subarray(41, 333), bytes.subarray(333)]
    const out = await readWavPcm16(from(parts))
    expect(out.sampleRate).toBe(22050)
    const chunks = await collect(out.chunks)
    expect(chunks.every((c) => c.length % 2 === 0)).toBe(true)
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(pcm))
    await expect(readWavPcm16(from([new Uint8Array(12)]))).rejects.toThrow("WAV")
  })

  it("local engine: streams raw PCM at 24 kHz (speaches resamples) and never splits a sample", async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl = (async (_url: string, init?: { body?: string }) => {
      body = JSON.parse(init?.body ?? "{}")
      const pcm = new Uint8Array(4801).fill(9)
      return new Response(new ReadableStream({ start(c) { c.enqueue(pcm.subarray(0, 1001)); c.enqueue(pcm.subarray(1001)); c.close() } }))
    }) as never
    const settings = { ...defaultVoiceSettings(), localUrl: "http://speech:8000" }
    const stream = await synthesizeWith("local", {}, settings, { text: "Привет", format: "pcm" } as never, fetchImpl)
    expect(body.response_format).toBe("pcm")
    expect(stream.sampleRate).toBe(24000)
    const chunks = await collect(stream.chunks)
    expect(chunks.map((c) => c.length % 2)).toEqual([0, 0])
    expect(chunks.reduce((n, c) => n + c.length, 0)).toBe(4800)
  })

  it("local engine: a Piper catalog voice picks its own speaches model; default stays irina", async () => {
    const posted: Record<string, unknown>[] = []
    const fetchImpl = (async (_url: string, init?: { body?: string }) => {
      posted.push(JSON.parse(init?.body ?? "{}"))
      return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2).fill(7)); c.close() } }))
    }) as never
    const settings = { ...defaultVoiceSettings(), localUrl: "http://speech:8000" }
    // explicit catalog voice → its own model
    const picked = await synthesizeWith("local", {}, settings, { text: "Проверка", voice: "ru_RU-dmitri-medium", format: "pcm" } as never, fetchImpl)
    expect(posted[0].model).toBe("speaches-ai/piper-ru_RU-dmitri-medium")
    expect(posted[0].voice).toBe("ru_RU-dmitri-medium")
    expect(picked.model).toBe("speaches-ai/piper-ru_RU-dmitri-medium")
    // no voice → default irina, unchanged from before
    const def = await synthesizeWith("local", {}, settings, { text: "Проверка", format: "pcm" } as never, fetchImpl)
    expect(posted[1].model).toBe("speaches-ai/piper-ru_RU-irina-medium")
    expect(def.model).toBe("speaches-ai/piper-ru_RU-irina-medium")
  })
})
