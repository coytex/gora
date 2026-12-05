// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { createElement } from "react"

vi.mock("../../../components/chat-markdown-renderer", () => ({
  ChatMarkdownRenderer: ({ content }: { content: string }) => createElement("div", { "data-markdown": "" }, content),
}))
vi.mock("../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))

import { AgentThinkingTool } from "./agent-thinking-tool"

const RAW = "Could restructure warmer style... perhaps a new palette and font, hmm"
const part = (state: string) => ({ type: "tool-Thinking", state, input: { text: RAW } })

describe("AgentThinkingTool", () => {
  it("keeps the raw stream folded while it streams and shows one short status line instead", () => {
    const html = renderToStaticMarkup(createElement(AgentThinkingTool, { part: part("input-streaming"), chatStatus: "streaming" }))
    expect(html).not.toContain("restructure")
    expect(html).not.toContain("palette")
    expect(html).toContain("Размышляю")
    expect(html).toContain("подбираю стили")
  })

  it("is folded when finished too, the header alone, without the first words of the raw stream", () => {
    const html = renderToStaticMarkup(createElement(AgentThinkingTool, { part: part("output-available"), chatStatus: "ready" }))
    expect(html).toContain("Размышление")
    expect(html).not.toContain("Could restructure")
    expect(html).not.toContain("hmm")
  })
})
