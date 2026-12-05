// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { Provider, createStore } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mutate = vi.fn()
const invalidate = vi.fn()
const known: unknown[] = []
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ secrets: { list: { invalidate } } }),
    secrets: { list: { useQuery: () => ({ data: known }) } },
  },
  trpcClient: { secrets: { set: { mutate: (input: unknown) => mutate(input) } } },
}))

import { useSecretCapture, type SecretCapture } from "./use-secret-capture"
import { SecretCaptureOffer } from "../ui/secret-capture-popover"

const KEY = "sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1"
const OTHER = "ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6"

let root: Root | null = null
let exec: ReturnType<typeof vi.fn>
const editor = { insertMention: vi.fn(), focus: vi.fn() }
const api: { current: SecretCapture | null } = { current: null }

function Harness({ projectId }: { projectId: string | null }) {
  const capture = useSecretCapture({ editorRef: { current: editor as never }, projectId })
  api.current = capture
  return <SecretCaptureOffer capture={capture} />
}

async function mount(projectId: string | null = "p1") {
  const host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root!.render(<Provider store={createStore()}><Harness projectId={projectId} /></Provider>))
}
function editable() {
  const el = document.createElement("div")
  el.setAttribute("contenteditable", "true")
  document.body.appendChild(el)
  return el
}
const paste = (text: string) => act(async () => api.current!.onSecretPaste({ text, editable: editable() }))
const click = (label: string) => act(async () => {
  const button = Array.from(document.querySelectorAll("button")).find(b => b.textContent === label)
  if (!button) throw new Error(`no button ${label}`)
  button.click()
})
const typed = () => exec.mock.calls.map(c => c[2]).join("")

beforeEach(() => {
  exec = vi.fn(() => true)
  ;(document as unknown as { execCommand: unknown }).execCommand = exec
  mutate.mockReset().mockImplementation(async (input: { name: string }) => ({ name: input.name, last4: "Hf1a" }))
  editor.insertMention.mockReset()
  known.length = 0
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  api.current = null
  document.body.innerHTML = ""
})

describe("secret capture offer", () => {
  it("shows no offer until a key is pasted, then a prefilled name and project scope; never the value", async () => {
    await mount()
    expect(document.querySelector("[data-secret-offer]")).toBeNull()
    await paste(KEY)
    const offer = document.querySelector("[data-secret-offer]")!
    expect(offer).not.toBeNull()
    expect((offer.querySelector("input") as HTMLInputElement).value).toBe("ANTHROPIC_API_KEY")
    expect(offer.textContent).toContain("Anthropic")
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(api.current!.offer?.scope).toBe("project")
    expect(exec).not.toHaveBeenCalled()
  })

  it("saves through secrets.set and puts a chip, not the value, into the editor", async () => {
    await mount()
    await paste(KEY)
    await click("Сохранить как секрет")
    expect(mutate).toHaveBeenCalledWith({ name: "ANTHROPIC_API_KEY", value: KEY, scope: "project", projectId: "p1" })
    expect(editor.insertMention).toHaveBeenCalledWith(expect.objectContaining({ id: "secret:ANTHROPIC_API_KEY", label: "ANTHROPIC_API_KEY ••••Hf1a", type: "secret" }))
    expect(typed()).not.toContain(KEY)
    expect(document.querySelector("[data-secret-offer]")).toBeNull()
    expect(invalidate).toHaveBeenCalled()
  })

  it("keeps the text around the key: before, chip, after in order", async () => {
    await mount()
    await paste(`use ${KEY} please`)
    await click("Сохранить как секрет")
    expect(exec.mock.calls.map(c => c[2])).toEqual(["use ", " please"])
    expect(editor.insertMention).toHaveBeenCalledTimes(1)
  })

  it("offers a second key of the same paste after the first answer", async () => {
    await mount()
    await paste(`${KEY}\n${OTHER}`)
    await click("Сохранить как секрет")
    const input = document.querySelector("[data-secret-offer] input") as HTMLInputElement
    expect(input.value).toBe("GITHUB_TOKEN")
    await click("Сохранить как секрет")
    expect(mutate).toHaveBeenCalledTimes(2)
    expect(editor.insertMention).toHaveBeenCalledTimes(2)
    expect(typed()).not.toContain(OTHER)
  })

  it("lets the owner rename and switch scope; global when the chat has no project", async () => {
    await mount(null)
    await paste(KEY)
    expect(api.current!.offer).toMatchObject({ scope: "global", canProject: false })
    await act(async () => api.current!.setName("my key!"))
    expect(api.current!.offer?.name).toBe("MY_KEY_")
    await click("Сохранить как секрет")
    expect(mutate).toHaveBeenCalledWith({ name: "MY_KEY_", value: KEY, scope: "global" })
  })

  it("dedupes the suggested name against existing secrets and warns when replacing", async () => {
    known.push({ id: "1", scope: "global", projectId: null, name: "ANTHROPIC_API_KEY", last4: "abcd", createdAt: 0, updatedAt: 0, lastUsedAt: null })
    await mount()
    await paste(KEY)
    expect(api.current!.offer?.name).toBe("ANTHROPIC_API_KEY_2")
    await act(async () => api.current!.setName("ANTHROPIC_API_KEY"))
    await act(async () => api.current!.setScope("global"))
    expect(api.current!.offer?.replaces).toBe(true)
    expect(document.querySelector("[data-secret-offer]")!.textContent).toContain("будет заменено")
  })

  it("refuses an invalid or reserved name without calling the server", async () => {
    await mount()
    await paste(KEY)
    await act(async () => api.current!.setName("path"))
    expect(api.current!.offer?.problem).toBe("reserved")
    await act(async () => api.current!.save())
    expect(mutate).not.toHaveBeenCalled()
  })

  it("«Оставить как текст» inserts the raw paste; «Отмена» drops it", async () => {
    await mount()
    await paste(KEY)
    await click("Оставить как текст")
    expect(exec).toHaveBeenCalledWith("insertText", false, KEY)
    expect(mutate).not.toHaveBeenCalled()
    exec.mockClear()
    await paste(KEY)
    await click("Отмена")
    expect(exec).not.toHaveBeenCalled()
    expect(document.querySelector("[data-secret-offer]")).toBeNull()
  })

  it("shows a short error and keeps the offer when the server refuses; the message never echoes the value", async () => {
    mutate.mockRejectedValueOnce(new Error("RESERVED"))
    await mount()
    await paste(KEY)
    await click("Сохранить как секрет")
    const offer = document.querySelector("[data-secret-offer]")!
    expect(offer.querySelector("[role=alert]")).not.toBeNull()
    expect(offer.textContent).not.toContain(KEY)
    expect(editor.insertMention).not.toHaveBeenCalled()
  })

  it("queues a second paste made while the first offer is open", async () => {
    await mount()
    await paste(KEY)
    await paste(OTHER)
    expect((document.querySelector("[data-secret-offer] input") as HTMLInputElement).value).toBe("ANTHROPIC_API_KEY")
    await click("Отмена")
    expect((document.querySelector("[data-secret-offer] input") as HTMLInputElement).value).toBe("GITHUB_TOKEN")
  })
})
