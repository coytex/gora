// @vitest-environment jsdom
/** Consecutive images in a chat message render as one gallery with a navigable lightbox. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/trpc", () => ({
  trpc: { assets: { get: { useQuery: () => ({ data: null, isLoading: false }) } } },
  trpcUntypedClient: { mutation: vi.fn() },
}))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock("../mermaid-block", () => ({ MermaidBlock: () => null }))
vi.mock("../../lib/hooks/use-code-theme", () => ({ useCodeTheme: () => "github-light" }))
vi.mock("../../lib/themes/shiki-theme-loader", () => ({ highlightCode: async () => "" }))

import { ChatMarkdownRenderer } from "../chat-markdown-renderer"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(md: string) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ChatMarkdownRenderer content={md} />)
  })
}
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const img = (n: number) => `![shot ${n}](https://example.com/${n}.png)`

describe("image gallery", () => {
  it("groups blank-line separated images into one gallery", async () => {
    await render([1, 2, 3].map(img).join("\n\n"))
    const galleries = document.querySelectorAll("[data-chat-gallery]")
    expect(galleries.length).toBe(1)
    expect(galleries[0]!.getAttribute("data-count")).toBe("3")
    expect(document.querySelectorAll("[data-gallery-tile]").length).toBe(3)
  })

  it("renders one image as a single capped tile", async () => {
    await render(img(1))
    expect(document.querySelector("[data-chat-gallery]")?.getAttribute("data-count")).toBe("1")
    expect(document.querySelector("img")?.className).toContain("max-h-80")
  })

  it("keeps an image inside text inline", async () => {
    await render(`Вот ${img(1)} скрин`)
    expect(document.querySelector("[data-chat-gallery]")).toBeNull()
    expect(document.querySelectorAll("img").length).toBe(1)
  })

  it("shows +N on the last tile for 8 images", async () => {
    await render(Array.from({ length: 8 }, (_, i) => img(i + 1)).join("\n"))
    expect(document.querySelectorAll("[data-gallery-tile]").length).toBe(6)
    expect(document.querySelector("[data-gallery-more]")?.textContent).toBe("+3")
  })

  it("opens a lightbox on the clicked image and navigates with the arrows", async () => {
    await render([1, 2, 3].map(img).join("\n\n"))
    await click(document.querySelectorAll("[data-gallery-tile]")[1]!)
    const counter = () => document.querySelector("[data-lightbox-counter]")?.textContent
    expect(counter()).toBe("2 / 3")
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })) })
    expect(counter()).toBe("3 / 3")
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })) })
    expect(counter()).toBe("1 / 3")
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" })) })
    expect(counter()).toBe("3 / 3")
  })

  it("leaves images in a code fence as text", async () => {
    await render("```\n![a](https://example.com/a.png)\n\n![b](https://example.com/b.png)\n```")
    expect(document.querySelector("[data-chat-gallery]")).toBeNull()
    expect(document.querySelector("img")).toBeNull()
  })
})
