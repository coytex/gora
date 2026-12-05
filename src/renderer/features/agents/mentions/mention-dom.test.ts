// @vitest-environment jsdom
/**
 * A chip whose file is still uploading to the server, or could not be sent,
 * carries a path on this Mac. Such a chip is never part of the message.
 */
import { describe, expect, it } from "vitest"
import { hasPendingMentions, serializeContent, settleRestoredMentions, updateMentionNodes } from "./mention-dom"

function editor(...parts: Array<string | { id: string }>): HTMLElement {
  const root = document.createElement("div")
  for (const part of parts) {
    if (typeof part === "string") { root.appendChild(document.createTextNode(part)); continue }
    const chip = document.createElement("span")
    chip.setAttribute("data-mention-id", part.id)
    chip.setAttribute("contenteditable", "false")
    chip.appendChild(document.createElement("svg"))
    const label = document.createElement("span")
    label.textContent = part.id.split("/").pop() ?? ""
    chip.appendChild(label)
    root.appendChild(chip)
  }
  return root
}
const MAC = "file:external:/Users/owner/Downloads/report.pdf"
const SERVER = "file:external:/srv/gora/files/library/chat-attachments/report.pdf"

describe("mention chips in the serialized message", () => {
  it("serializes ordinary chips as before", () => {
    expect(serializeContent(editor("см. ", { id: "file:local:src/a.ts" }, " и ", { id: MAC }, " — что это?")))
      .toBe(`см. @[file:local:src/a.ts] и @[${MAC}] — что это?`)
  })

  it("leaves a chip out while its file is uploading, and sends the server path once it arrived", () => {
    const root = editor({ id: MAC }, " что за херня ? вместо справки")
    updateMentionNodes(root, MAC, { state: "uploading", title: "Загружается на сервер…" })
    expect(hasPendingMentions(root)).toBe(true)
    expect(serializeContent(root)).toBe(" что за херня ? вместо справки")
    expect(serializeContent(root)).not.toContain("/Users/")

    updateMentionNodes(root, MAC, { id: SERVER, state: null, title: null })
    expect(hasPendingMentions(root)).toBe(false)
    expect(serializeContent(root)).toBe(`@[${SERVER}] что за херня ? вместо справки`)
    expect(root.querySelector("[data-mention-id]")!.hasAttribute("title")).toBe(false)
  })

  it("never sends the path of a file that could not be delivered, and shows why on the chip", () => {
    const root = editor("вот ", { id: MAC }, { id: "file:local:b.ts" })
    updateMentionNodes(root, MAC, { state: "uploading" })
    updateMentionNodes(root, MAC, { state: "error", title: "Не удалось загрузить «report.pdf» на сервер: fetch failed" })
    expect(hasPendingMentions(root)).toBe(false)
    expect(serializeContent(root)).toBe("вот @[file:local:b.ts]")
    const chip = root.querySelector(`[data-mention-state="error"]`)!
    expect(chip.getAttribute("title")).toContain("fetch failed")
  })

  it("does not leave a chip uploading for ever after undo brings back an older DOM", () => {
    const root = editor({ id: MAC }, " текст")
    updateMentionNodes(root, MAC, { state: "uploading", title: "Загружается на сервер…" })
    const snapshot = root.innerHTML // what the undo stack holds
    updateMentionNodes(root, MAC, { id: SERVER, state: null, title: null }) // the upload finished
    root.innerHTML = snapshot // Cmd+Z
    settleRestoredMentions(root)
    expect(hasPendingMentions(root)).toBe(false)
    expect(serializeContent(root)).toBe(" текст")
    // An upload that is still running re-targets the restored chip when it finishes.
    updateMentionNodes(root, MAC, { id: SERVER, state: null, title: null })
    expect(serializeContent(root)).toBe(`@[${SERVER}] текст`)
  })

  it("updates every chip of the same file and nothing else", () => {
    const root = editor({ id: MAC }, " ", { id: MAC }, " ", { id: "file:local:b.ts" })
    updateMentionNodes(root, MAC, { state: "error" })
    expect(serializeContent(root)).toBe("  @[file:local:b.ts]")
    updateMentionNodes(root, "file:external:/nope", { state: "error" })
    expect(serializeContent(root)).toBe("  @[file:local:b.ts]")
  })
})
