/** Voice messages through a stub transcriber, documents saved for the agent, files going back out. */
import { describe, expect, it } from "vitest"
import { TelegramApiError } from "../api"
import { assetIdsIn, collectOutgoingFiles, receiveAttachments } from "../files"
import type { ResolvedTarget } from "../port"
import type { Attachment } from "../router"
import { FakePort } from "./fake-port"

const target: ResolvedTarget = { kind: "project", targetId: "p", label: "P", chatId: "chat-1", subChatId: "s", cwd: "/w", projectPath: "/w", provider: "claude-code", model: null, mode: "agent", projectId: "p" }
const att = (kind: Attachment["kind"], fileId: string, name: string, size: number | null = 10): Attachment => ({ kind, fileId, name, mime: kind === "voice" ? "audio/ogg" : null, size })

const apiOf = (files: Record<string, Buffer | "missing">) => ({
  getFile: async (id: string) => { if (files[id] === undefined || files[id] === "missing") throw new TelegramApiError(400, "invalid file_id"); return { file_id: id, file_path: `f/${id}` } },
  downloadFile: async (path: string) => files[path.slice(2)] as Buffer,
}) as never

describe("receiveAttachments", () => {
  it("transcribes voice and audio, saves documents and photos, and reports what failed", async () => {
    const port = new FakePort()
    const heard: string[] = []
    port.transcriber = async (audio, mime) => { heard.push(`${mime}:${audio.toString()}`); if (audio.toString() === "BAD") throw new Error("down"); return audio.toString() === "SIL" ? "  " : "купи молоко" }
    const result = await receiveAttachments({
      api: apiOf({ v1: Buffer.from("OGG"), v2: Buffer.from("BAD"), v3: Buffer.from("SIL"), d1: Buffer.from("a,b"), p1: Buffer.from("JPG") }), port, target,
      attachments: [att("voice", "v1", "voice-1.ogg"), att("voice", "v2", "voice-2.ogg"), att("voice", "v3", "voice-3.ogg"), att("document", "d1", "data.csv"), att("photo", "p1", "photo-1.jpg"), att("document", "gone", "x.bin"), att("document", "big", "huge.zip", 30 * 1024 * 1024)],
    })
    expect(result.transcripts).toEqual([{ name: "voice-1.ogg", text: "купи молоко" }])
    expect(heard).toEqual(["audio/ogg:OGG", "audio/ogg:BAD", "audio/ogg:SIL"])
    expect(result.files).toEqual([{ name: "data.csv", path: "/scratch/chat-1/data.csv" }, { name: "photo-1.jpg", path: "/scratch/chat-1/photo-1.jpg" }])
    expect(result.failed).toEqual([{ name: "voice-2.ogg", reason: "transcribeFailed" }, { name: "voice-3.ogg", reason: "empty" }, { name: "x.bin", reason: "downloadFailed" }, { name: "huge.zip", reason: "tooBig" }])
  })
})

describe("outgoing files", () => {
  it("finds asset ids in an answer, once each, whatever the link shape", () => {
    expect(assetIdsIn("see [a](gora-asset://AbC123) and ![b](gora-asset:///xyz789) and [a again](gora-asset://abc123)")).toEqual(["abc123", "xyz789"])
    expect(assetIdsIn("no files here, http://example.com/gora-asset")).toEqual([])
  })

  it("sends only this chat's own assets and names those over 50 MB", async () => {
    const port = new FakePort()
    port.assets.set("mine1", { name: "a.pdf", mime: "application/pdf", data: Buffer.from("x"), chatId: "chat-1" })
    port.assets.set("theirs", { name: "b.pdf", mime: "application/pdf", data: Buffer.from("y"), chatId: "chat-2" })
    port.assets.set("huge1", { name: "big.bin", mime: "application/octet-stream", data: { length: 51 * 1024 * 1024 } as Buffer, chatId: "chat-1" })
    const { files, tooBig } = await collectOutgoingFiles(port, "chat-1", "[a](gora-asset://mine1) [b](gora-asset://theirs) [c](gora-asset://huge1) [d](gora-asset://nothere)")
    expect(files.map((f) => f.name)).toEqual(["a.pdf"])
    expect(tooBig).toEqual(["big.bin"])
  })
})
