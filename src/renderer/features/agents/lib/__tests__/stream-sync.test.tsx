/**
 * The streaming path stays cheap: per chunk the message sync touches only the changed message, the closed search
 * bar does nothing, the context meter is not recomputed per chunk and the shimmer is CSS, not a JS loop.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createStore } from "jotai"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { changedMessageIndices, getPerChatMessageKey, messageAtomFamily, syncMessagesWithStatusAtom, type Message } from "../../stores/message-store"
import { computeContextTokenData, STREAMING_TOKEN_REFRESH_MS } from "../use-context-token-data"
import { TextShimmer } from "../../../../components/ui/text-shimmer"
import { ChatSearchBar } from "../../search/chat-search-bar"

const read = (rel: string) => readFileSync(join(__dirname, "../../../../", rel), "utf8")

function msg(id: string, role: Message["role"], text: string): Message {
  return { id, role, parts: [{ type: "text", text }] }
}

describe("message sync fast path", () => {
  it("only the replaced (streaming) message is looked at; others keep their atom value object", () => {
    const store = createStore()
    const sub = "sub-fast-1"
    const history = Array.from({ length: 50 }, (_, i) => msg(`m${i}`, i % 2 ? "assistant" : "user", `text ${i}`))
    const sync = (messages: Message[], status = "streaming") => store.set(syncMessagesWithStatusAtom, { messages, status, subChatId: sub, updateGlobal: false })
    const first = [...history, msg("last", "assistant", "a")]
    sync(first)
    const before = history.map((m) => store.get(messageAtomFamily(getPerChatMessageKey(sub, m.id))))
    const next = [...history, msg("last", "assistant", "ab")]
    expect(changedMessageIndices(first, next)).toEqual([50])
    sync(next)
    history.forEach((m, i) => expect(store.get(messageAtomFamily(getPerChatMessageKey(sub, m.id)))).toBe(before[i]))
    expect(store.get(messageAtomFamily(getPerChatMessageKey(sub, "last")))?.parts?.[0].text).toBe("ab")
  })

  it("a new message, a removed message or a changed role takes the full path", () => {
    const a = [msg("1", "user", "x"), msg("2", "assistant", "y")]
    expect(changedMessageIndices(a, [...a, msg("3", "user", "z")])).toBeNull()
    expect(changedMessageIndices(a, [a[0]])).toBeNull()
    expect(changedMessageIndices(a, [a[0], msg("2", "user", "y")])).toBeNull()
    expect(changedMessageIndices(a, [a[0], msg("9", "assistant", "y")])).toBeNull()
  })

  it("appending a message after fast syncs still publishes the new id list", () => {
    const store = createStore()
    const sub = "sub-fast-2"
    const sync = (messages: Message[]) => store.set(syncMessagesWithStatusAtom, { messages, status: "ready", subChatId: sub, updateGlobal: false })
    const m1 = msg("a", "user", "q")
    sync([m1])
    sync([m1, msg("b", "assistant", "1")])
    sync([m1, msg("b", "assistant", "12")])
    sync([m1, msg("b", "assistant", "12"), msg("c", "user", "again")])
    expect(store.get(messageAtomFamily(getPerChatMessageKey(sub, "c")))?.parts?.[0].text).toBe("again")
    expect(store.get(messageAtomFamily(getPerChatMessageKey(sub, "b")))?.parts?.[0].text).toBe("12")
  })

  it("the last message is refreshed even when only its non-last parts changed in place", () => {
    const store = createStore()
    const sub = "sub-fast-3"
    const sync = (messages: Message[]) => store.set(syncMessagesWithStatusAtom, { messages, status: "streaming", subChatId: sub, updateGlobal: false })
    const user = msg("u", "user", "q")
    sync([user, { id: "a", role: "assistant", parts: [{ type: "text", text: "x" }, { type: "text", text: "tail" }] }])
    sync([user, { id: "a", role: "assistant", parts: [{ type: "text", text: "CHANGED" }, { type: "text", text: "tail" }] }])
    expect(store.get(messageAtomFamily(getPerChatMessageKey(sub, "a")))?.parts?.[0].text).toBe("CHANGED")
  })
})

describe("context meter during streaming", () => {
  it("computes the same numbers as before", () => {
    const data = computeContextTokenData([msg("1", "user", "x".repeat(400)), msg("2", "assistant", "y".repeat(400))], "local")
    expect(data.messageCount).toBe(2)
    expect(data.estimated).toBe(true)
    expect(data.totalInputTokens).toBe(200)
  })

  it("is refreshed on the throttle, not per chunk, and wired into the chat view", () => {
    expect(STREAMING_TOKEN_REFRESH_MS).toBeGreaterThanOrEqual(1000)
    const hook = read("features/agents/lib/use-context-token-data.ts")
    expect(hook).toContain("isStreaming && held")
    expect(read("features/agents/main/chat-view-inner.tsx")).toContain("useContextTokenData(messages, provider, isStreaming)")
  })
})

describe("closed search bar", () => {
  it("renders nothing and holds no debounce effect", () => {
    expect(renderToStaticMarkup(<ChatSearchBar messages={[msg("1", "user", "hello")]} />)).toBe("")
    const src = read("features/agents/search/chat-search-bar.tsx")
    const wrapper = src.slice(src.indexOf("export function ChatSearchBar"), src.indexOf("function OpenChatSearchBar"))
    expect(wrapper).not.toContain("useEffect")
    expect(wrapper).not.toContain("setTimeout")
  })
})

describe("TextShimmer", () => {
  it("is a CSS animation on a plain element, no motion library", () => {
    const html = renderToStaticMarkup(<TextShimmer as="span" duration={1.2}>Работаю</TextShimmer>)
    expect(html).toContain("gora-text-shimmer 1.2s linear infinite")
    expect(html).toContain("Работаю")
    expect(read("components/ui/text-shimmer.tsx")).not.toContain("motion/react")
    expect(read("styles/globals.css")).toContain("@keyframes gora-text-shimmer")
  })

  it("stays still until its delay passed", () => {
    expect(renderToStaticMarkup(<TextShimmer delay={1}>x</TextShimmer>)).not.toContain("animation")
  })
})
