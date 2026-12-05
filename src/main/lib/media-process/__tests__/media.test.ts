import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createChatFiles } from "../../chat-files/service"
import {
  audioArgs, concatArgs, frameAtArgs, framesEveryArgs, concatListLine, convertArgs, encodeArgs, FRAMES_MAX, MEDIA_CONCURRENCY, MEDIA_OUTPUT_MAX_BYTES, MediaError, parseTime, summarizeProbe, trimArgs, withMediaSlot,
  type MediaBinary, type MediaRunner,
} from "../ffmpeg"
import { createMediaTools } from "../media-tools"

let root: string
let project: string
let profile: string
let outside: string
/** Real media is binary; a text file is refused as a possible playlist. */
const BINARY = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
let calls: Array<{ binary: MediaBinary; args: string[] }>

/** A runner that writes a few bytes where ffmpeg would (its last argument), and answers ffprobe with a fixed document. */
const fakeRunner = (over: { fail?: string; probe?: string; write?: boolean } = {}): MediaRunner => async (binary, args) => {
  calls.push({ binary, args })
  if (over.fail) throw new MediaError(over.fail)
  if (binary === "ffprobe") return { stdout: over.probe ?? "{}", stderr: "" }
  if (over.write !== false) {
    const out = args[args.length - 1]!
    if (out.includes("%04d")) for (let i = 1; i <= 3; i += 1) writeFileSync(out.replace("%04d", String(i).padStart(4, "0")), "png")
    else if (!out.endsWith(".txt")) writeFileSync(out, "media")
  }
  return { stdout: "", stderr: "" }
}

