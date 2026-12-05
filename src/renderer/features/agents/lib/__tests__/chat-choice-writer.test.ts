import { beforeEach, describe, expect, it } from "vitest"
import type { ModelChoice } from "../../../../../shared/model-config"
import { hasUserPick, keepStoredLevel, latestChatChoice, noteServerChoice, resetChatChoiceWritersForTests, sameStoredChoice, writeChatChoice } from "../chat-choice-writer"

const claude = (model: string | null, over: Partial<ModelChoice> = {}): ModelChoice => ({ provider: "claude-code", model, effort: "normal", ...over })
const gate = () => { let open!: () => void; const wait = new Promise<void>((resolve) => { open = resolve }); return { wait, open } }

beforeEach(() => resetChatChoiceWritersForTests())

describe("a chat's own choice is written in order", () => {
  it("a provider switch followed by a model pick lands the model last, even when the first write is slow", async () => {
    const landed: Array<ModelChoice | null> = []
    const slow = gate()
    const first = writeChatChoice("s1", { provider: "kimi", model: null, effort: "normal" }, async (c) => { await slow.wait; landed.push(c) })
    // The model pick arrives while the provider write is still on the wire.
    const second = writeChatChoice("s1", { provider: "kimi", model: "k3", effort: "normal" }, async (c) => { landed.push(c) })
    slow.open()
    await Promise.all([first, second])
    expect(landed.map((c) => c?.model ?? null)).toEqual([null, "k3"])
    expect(latestChatChoice("s1")).toMatchObject({ model: "k3" })
  })

  it("only the newest waiting write is sent; a repeated identical write is skipped", async () => {
    const sent: string[] = []
    const slow = gate()
    const send = (label: string) => async (c: ModelChoice | null) => { if (label === "a") await slow.wait; sent.push(`${label}:${c?.model}`) }
    const a = writeChatChoice("s1", claude("a"), send("a"))
    const b = writeChatChoice("s1", claude("b"), send("b"))
    const c = writeChatChoice("s1", claude("c"), send("c"))
    const dup = writeChatChoice("s1", claude("c"), send("dup"))
    slow.open()
    await Promise.all([a, b, c, dup])
    expect(sent).toEqual(["a:a", "c:c"])
  })

  it("a failed write forgets the pick, so the next turn is not marked explicit", async () => {
    await writeChatChoice("s1", claude("a"), async () => { throw new Error("offline") })
    expect(hasUserPick("s1")).toBe(false)
    expect(latestChatChoice("s1")).toBeUndefined()
  })

  it("chats do not share a queue", async () => {
    const slow = gate()
    const sent: string[] = []
    const one = writeChatChoice("s1", claude("a"), async () => { await slow.wait; sent.push("s1") })
    await writeChatChoice("s2", claude("b"), async () => { sent.push("s2") })
    expect(sent).toEqual(["s2"])
    slow.open()
    await one
  })
})

describe("the explicit-pick mark", () => {
  it("is set by a pick here and cleared when the server shows a different choice", async () => {
    expect(hasUserPick("s1")).toBe(false)
    await writeChatChoice("s1", claude("opus"), async () => {})
    expect(hasUserPick("s1")).toBe(true)
    noteServerChoice("s1", claude("opus"))
    expect(hasUserPick("s1")).toBe(true)
    noteServerChoice("s1", { provider: "kimi", model: null, effort: "normal" })
    expect(hasUserPick("s1")).toBe(false)
  })

  it("a choice cleared back to the settings drops the mark", async () => {
    await writeChatChoice("s1", claude("opus"), async () => {})
    await writeChatChoice("s1", null, async () => {})
    expect(hasUserPick("s1")).toBe(false)
  })
})

describe("keepStoredLevel", () => {
  it("keeps the stored effort, level and ultra when another model of the same provider is picked", () => {
    const stored = claude("opus", { effort: "deep", level: "max", ultra: true })
    expect(keepStoredLevel(stored, claude("haiku"))).toEqual({ provider: "claude-code", model: "haiku", effort: "deep", level: "max", ultra: true })
  })
  it("a pick that names its own level, or another provider, stands as it is", () => {
    const stored = claude("opus", { effort: "deep" })
    expect(keepStoredLevel(stored, claude("haiku", { effort: "fast", level: "low" }))).toEqual(claude("haiku", { effort: "fast", level: "low" }))
    expect(keepStoredLevel(stored, { provider: "kimi", model: null, effort: "normal" })).toEqual({ provider: "kimi", model: null, effort: "normal" })
    expect(keepStoredLevel(null, claude("haiku"))).toEqual(claude("haiku"))
  })
  it("sameStoredChoice looks at the effort too", () => {
    expect(sameStoredChoice(claude("a"), claude("a", { effort: "deep" }))).toBe(false)
    expect(sameStoredChoice(null, null)).toBe(true)
  })
})
