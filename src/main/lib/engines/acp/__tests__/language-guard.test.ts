import { describe, expect, it } from "vitest"
import { cjkShare, isMostlyCjk, languageRetryPrompt, lastOwnerText, ownerWritesNonCjk, recentOwnerText, ReplyLanguageGuard } from "../language-guard"

const text = (id: string, ...deltas: string[]) => [
  { type: "text-start", id }, ...deltas.map((delta) => ({ type: "text-delta", id, delta })), { type: "text-end", id },
] as any[]

describe("what counts as Chinese", () => {
  it("measures CJK among letters", () => {
    expect(isMostlyCjk("这是一个很长的中文回答")).toBe(true)
    expect(isMostlyCjk("Готово: файл `a.ts` исправлен 这")).toBe(false)
    expect(cjkShare("12345 ...")).toBe(0)
  })
  it("acts only for an owner who writes Cyrillic or Latin", () => {
    expect(ownerWritesNonCjk("зачем ты мне пишешь на китайском ?")).toBe(true)
    expect(ownerWritesNonCjk("fix the build")).toBe(true)
    expect(ownerWritesNonCjk("请用中文回答我的问题")).toBe(false)
    expect(ownerWritesNonCjk("ok")).toBe(false)
  })
  it("does not act when the owner asks for Chinese or writes any of it", () => {
    for (const asked of ["переведи на китайский: добрый день", "напиши приветствие по-китайски", "please translate this into Chinese", "reply in Chinese from now on"]) {
      expect(ownerWritesNonCjk(asked, asked)).toBe(false)
    }
    // Chinese the owner pasted into a Russian message.
    expect(ownerWritesNonCjk("что значит 你好 в этом тексте")).toBe(false)
    // A complaint about Chinese is not a request for it.
    for (const complaint of ["зачем ты мне пишешь на китайском ?", "why did you answer in Chinese, stop it", "не отвечай на китайском"]) {
      expect(ownerWritesNonCjk(complaint, complaint)).toBe(true)
    }
  })
  it("reminds in the owner's language and quotes the last message", () => {
    const prompt = languageRetryPrompt("привет как дела", "привет как дела")
    expect(prompt).toContain("Russian (Cyrillic)")
    expect(prompt).toContain("do not repeat tool calls")
    expect(prompt).toContain("привет как дела")
  })
  it("takes the owner's recent and last text from the transcript", () => {
    const messages = [1, 2, 3, 4].map((n) => ({ role: "user", parts: [{ type: "text", text: `m${n}` }] })).concat([{ role: "assistant", parts: [{ type: "text", text: "a" }] } as any])
    expect(recentOwnerText(messages)).toBe("m2\nm3\nm4")
    expect(lastOwnerText(messages)).toBe("m4")
  })
})

describe("ReplyLanguageGuard", () => {
  it("holds a text part until its first sentence is judged, then releases it whole and in order", () => {
    const guard = new ReplyLanguageGuard(true)
    const chunks = text("t1", "Готово, ", "я исправил ", "файл и проверил его.", " Ещё слова.")
    const out: any[] = []
    let held = 0
    for (const chunk of chunks) {
      const released = guard.push(chunk)
      expect(released).not.toBe("wrong")
      if ((released as any[]).length === 0) held++
      out.push(...(released as any[]))
    }
    expect(held).toBeGreaterThan(0)
    expect(out).toEqual(chunks)
  })

  it("reports a Chinese text part before anything of it is released", () => {
    const guard = new ReplyLanguageGuard(true)
    // The caller stops reading at "wrong" (the turn runs again on a new stream).
    const results: Array<"wrong" | any[]> = []
    for (const chunk of text("t1", "这是一个用来测试语言检查的", "很长的中文回答，请不要显示。")) {
      results.push(guard.push(chunk))
      if (results[results.length - 1] === "wrong") break
    }
    expect(results[results.length - 1]).toBe("wrong")
    expect(results.slice(0, -1).every((r) => Array.isArray(r) && r.length === 0)).toBe(true)
  })

  it("lets other parts pass at once, and judges a short part when the stream ends", () => {
    const guard = new ReplyLanguageGuard(true)
    const tool = { type: "tool-input-start", toolCallId: "c1" } as any
    expect(guard.push(tool)).toEqual([tool])
    expect(guard.push({ type: "text-start", id: "t" } as any)).toEqual([])
    expect(guard.push({ type: "text-delta", id: "t", delta: "ok" } as any)).toEqual([])
    expect((guard.flush() as any[]).map((c) => c.type)).toEqual(["text-start", "text-delta"])
  })

  it("does nothing when it is off", () => {
    const guard = new ReplyLanguageGuard(false)
    const chunk = { type: "text-start", id: "t" } as any
    expect(guard.push(chunk)).toEqual([chunk])
  })
})
