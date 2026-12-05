import { describe, expect, it } from "vitest"
import { estimateStudioCost } from "../../../../../shared/studio"
import { openAiAudioPrice, openRouterSpeechPrice, openRouterTranscribePrice } from "../audio-prices"

describe("OpenAI audio prices", () => {
  it("prices the families, and dated snapshots like their family", () => {
    expect(openAiAudioPrice("tts-1")).toEqual({ unit: "kchars", usd: 0.015, estimated: true })
    expect(openAiAudioPrice("tts-1-hd")).toMatchObject({ unit: "kchars", usd: 0.03 })
    expect(openAiAudioPrice("whisper-1")).toEqual({ unit: "minute", usd: 0.006 })
    expect(openAiAudioPrice("gpt-4o-mini-transcribe-2025-12-15")).toMatchObject({ unit: "minute", usd: 0.003, estimated: true })
    expect(openAiAudioPrice("tts-1-1106")).toMatchObject({ usd: 0.015 })
    expect(openAiAudioPrice("gpt-5")).toBeNull()
  })
  it("returns a copy that cannot change the table", () => {
    const price = openAiAudioPrice("tts-1")!
    price.usd = 99
    expect(openAiAudioPrice("tts-1")!.usd).toBe(0.015)
  })
  it("gives the estimate the contract computes: $15 per 1M characters is 0.15 for 10k characters", () => {
    expect(estimateStudioCost({ kind: "audio", price: openAiAudioPrice("tts-1") }, { chars: 10_000 })).toBeCloseTo(0.15, 10)
    expect(estimateStudioCost({ kind: "transcript", price: openAiAudioPrice("whisper-1") }, { audioSeconds: 600 })).toBeCloseTo(0.06, 10)
  })
})

describe("OpenRouter audio prices", () => {
  it("converts per-character speech prices to 1k characters", () => {
    expect(openRouterSpeechPrice({ prompt: "0.00008", completion: "0" })).toEqual({ unit: "kchars", usd: 0.08 })
    expect(openRouterSpeechPrice({ prompt: 0.00000099 })).toEqual({ unit: "kchars", usd: 0.00099 })
  })
  it("treats mixed token units, zero, missing and absurd speech prices as unknown", () => {
    expect(openRouterSpeechPrice({ prompt: "0.0000005", completion: "0.00001" })).toBeNull()
    expect(openRouterSpeechPrice({ prompt: "0" })).toBeNull()
    expect(openRouterSpeechPrice({ prompt: "5" })).toBeNull()
    expect(openRouterSpeechPrice(null)).toBeNull()
  })
  it("converts per-second transcription prices to minutes", () => {
    expect(openRouterTranscribePrice({ prompt: "0.0001", completion: "0" })).toEqual({ unit: "minute", usd: 0.006 })
    expect(openRouterTranscribePrice({ prompt: 0.0000611 })).toEqual({ unit: "minute", usd: 0.003666 })
  })
  it("shows a per-second price above 0.01, and token-billed models, as unknown", () => {
    expect(openRouterTranscribePrice({ prompt: "0.36" })).toBeNull()
    expect(openRouterTranscribePrice({ prompt: "0.1" })).toBeNull()
    expect(openRouterTranscribePrice({ prompt: "0.00000125", completion: "0.000005" })).toBeNull()
    expect(openRouterTranscribePrice({ prompt: "0.01" })).toEqual({ unit: "minute", usd: 0.6 })
  })
})
