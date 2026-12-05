// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { handlePasteEvent, LARGE_PASTE_THRESHOLD } from "./paste-text"

const KEY = "sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1"
const PEM = `-----BEGIN PRIVATE KEY-----\n${"MIIEvQIBADANBgkqhkiG9w0BAQEFAASC".repeat(200)}\n-----END PRIVATE KEY-----`

function pasteEvent(text: string) {
  const editable = document.createElement("div")
  editable.setAttribute("contenteditable", "true")
  document.body.appendChild(editable)
  const event = {
    clipboardData: { items: [], getData: (type: string) => (type === "text/plain" ? text : "") },
    preventDefault: vi.fn(),
    currentTarget: editable,
  }
  return { event: event as unknown as React.ClipboardEvent, editable, preventDefault: event.preventDefault }
}

let exec: ReturnType<typeof vi.fn>
beforeEach(() => {
  exec = vi.fn(() => true)
  ;(document as unknown as { execCommand: unknown }).execCommand = exec
})
afterEach(() => { document.body.innerHTML = "" })

describe("handlePasteEvent: secrets", () => {
  it("hands a pasted key to the secret offer and inserts nothing", () => {
    const { event, editable, preventDefault } = pasteEvent(KEY)
    const onSecretPaste = vi.fn()
    handlePasteEvent(event, vi.fn(), vi.fn(), onSecretPaste)
    expect(preventDefault).toHaveBeenCalled()
    expect(onSecretPaste).toHaveBeenCalledWith({ text: KEY, editable })
    expect(exec).not.toHaveBeenCalled()
    expect(editable.textContent).toBe("")
  })

  it("catches a key inside a sentence", () => {
    const { event } = pasteEvent(`use ${KEY} please`)
    const onSecretPaste = vi.fn()
    handlePasteEvent(event, vi.fn(), undefined, onSecretPaste)
    expect(onSecretPaste).toHaveBeenCalledTimes(1)
    expect(exec).not.toHaveBeenCalled()
  })

  it("checks a key before the large-paste file branch: a long private key is not written to a file", () => {
    expect(PEM.length).toBeGreaterThan(LARGE_PASTE_THRESHOLD)
    const { event } = pasteEvent(PEM)
    const addPastedText = vi.fn()
    const onSecretPaste = vi.fn()
    handlePasteEvent(event, vi.fn(), addPastedText, onSecretPaste)
    expect(onSecretPaste).toHaveBeenCalledTimes(1)
    expect(addPastedText).not.toHaveBeenCalled()
  })

  it("leaves ordinary text alone: inserted as text, large text still goes to a file", () => {
    const small = pasteEvent("hello world this is a normal sentence")
    const onSecretPaste = vi.fn()
    handlePasteEvent(small.event, vi.fn(), vi.fn(), onSecretPaste)
    expect(onSecretPaste).not.toHaveBeenCalled()
    expect(exec).toHaveBeenCalledWith("insertText", false, "hello world this is a normal sentence")

    const big = pasteEvent("lorem ipsum ".repeat(1000))
    const addPastedText = vi.fn()
    handlePasteEvent(big.event, vi.fn(), addPastedText, onSecretPaste)
    expect(addPastedText).toHaveBeenCalledTimes(1)
    expect(onSecretPaste).not.toHaveBeenCalled()
  })

  it("works as before when no secret handler is wired", () => {
    const { event } = pasteEvent(KEY)
    handlePasteEvent(event, vi.fn(), vi.fn())
    expect(exec).toHaveBeenCalledWith("insertText", false, KEY)
  })
})
