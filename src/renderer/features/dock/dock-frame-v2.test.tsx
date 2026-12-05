// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it } from "vitest"
import { DockFrameV2, type DockFrameV2Props } from "./dock-frame-v2"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ENGINE_CSS = readFileSync(join(process.cwd(), "src/renderer/features/dock/dock-engine.css"), "utf8")
// What dockview's own stylesheet does to every view of a group: it is `visible` whatever its ancestors are
const DOCKVIEW_CSS = ".dv-view.visible { visibility: visible; }"

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  document.head.querySelectorAll("style[data-test]").forEach((n) => n.remove())
})

async function mount(props: Partial<DockFrameV2Props>) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <DockFrameV2 open width={440} minWidth={320} maxWidth={900} onResize={() => {}} onResetWidth={() => {}} maximized={false} chatSide="left" {...props}>
        <div className="dv-view visible" data-probe="" />
      </DockFrameV2>,
    ),
  )
  return document.querySelector("[data-dock-frame]") as HTMLElement
}

function addCss(text: string) {
  const style = document.head.appendChild(document.createElement("style"))
  style.dataset.test = ""
  style.textContent = text
}

it("a closed or suspended frame is marked hidden, an open one is not", async () => {
  expect((await mount({ open: false })).hasAttribute("data-hidden")).toBe(true)
  await act(async () => root?.unmount())
  expect((await mount({ open: true, suspended: true })).hasAttribute("data-hidden")).toBe(true)
  await act(async () => root?.unmount())
  expect((await mount({ open: true })).hasAttribute("data-hidden")).toBe(false)
})

it("a closed dock paints nothing: dockview's own visible views stay hidden inside it (the ghost over the chat)", async () => {
  addCss(DOCKVIEW_CSS + ENGINE_CSS)
  const frame = await mount({ open: false })
  const probe = frame.querySelector("[data-probe]") as HTMLElement
  expect(getComputedStyle(probe).visibility).toBe("hidden")
  expect(getComputedStyle(probe).pointerEvents).toBe("none")
  await act(async () => root?.unmount())
  const open = await mount({ open: true })
  expect(getComputedStyle(open.querySelector("[data-probe]") as HTMLElement).visibility).toBe("visible")
})

it("without the rule the same dockview view does paint inside a hidden frame (the test sees the bug)", async () => {
  addCss(DOCKVIEW_CSS + ".invisible { visibility: hidden; }")
  const frame = await mount({ open: false })
  expect(getComputedStyle(frame.querySelector("[data-probe]") as HTMLElement).visibility).toBe("visible")
})
