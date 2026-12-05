/**
 * #18 of the Nov 8-9 usage review: a live API key pasted into a chat is
 * stored and replayed in plain text. The composer asks before sending text
 * that contains a key-shaped string, and waits for files still uploading.
 * The sample key is made up (a repeated pattern), never a real one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ confirm: vi.fn(async (_options: Record<string, unknown>) => true), info: vi.fn() }))
vi.mock("../../../components/ui/confirm-dialog", () => ({ confirmDialog: f.confirm }))
vi.mock("../../../lib/i18n", () => ({ translate: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key) }))
vi.mock("sonner", () => ({ toast: { info: f.info } }))
import { confirmSend, secretKindsIn } from "./send-guard"

const KEY = `sk-or-v1-${"0123456789abcdef".repeat(4)}`
const idle = { hasPendingMentions: () => false }

beforeEach(() => { f.confirm.mockReset(); f.confirm.mockResolvedValue(true); f.info.mockReset() })

describe("sending a message", () => {
  it("sends ordinary text without asking", async () => {
    for (const text of ["что за херня ? вместо справки", "используй модели кими", "@[file:external:/Users/owner/Downloads/report.md] посмотри", ""]) {
      expect(await confirmSend(idle, text)).toBe(true)
    }
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it("asks before sending a key-shaped string and names its kind, not the key", async () => {
    expect(await confirmSend(idle, `вот ключ ${KEY} используй его`)).toBe(true)
    expect(f.confirm).toHaveBeenCalledOnce()
    const options = f.confirm.mock.calls[0]![0]
    expect(options).toMatchObject({ title: "chat.secretGuard.title", confirmText: "chat.secretGuard.sendAnyway" })
    expect(String(options.description)).toContain('"kinds":"OpenRouter"')
    expect(JSON.stringify(options)).not.toContain(KEY)
  })

  it("does not send when the owner cancels", async () => {
    f.confirm.mockResolvedValue(false)
    expect(await confirmSend(idle, `OPENROUTER_API_KEY=${KEY}`)).toBe(false)
  })

  it("lists each kind once", () => {
    expect(secretKindsIn(`${KEY} ${KEY} ghp_${"aB3dE6gH9".repeat(4)}`)).toEqual(["OpenRouter", "GitHub"])
  })

  it("scans what was typed, not mention tokens", () => {
    // A quote mention carries arbitrary base64; a path may contain anything.
    expect(secretKindsIn(`@[quote:preview:${Buffer.from(KEY).toString("base64")}] и @[file:external:/tmp/${KEY}.txt]`)).toEqual([])
  })

  it("waits for a file that is still uploading, before anything else", async () => {
    expect(await confirmSend({ hasPendingMentions: () => true }, `текст ${KEY}`)).toBe(false)
    expect(f.info).toHaveBeenCalledWith("chat.input.attachStillUploading")
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it("works without an editor", async () => {
    expect(await confirmSend(null, "привет")).toBe(true)
  })
})
