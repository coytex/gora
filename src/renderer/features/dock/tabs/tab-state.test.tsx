// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { dockChatContentAtomFamily, dockChatContentWriteAtom } from "../dock-atoms"
import type { DockChatContent } from "../dock-model"
import { patchChanges } from "./chat-tab-store"
import { overviewCollapsedAtom, useChatContent } from "./tab-state"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
beforeEach(() => localStorage.clear())
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

type Update = (fn: (prev: DockChatContent) => DockChatContent) => void
let handle: { content: DockChatContent; update: Update }

function Probe({ chatId }: { chatId: string }) {
  const [content, update] = useChatContent(chatId)
  handle = { content, update }
  return null
}

async function render(store: ReturnType<typeof createStore>, chatId = "chat-1") {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <Probe chatId={chatId} />
      </Provider>,
    ),
  )
}

describe("useChatContent", () => {
  it("reads and writes the chat's record in the dock store", async () => {
    const store = createStore()
    await render(store)
    await act(async () => handle.update((prev) => patchChanges(prev, { selectedFile: "src/a.ts" })))
    expect(handle.content.changes?.selectedFile).toBe("src/a.ts")
    expect(store.get(dockChatContentAtomFamily("chat-1")).changes?.selectedFile).toBe("src/a.ts")
  })

  it("sees what the dock wrote (a reveal)", async () => {
    const store = createStore()
    await render(store)
    await act(async () =>
      store.set(dockChatContentWriteAtom, { chatId: "chat-1", update: (prev) => patchChanges(prev, { selectedFile: "src/b.ts" }) }),
    )
    expect(handle.content.changes?.selectedFile).toBe("src/b.ts")
  })

  it("skips a write that changes nothing: the chat does not move in the 200-chat window", async () => {
    const store = createStore()
    await render(store, "chat-1")
    await act(async () => handle.update((prev) => patchChanges(prev, { commitDraft: "x" })))
    // another chat becomes the newest one
    await act(async () =>
      store.set(dockChatContentWriteAtom, { chatId: "chat-2", update: (prev) => patchChanges(prev, { commitDraft: "y" }) }),
    )
    const before = localStorage.getItem("gora:dock:chat:v1")
    await act(async () => handle.update((prev) => patchChanges(prev, { commitDraft: "x" })))
    expect(localStorage.getItem("gora:dock:chat:v1")).toBe(before)
  })

  it("keeps chats apart", async () => {
    const store = createStore()
    await render(store, "chat-1")
    await act(async () => handle.update((prev) => patchChanges(prev, { commitDraft: "первый" })))
    expect(store.get(dockChatContentAtomFamily("chat-2"))).toEqual({})
  })
})

describe("overviewCollapsedAtom", () => {
  it("starts with nothing folded", () => {
    expect(createStore().get(overviewCollapsedAtom)).toEqual({})
  })
})
