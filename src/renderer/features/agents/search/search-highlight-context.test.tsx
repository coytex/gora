import React, { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { createRequire } from "node:module"
import { Provider, createStore } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  SearchHighlightProvider,
  useSearchHighlight,
  useSearchQuery,
} from "./search-highlight-context"
import {
  chatSearchMatchesAtom,
  chatSearchOpenAtom,
  chatSearchQueryAtom,
  closeSearchAtom,
} from "./chat-search-atoms"

// jsdom is a root devDependency; no browser or network is needed.
const require = createRequire(import.meta.url)
const { JSDOM } = require("jsdom")

let dom: InstanceType<typeof JSDOM>
let root: ReturnType<typeof createRoot>
let host: HTMLElement

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://gora.test/",
  })
  vi.stubGlobal("window", dom.window)
  vi.stubGlobal("document", dom.window.document)
  vi.stubGlobal("navigator", dom.window.navigator)
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  host = dom.window.document.getElementById("root")!
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  vi.unstubAllGlobals()
})

describe("chat search provider subtree identity", () => {
  it("preserves expanded transcript state and scroll DOM when search opens and closes", async () => {
    const store = createStore()
    function Transcript() {
      const [expanded, setExpanded] = useState(false)
      const query = useSearchQuery()
      const highlights = useSearchHighlight("assistant-1", 7, "text")
      return (
        <div data-chat-container>
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            26 steps
          </button>
          {expanded && <div data-intermediate-text>Intermediate target</div>}
          <output data-query>{query}</output>
          <output data-highlights>{JSON.stringify(highlights)}</output>
        </div>
      )
    }
    await act(async () => root.render(
      <Provider store={store}>
        <SearchHighlightProvider><Transcript /></SearchHighlightProvider>
      </Provider>,
    ))
    const scroller = host.querySelector<HTMLElement>("[data-chat-container]")!
    const toggle = host.querySelector<HTMLButtonElement>("button")!
    await act(async () => toggle.click())
    scroller.scrollTop = 123

    await act(async () => store.set(chatSearchOpenAtom, true))

    expect(host.querySelector("[data-chat-container]")).toBe(scroller)
    expect(host.querySelector("button")).toBe(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(host.querySelector("[data-intermediate-text]")?.textContent).toBe("Intermediate target")
    expect(scroller.scrollTop).toBe(123)

    await act(async () => {
      store.set(chatSearchQueryAtom, "target")
      store.set(chatSearchMatchesAtom, [{
        id: "assistant-1:7:text:13",
        messageId: "assistant-1",
        partIndex: 7,
        partType: "text",
        offset: 13,
        length: 6,
      }])
    })
    expect(host.querySelector("[data-query]")?.textContent).toBe("target")
    expect(host.querySelector("[data-highlights]")?.textContent).toBe(
      '[{"offset":13,"length":6,"isCurrent":true,"indexInPart":0}]',
    )

    await act(async () => store.set(closeSearchAtom))

    expect(host.querySelector("[data-chat-container]")).toBe(scroller)
    expect(host.querySelector("button")).toBe(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(scroller.scrollTop).toBe(123)
    expect(host.querySelector("[data-query]")?.textContent).toBe("")
    expect(host.querySelector("[data-highlights]")?.textContent).toBe("[]")
  })

  it("does not update closed-search consumers when raw search data changes", async () => {
    const store = createStore()
    let renders = 0
    function Transcript() {
      renders++
      return <output>{useSearchQuery()}</output>
    }
    await act(async () => root.render(
      <Provider store={store}>
        <SearchHighlightProvider><Transcript /></SearchHighlightProvider>
      </Provider>,
    ))
    const closedRenders = renders

    await act(async () => {
      store.set(chatSearchQueryAtom, "new query")
      store.set(chatSearchMatchesAtom, [{
        id: "assistant-2:3:text:0",
        messageId: "assistant-2",
        partIndex: 3,
        partType: "text",
        offset: 0,
        length: 3,
      }])
    })

    expect(renders).toBe(closedRenders)
    expect(host.textContent).toBe("")
    await act(async () => store.set(chatSearchOpenAtom, true))
    expect(host.textContent).toBe("new query")

    await act(async () => store.set(closeSearchAtom))
    const closedAgainRenders = renders
    await act(async () => {
      store.set(chatSearchQueryAtom, "later query")
      store.set(chatSearchMatchesAtom, [])
    })
    expect(renders).toBe(closedAgainRenders)
    expect(host.textContent).toBe("")
  })
})
