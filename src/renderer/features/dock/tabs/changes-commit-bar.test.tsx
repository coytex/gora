// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../components/ui/tooltip"
import { ChangesCommitBar, type ChangesCommitBarProps } from "./changes-commit-bar"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(over: Partial<ChangesCommitBarProps> = {}) {
  const props: ChangesCommitBarProps = {
    message: "",
    onMessageChange: vi.fn(),
    selectedCount: 3,
    syncKind: "push",
    isBusy: false,
    isGenerating: false,
    onCommit: vi.fn(),
    onCommitAndPush: vi.fn(),
    ...over,
  }
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <TooltipProvider>
        <ChangesCommitBar {...props} />
      </TooltipProvider>,
    ),
  )
  return props
}

const button = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.startsWith(label))!
const field = () => document.querySelector<HTMLTextAreaElement>("textarea")!

it("has the message field and both buttons, without a count", async () => {
  await render()
  expect(field().getAttribute("placeholder")).toBe("Описание версии")
  expect(button("Сохранить версию").textContent).toBe("Сохранить версию")
  expect(button("Сохранить и отправить").textContent).toBe("Сохранить и отправить")
})

it("«Сохранить версию» and «Сохранить и отправить» call their own handlers", async () => {
  const props = await render()
  await act(async () => button("Сохранить версию").click())
  expect(props.onCommit).toHaveBeenCalledTimes(1)
  expect(props.onCommitAndPush).not.toHaveBeenCalled()
  await act(async () => button("Сохранить и отправить").click())
  expect(props.onCommitAndPush).toHaveBeenCalledTimes(1)
})

it("both buttons are off without a selection", async () => {
  await render({ selectedCount: 0 })
  expect(button("Сохранить версию").disabled).toBe(true)
  expect(button("Сохранить и отправить").disabled).toBe(true)
})

it("push waits while the remote is ahead, commit still works", async () => {
  await render({ syncKind: "pull" })
  expect(button("Сохранить версию").disabled).toBe(false)
  expect(button("Сохранить и отправить").disabled).toBe(true)
})

it("shows who is working while a commit runs", async () => {
  await render({ isBusy: true, isGenerating: true })
  expect(document.body.textContent).toContain("Пишу сообщение")
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  await render({ isBusy: true })
  expect(document.body.textContent).toContain("Сохраняю")
})

it("⌘↵ in the field commits, a plain Enter does not", async () => {
  const props = await render({ message: "fix" })
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  })
  expect(props.onCommit).not.toHaveBeenCalled()
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }))
  })
  expect(props.onCommit).toHaveBeenCalledTimes(1)
})
