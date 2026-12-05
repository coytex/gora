// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../components/ui/tooltip"
import type { TextSelectionSource } from "../context/text-selection-context"
import { QuickCommentInput } from "./quick-comment-input"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const source = { type: "diff", filePath: "src/a.ts", lineNumber: 3 } as unknown as TextSelectionSource

async function render(onSubmit = vi.fn()) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <TooltipProvider>
        <QuickCommentInput selectedText="const a = 1" source={source} rect={new DOMRect(10, 10, 100, 20)} onSubmit={onSubmit} onCancel={() => {}} />
      </TooltipProvider>,
    ),
  )
  return onSubmit
}

function sendButton() {
  return document.body.querySelector<HTMLButtonElement>('button[aria-label="Отправить"]')
}

describe("QuickCommentInput", () => {
  it("sends with an icon button named «Отправить», not a text label", async () => {
    const onSubmit = await render()
    const button = sendButton()
    expect(button).not.toBeNull()
    expect(button!.textContent).toBe("")
    expect(button!.disabled).toBe(true)

    const input = document.body.querySelector<HTMLInputElement>('input[placeholder="Ваш ответ"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "  поправь  ")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(sendButton()!.disabled).toBe(false)

    await act(async () => sendButton()!.click())
    expect(onSubmit).toHaveBeenCalledWith("поправь", "const a = 1", source)
  })
})