function rig(runner: MediaRunner = fakeRunner()) {
  const files = createChatFiles({
    store: () => { throw new Error("no store here") },
    chatRoots: () => [project],
    profileRoot: () => profile,
    homes: () => [],
  })
  return createMediaTools({ files, run: runner })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gora-media-"))
  project = join(root, "project")
  profile = join(root, "profile")
  outside = join(root, "outside")
  for (const dir of [project, profile, outside]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(project, "in.mp4"), BINARY)
  writeFileSync(join(project, "in2.mp4"), BINARY)
  writeFileSync(join(project, "pic.png"), BINARY)
  writeFileSync(join(outside, "secret.mp4"), BINARY)
  calls = []
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const ffmpegCalls = () => calls.filter((call) => call.binary === "ffmpeg")

describe("ffmpeg argument builders", () => {
  it("parses times in seconds and clock form, refusing the rest", () => {
    expect(parseTime(12.5)).toBe(12.5)
    expect(parseTime("90")).toBe(90)
    expect(parseTime("1:02")).toBe(62)
    expect(parseTime("01:02:03.5")).toBe(3723.5)
    for (const bad of ["", "abc", "1:99", "-3", "1;2", "$(id)", -1]) expect(parseTime(bad as string)).toBeNull()
  })

  it("maps quality to each container's own scale", () => {
    expect(encodeArgs("jpg", 100)).toEqual(["-q:v", "2"])
    expect(encodeArgs("jpg", 1)).toEqual(["-q:v", "31"])
    expect(encodeArgs("webp", 60)).toEqual(["-quality", "60"])
    expect(encodeArgs("mp4", 100)).toContain("18")
    expect(encodeArgs("png")).toEqual([])
  })

  it("builds convert args as an array: crop before scale, one frame for a picture, a size cap and no shell characters interpreted", () => {
    const args = convertArgs("/p/in.mp4", "/p/out.jpg", { crop: { x: 1, y: 2, w: 30, h: 40 }, width: 320 }, false)
    expect(args).toEqual(expect.arrayContaining(["-n", "-fs", String(MEDIA_OUTPUT_MAX_BYTES), "-i", "/p/in.mp4", "-vf", "crop=30:40:1:2,scale=320:-2", "-frames:v", "1"]))
    expect(args[args.length - 1]).toBe("/p/out.jpg")
    expect(convertArgs("/a b/$(x).mp4", "/p/o.mp4", { fps: 12 }, true)).toEqual(expect.arrayContaining(["-y", "/a b/$(x).mp4", "-vf", "fps=12"]))
  })

  it("trim, audio and concat args", () => {
    expect(trimArgs("/i.mp4", "/o.mp4", 1, 2.5, false)).toEqual(expect.arrayContaining(["-i", "/i.mp4", "-ss", "1", "-to", "2.5"]))
    expect(audioArgs("/i.mp4", "/o.mp4", { mute: true }, false)).toEqual(expect.arrayContaining(["-an", "-c:v", "copy"]))
    expect(audioArgs("/i.mp4", "/o.mp4", { audio: "/a.mp3", volume: 0.5 }, false)).toEqual(expect.arrayContaining(["-i", "/a.mp3", "-map", "1:a:0", "-af", "volume=0.5"]))
    expect(concatArgs("/list.txt", "/o.mp4", false, false)).toEqual(expect.arrayContaining(["-f", "concat", "-safe", "0", "-c", "copy"]))
    expect(concatListLine("/p/it's.mp4")).toBe("file '/p/it'\\''s.mp4'")
  })

  it("puts the output size limit after every input: ffmpeg refuses -fs before -i", () => {
    const all = [
      convertArgs("/i.mp4", "/o.mp3", {}, true), trimArgs("/i.mp4", "/o.mp4", 1, 2, true), concatArgs("/l.txt", "/o.mp3", true, true),
      audioArgs("/i.mp4", "/o.mp4", { mute: true }, true), audioArgs("/i.mp4", "/o.mp4", { audio: "/a.mp3" }, true), audioArgs("/i.mp4", "/o.mp4", {}, true),
      framesEveryArgs("/i.mp4", "/f-%d.jpg", 2, 5, true), frameAtArgs("/i.mp4", "/f.jpg", 1, true),
    ]
    for (const args of all) {
      const fs = args.indexOf("-fs")
      expect(fs).toBeGreaterThan(args.lastIndexOf("-i"))
      expect(fs).toBe(args.length - 3)
    }
  })

  it("reduces ffprobe's JSON to what an agent needs", () => {
    const summary = summarizeProbe(JSON.stringify({
      format: { format_name: "mov,mp4", duration: "4.5", size: "2048", bit_rate: "128000" },
      streams: [{ codec_type: "video", codec_name: "h264", width: 1280, height: 720, avg_frame_rate: "30000/1001" }, { codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000" }],
    }))
    expect(summary).toMatchObject({ container: "mov,mp4", durationSec: 4.5, sizeBytes: 2048, bitrateKbps: 128, streams: 2, video: { codec: "h264", width: 1280, height: 720, fps: 29.97 }, audio: { codec: "aac", channels: 2, sampleRate: 48000 } })
    expect(() => summarizeProbe("not json")).toThrow(MediaError)
  })
})

describe("media tools: confinement", () => {
  it("refuses inputs and outputs outside the chat's folders, private names and the profile", async () => {
    const tools = rig()
    expect(await tools.convert("c", { input: join(outside, "secret.mp4"), output: "o.mp4" })).toMatchObject({ ok: false })
    expect(await tools.convert("c", { input: "in.mp4", output: join(outside, "o.mp4") })).toMatchObject({ ok: false })
    expect(await tools.convert("c", { input: "in.mp4", output: "../escape.mp4" })).toMatchObject({ ok: false })
    expect(await tools.convert("c", { input: "in.mp4", output: join(profile, "x.mp4") })).toMatchObject({ ok: false })
    // private names are refused wherever they lie
    expect(await tools.convert("c", { input: "in.mp4", output: ".env.mp4" })).toMatchObject({ ok: false })
    expect(await tools.info("c", { path: "../outside/secret.mp4" })).toMatchObject({ ok: false })
    expect(existsSync(join(root, "escape.mp4"))).toBe(false)
    expect(existsSync(join(outside, "o.mp4"))).toBe(false)
    // Nothing reached ffmpeg for the refused ones.
    expect(ffmpegCalls()).toHaveLength(0)
  })

  it("a symlink cannot lead out of the project", async () => {
    symlinkSync(outside, join(project, "link"))
    const tools = rig()
    expect(await tools.convert("c", { input: "in.mp4", output: "link/o.mp4" })).toMatchObject({ ok: false })
    expect(await tools.info("c", { path: "link/secret.mp4" })).toMatchObject({ ok: false })
    expect(existsSync(join(outside, "o.mp4"))).toBe(false)
  })

  it("only media files can be created, and never the input itself", async () => {
    const tools = rig()
    expect(await tools.convert("c", { input: "in.mp4", output: "run.sh" })).toMatchObject({ ok: false, error: expect.stringContaining("media file") })
    expect(await tools.convert("c", { input: "in.mp4", output: "in.mp4", overwrite: true })).toMatchObject({ ok: false, error: expect.stringContaining("same file") })
    expect(await tools.audio("c", { input: "in.mp4", audio: "in2.mp4", output: "in2.mp4", overwrite: true })).toMatchObject({ ok: false })
  })

  it("never overwrites unless asked, and a failed run leaves nothing behind", async () => {
    const tools = rig()
    writeFileSync(join(project, "o.mp4"), "old")
    expect(await tools.convert("c", { input: "in.mp4", output: "o.mp4" })).toMatchObject({ ok: false, error: expect.stringContaining("overwrite") })
    expect(readFileSync(join(project, "o.mp4"), "utf8")).toBe("old")
    expect(await tools.convert("c", { input: "in.mp4", output: "o.mp4", overwrite: true })).toMatchObject({ ok: true, output: join(project, "o.mp4") })
    expect(readFileSync(join(project, "o.mp4"), "utf8")).toBe("media")

    const failing = rig(fakeRunner({ fail: "ffmpeg failed: boom" }))
    const result = await failing.convert("c", { input: "in.mp4", output: "fresh/o.mp4" })
    expect(result).toMatchObject({ ok: false, error: "ffmpeg failed: boom" })
    expect(readdirSync(join(project, "fresh"))).toEqual([])
  })

  it("starts ffmpeg with an argument array of real, confined paths (no shell, no relative names)", async () => {
    const tools = rig()
    await tools.convert("c", { input: "in.mp4", output: "sub/o.webm", width: 100 })
    const call = ffmpegCalls()[0]!
    expect(Array.isArray(call.args)).toBe(true)
    expect(call.args).toContain(join(project, "in.mp4"))
    const output = call.args[call.args.length - 1]!
    expect(output.startsWith(join(project, "sub"))).toBe(true)
    expect(existsSync(join(project, "sub", "o.webm"))).toBe(true)
  })
})

describe("media tools: each tool", () => {
  it("media_info answers with the probe summary", async () => {
    const tools = rig(fakeRunner({ probe: JSON.stringify({ format: { duration: "2", size: "10" }, streams: [{ codec_type: "video", codec_name: "vp9", width: 64, height: 48 }] }) }))
    const result = await tools.info("c", { path: "in.mp4" })
    expect(result).toMatchObject({ ok: true, durationSec: 2, video: { codec: "vp9", width: 64, height: 48 } })
    expect(calls[0]!.binary).toBe("ffprobe")
  })

  it("media_trim checks the times before it runs anything", async () => {
    const tools = rig()
    expect(await tools.trim("c", { input: "in.mp4", output: "t.mp4", start: "x", end: 3 })).toMatchObject({ ok: false })
    expect(await tools.trim("c", { input: "in.mp4", output: "t.mp4", start: 5, end: 3 })).toMatchObject({ ok: false, error: expect.stringContaining("after start") })
    expect(ffmpegCalls()).toHaveLength(0)
    expect(await tools.trim("c", { input: "in.mp4", output: "t.mp4", start: "0:01", end: "0:03.5" })).toMatchObject({ ok: true })
    expect(ffmpegCalls()[0]!.args).toEqual(expect.arrayContaining(["-ss", "1", "-to", "3.5"]))
  })

  it("media_frames needs a mode, caps the count, keeps the frames inside the folder and refuses an existing set", async () => {
    const tools = rig()
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "frames" })).toMatchObject({ ok: false })
    const ok = await tools.frames("c", { input: "in.mp4", outputDir: "frames", everySeconds: 2, max: FRAMES_MAX })
    expect(ok).toMatchObject({ ok: true })
    expect((ok as unknown as { files: string[] }).files.every((file) => file.startsWith(join(project, "frames")))).toBe(true)
    const framesCall = ffmpegCalls().find((call) => call.args.includes("fps=1/2"))!
    expect(framesCall.args).toEqual(expect.arrayContaining(["-frames:v", String(FRAMES_MAX)]))
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "frames", everySeconds: 2 })).toMatchObject({ ok: false, error: expect.stringContaining("already holds") })
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "../outside/frames", everySeconds: 2 })).toMatchObject({ ok: false })
    expect(existsSync(join(outside, "frames"))).toBe(false)
  })

  it("media_frames at: one run per time", async () => {
    const tools = rig()
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "at", at: [0, 1.5, 9] })).toMatchObject({ ok: true })
    const runs = ffmpegCalls().filter((call) => call.args.includes("-ss"))
    expect(runs.map((call) => call.args[call.args.indexOf("-ss") + 1])).toEqual(["0", "1.5", "9"])
  })

  it("media_concat writes a list of confined real paths into the scratch folder and removes it", async () => {
    const tools = rig()
    expect(await tools.concat("c", { inputs: ["in.mp4", join(outside, "secret.mp4")], output: "joined.mp4" })).toMatchObject({ ok: false })
    expect(await tools.concat("c", { inputs: ["in.mp4", "in2.mp4"], output: "joined.mp4" })).toMatchObject({ ok: true })
    const call = ffmpegCalls()[0]!
    const list = call.args[call.args.indexOf("-i") + 1]!
    expect(list.startsWith(profile)).toBe(true)
    expect(existsSync(list)).toBe(false)
    expect(existsSync(join(project, "joined.mp4"))).toBe(true)
  })

  it("media_audio wants exactly one change", async () => {
    const tools = rig()
    expect(await tools.audio("c", { input: "in.mp4", output: "a.mp4" })).toMatchObject({ ok: false })
    expect(await tools.audio("c", { input: "in.mp4", output: "a.mp4", mute: true, audio: "in2.mp4" })).toMatchObject({ ok: false })
    expect(await tools.audio("c", { input: "in.mp4", output: "a.mp4", mute: true })).toMatchObject({ ok: true })
    expect(await tools.audio("c", { input: "in.mp4", output: "b.mp4", volume: 2 })).toMatchObject({ ok: true })
  })

  it("a picture result carries the show_image hint; a missing ffmpeg is a clear error", async () => {
    const tools = rig()
    expect(await tools.convert("c", { input: "pic.png", output: "small.jpg", width: 10 })).toMatchObject({ ok: true, hint: expect.stringContaining("show_image") })
    const missing = rig(vi.fn(async () => { throw new MediaError("ffmpeg is not installed on this machine") }))
    expect(await missing.convert("c", { input: "in.mp4", output: "z.mp4" })).toMatchObject({ ok: false, error: "ffmpeg is not installed on this machine" })
  })
})

