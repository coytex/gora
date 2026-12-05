import { describe, expect, it } from "vitest"
import { buildInput, collectUrls, describeInput, parseTranscript } from "../schema"

const doc = (input: Record<string, unknown>) => ({ components: { schemas: { Input: input } } })
const describeAudio = (input: Record<string, unknown>, kind: "audio" | "transcript", audioKind: "speech" | "music" | "sfx" | null = null) => describeInput(doc(input), input, kind, audioKind)

describe("describeInput for audio models", () => {
  it("reads a speech model: text field, voices from an enum, language, speed range, format spelling, text limit", () => {
    const d = describeAudio({
      properties: {
        text: { type: "string", maxLength: 5000 },
        voice: { type: "string", enum: ["alloy", "echo"], default: "alloy" },
        language_code: { type: "string", enum: ["auto", "en", "ru"] },
        speed: { type: "number", minimum: 0.7, maximum: 1.2 },
        output_format: { type: "string", enum: ["mp3_22050_32", "mp3_44100_128", "pcm_16000", "wav"] },
      },
      required: ["text"],
    }, "audio", "speech")
    expect(d.drivable).toBe(true)
    expect(d.spec).toMatchObject({ textField: "text", voice: { field: "voice", fallback: null }, languageField: "language_code", speedField: "speed" })
    expect(d.spec.format).toEqual({ field: "output_format", byFormat: { mp3: "mp3_44100_128", wav: "wav" } })
    expect(d.extra).toMatchObject({
      audioKind: "speech", textMax: 5000, languages: ["en", "ru"], speed: { min: 0.7, max: 1.2 }, formats: ["mp3", "wav"],
      voices: [{ id: "alloy", label: "alloy", language: null }, { id: "echo", label: "echo", language: null }],
    })
  })

  it("reads a music model: prompt, lyrics, instrumental flag, a duration in milliseconds with its cap in seconds", () => {
    const d = describeAudio({
      properties: { prompt: { type: "string" }, lyrics: { type: "string" }, force_instrumental: { type: "boolean" }, music_length_ms: { type: "integer", minimum: 3000, maximum: 600000 } },
      required: ["prompt"],
    }, "audio", "music")
    expect(d.spec.audioDuration).toEqual({ field: "music_length_ms", scale: 1000 })
    expect(d.extra).toMatchObject({ audioKind: "music", lyrics: true, instrumental: true, durationMax: 600 })
  })

  it("takes `tags` as the text of a music model that has no prompt", () => {
    const d = describeAudio({ properties: { tags: { type: "string" }, lyrics: { type: "string" }, duration: { type: "number", maximum: 240 } }, required: ["tags"] }, "audio", "music")
    expect(d.drivable).toBe(true)
    expect(d.spec.textField).toBe("tags")
    expect(d.extra!.durationMax).toBe(240)
  })

  it("leaves out a model with a required input it cannot fill, and a `speaker` that is a sample file, not a voice", () => {
    expect(describeAudio({ properties: { text: { type: "string" }, speaker: { type: "string", format: "uri" } }, required: ["text", "speaker"] }, "audio", "speech").drivable).toBe(false)
    const ok = describeAudio({ properties: { text: { type: "string" }, speaker: { type: "string", format: "uri" } }, required: ["text"] }, "audio", "speech")
    expect(ok.drivable).toBe(true)
    expect(ok.spec.voice).toBeNull()
    expect(describeAudio({ properties: { text: { type: "string" }, voice: { type: "string" } }, required: ["text", "voice"] }, "audio", "speech").drivable).toBe(false)
  })

  it("falls back to the first listed voice when the model requires one with no default", () => {
    const d = describeAudio({ properties: { text: { type: "string" }, voice: { type: "string", enum: ["a", "b"] } }, required: ["text", "voice"] }, "audio", "speech")
    expect(d.drivable).toBe(true)
    expect(d.spec.voice).toEqual({ field: "voice", fallback: "a" })
  })

  it("reads a transcription model: the audio field is required, diarize and word times show up", () => {
    const d = describeAudio({ properties: { audio_url: { type: "string" }, language_code: { type: "string" }, diarize: { type: "boolean" }, word_timestamps: { type: "boolean" }, prompt: { type: "string" } }, required: ["audio_url"] }, "transcript")
    expect(d.drivable).toBe(true)
    expect(d.spec).toMatchObject({ audioInputField: "audio_url", diarizeField: "diarize", languageField: "language_code", textField: "prompt" })
    expect(d.extra).toMatchObject({ audioKind: null, audioInput: "required", diarize: true, timestamps: ["segments", "words"] })
    expect(describeAudio({ properties: { text: { type: "string" } }, required: ["text"] }, "transcript").drivable).toBe(false)
  })
})

describe("buildInput for audio", () => {
  const speech = describeAudio({
    properties: { text: { type: "string" }, voice: { type: "string", default: "Rachel" }, language_code: { type: "string" }, speed: { type: "number" }, output_format: { enum: ["mp3_44100_128", "wav"] }, instructions: { type: "string" } },
    required: ["text"],
  }, "audio", "speech").spec
  const base = { count: 1, kind: "audio" as const }

  it("fills the text, voice, language, speed, instructions and format fields", () => {
    expect(buildInput(speech, { ...base, prompt: "Привет", voice: "Aria", language: "ru", speed: 1.1, instructions: "calm", format: "mp3" }, [])).toEqual({
      text: "Привет", voice: "Aria", language_code: "ru", speed: 1.1, instructions: "calm", output_format: "mp3_44100_128",
    })
    // Nothing optional is sent when the request names nothing: the model's defaults apply.
    expect(buildInput(speech, { ...base, prompt: "x" }, [])).toEqual({ text: "x" })
  })

  it("sends a duration in the schema's unit and the lyrics and instrumental flag", () => {
    const music = describeAudio({ properties: { prompt: { type: "string" }, lyrics: { type: "string" }, force_instrumental: { type: "boolean" }, music_length_ms: { type: "integer" } }, required: ["prompt"] }, "audio", "music").spec
    expect(buildInput(music, { ...base, prompt: "jazz", duration: 30, lyrics: "la la", instrumental: false }, [])).toEqual({ prompt: "jazz", music_length_ms: 30000, lyrics: "la la", force_instrumental: false })
  })

  it("puts the audio URL in a transcription's field, sends diarize explicitly, and the context only when there is one", () => {
    const spec = describeAudio({ properties: { audio_url: { type: "string" }, diarize: { type: "boolean" }, prompt: { type: "string" } }, required: ["audio_url"] }, "transcript").spec
    const t = { count: 1, kind: "transcript" as const }
    expect(buildInput(spec, { ...t, prompt: "", diarize: false }, [], "https://x/a.mp3")).toEqual({ audio_url: "https://x/a.mp3", diarize: false })
    expect(buildInput(spec, { ...t, prompt: "names: Anna", diarize: true }, [], "https://x/a.mp3")).toEqual({ audio_url: "https://x/a.mp3", diarize: true, prompt: "names: Anna" })
  })
})

describe("collectUrls for audio results", () => {
  it("finds fal's audio file object and plain audio URLs", () => {
    expect(collectUrls({ audio: { url: "https://v3.fal.media/a.mp3", content_type: "audio/mpeg" }, timestamps: [] })).toEqual(["https://v3.fal.media/a.mp3"])
    expect(collectUrls({ audio_out: "https://replicate.delivery/a.wav" })).toEqual(["https://replicate.delivery/a.wav"])
  })
})

describe("parseTranscript", () => {
  it("reads Whisper segments with speakers, the language, and applies the chunk offset", () => {
    const t = parseTranscript({ detected_language: "ru", transcription: " Привет. Как дела?", segments: [{ start: 0, end: 1.5, text: " Привет.", speaker: "SPEAKER_00" }, { start: 1.5, end: 3, text: " Как дела?", speaker: "SPEAKER_01" }] }, { offsetSec: 600, durationSec: 5 })
    expect(t).toEqual({
      language: "ru", durationSec: 5, text: "Привет. Как дела?", words: null, truncated: false,
      segments: [{ start: 600, end: 601.5, text: "Привет.", speaker: "SPEAKER_00" }, { start: 601.5, end: 603, text: "Как дела?", speaker: "SPEAKER_01" }],
    })
  })

  it("reads Hugging Face chunks, whose last end can be null", () => {
    const t = parseTranscript({ text: "a b", chunks: [{ timestamp: [0, 1], text: "a" }, { timestamp: [1, null], text: "b" }] })
    expect(t!.segments).toEqual([{ start: 0, end: 1, text: "a", speaker: null }, { start: 1, end: 1, text: "b", speaker: null }])
  })

  it("builds segments from scribe's words: spaces and sound events dropped, split at a speaker change or a pause", () => {
    const words = [
      { text: "Hello", start: 0, end: 0.4, type: "word", speaker_id: "speaker_0" },
      { text: " ", start: 0.4, end: 0.5, type: "spacing", speaker_id: "speaker_0" },
      { text: "there.", start: 0.5, end: 1, type: "word", speaker_id: "speaker_0" },
      { text: "(laughs)", start: 1, end: 1.2, type: "audio_event", speaker_id: "speaker_0" },
      { text: "Hi!", start: 1.2, end: 1.6, type: "word", speaker_id: "speaker_1" },
      { text: "Later", start: 5, end: 5.4, type: "word", speaker_id: "speaker_1" },
    ]
    const t = parseTranscript({ text: "Hello there. Hi! Later", language_code: "en", words }, { words: true })!
    expect(t.language).toBe("en")
    expect(t.segments).toEqual([
      { start: 0, end: 1, text: "Hello there.", speaker: "speaker_0" },
      { start: 1.2, end: 1.6, text: "Hi!", speaker: "speaker_1" },
      { start: 5, end: 5.4, text: "Later", speaker: "speaker_1" },
    ])
    expect(t.words).toHaveLength(4)
    // Word times are kept only when asked for.
    expect(parseTranscript({ text: "x", words }, {})!.words).toBeNull()
  })

  it("keeps an empty text (a silent recording) and reads a bare string; unknown shapes are null", () => {
    expect(parseTranscript({ text: "", segments: [] })).toMatchObject({ text: "", segments: [] })
    expect(parseTranscript("  hello ")).toMatchObject({ text: "hello" })
    expect(parseTranscript({ output: { transcription: "wrapped" } })).toMatchObject({ text: "wrapped" })
    expect(parseTranscript({ foo: 1 })).toBeNull()
    expect(parseTranscript(null)).toBeNull()
    expect(parseTranscript("")).toBeNull()
  })
})