describe("media tools: hardening", () => {
  it("a text file (a playlist in disguise) is refused as input, and a file name with control characters too", async () => {
    writeFileSync(join(project, "list.mp4"), "#EXTM3U\n#EXTINF:1,\nhttp://10.0.0.5/x.ts\n")
    writeFileSync(join(project, "a.mp4\nb.mp4"), BINARY)
    const tools = rig()
    expect(await tools.convert("c", { input: "list.mp4", output: "o.mp4" })).toMatchObject({ ok: false, error: expect.stringContaining("text file") })
    expect(await tools.info("c", { path: "list.mp4" })).toMatchObject({ ok: false })
    expect(await tools.convert("c", { input: "a.mp4\nb.mp4", output: "o.mp4" })).toMatchObject({ ok: false, error: expect.stringContaining("control") })
    writeFileSync(join(project, "notes.txt"), BINARY)
    expect(await tools.info("c", { path: "notes.txt" })).toMatchObject({ ok: false, error: expect.stringContaining("not an image") })
    expect(calls).toHaveLength(0)
  })

  it("every input of every ffmpeg run is limited to files and pipes", async () => {
    const tools = rig()
    await tools.concat("c", { inputs: ["in.mp4", "in2.mp4"], output: "j.mp4" })
    await tools.audio("c", { input: "in.mp4", audio: "in2.mp4", output: "m.mp4" })
    await tools.info("c", { path: "in.mp4" })
    for (const call of calls.filter((entry) => entry.binary === "ffmpeg")) {
      call.args.forEach((arg, index) => {
        if (arg === "-i") expect(call.args.slice(index - 2, index)).toEqual(["-protocol_whitelist", "file,pipe"])
      })
    }
    expect(calls.find((entry) => entry.binary === "ffprobe")!.args).toEqual(expect.arrayContaining(["-protocol_whitelist", "file,pipe"]))
  })

  it("frames are written beside the output and moved in: a link left under a frame name is replaced, never written through", async () => {
    const gone = join(project, "gone.png")
    mkdirSync(join(project, "fr"))
    symlinkSync(gone, join(project, "fr", "frame-0001.png"))
    const tools = rig()
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "fr", everySeconds: 1 })).toMatchObject({ ok: false, error: expect.stringContaining("already holds") })
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "fr", everySeconds: 1, overwrite: true })).toMatchObject({ ok: true })
    expect(existsSync(gone)).toBe(false)
    expect(readFileSync(join(project, "fr", "frame-0001.png"), "utf8")).toBe("png")
    // ffmpeg never saw the final names, and no work folder is left behind.
    const out = ffmpegCalls()[0]!.args.at(-1)!
    expect(out).toContain(".frames-")
    expect(readdirSync(join(project, "fr")).filter((name) => name.startsWith("."))).toEqual([])
  })

  it("a frame-0001.png that is a link to an existing file does not move the frames folder", async () => {
    const target = join(project, "victim.png")
    writeFileSync(target, "precious")
    mkdirSync(join(project, "fr2"))
    symlinkSync(target, join(project, "fr2", "frame-0001.png"))
    const tools = rig()
    expect(await tools.frames("c", { input: "in.mp4", outputDir: "fr2", everySeconds: 1, overwrite: true })).toMatchObject({ ok: false, error: expect.stringContaining("is a link") })
    expect(readFileSync(target, "utf8")).toBe("precious")
    expect(ffmpegCalls()).toHaveLength(0)
  })

  it("at most two ffmpeg processes run at once in the whole server; a stopped caller leaves the queue", async () => {
    let active = 0
    let peak = 0
    const gates: Array<() => void> = []
    const task = () => withMediaSlot(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => gates.push(resolve))
      active -= 1
    })
    const all = Array.from({ length: 5 }, task)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(active).toBe(MEDIA_CONCURRENCY)
    const stop = new AbortController()
    const waiting = withMediaSlot(async () => "never", stop.signal)
    stop.abort()
    await expect(waiting).rejects.toThrow(/stopped/)
    let finished = false
    void Promise.all(all).then(() => { finished = true })
    while (!finished) { gates.splice(0).forEach((open) => open()); await new Promise((resolve) => setTimeout(resolve, 5)) }
    expect(peak).toBe(MEDIA_CONCURRENCY)
  })

  it("the whole call has a time budget: a frames loop cannot run for hours", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
      const slow = vi.fn(async (binary: MediaBinary, args: string[]) => {
        calls.push({ binary, args })
        vi.setSystemTime(Date.now() + 8 * 60_000)
        writeFileSync(args.at(-1)!, "png")
        return { stdout: "", stderr: "" }
      })
      const tools = rig(slow as unknown as MediaRunner)
      const result = await tools.frames("c", { input: "in.mp4", outputDir: "slowfr", at: [1, 2, 3, 4, 5, 6] })
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining("time budget") })
      expect(slow.mock.calls.length).toBeLessThan(6)
    } finally {
      vi.useRealTimers()
    }
  })
})
