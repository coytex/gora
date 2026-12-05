// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { LayerEmpty } from "./layer-empty"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const render = async (el: React.ReactElement) => {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(el))
}
const q = (sel: string) => document.querySelector<HTMLElement>(sel)

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("LayerEmpty", () => {
  it("the interface layer shows a title, a hint and the ask button", async () => {
    const onAsk = vi.fn()
    await render(<LayerEmpty layer="interface" onAsk={onAsk} />)
    expect(q("[data-testid=structure-layer-empty]")!.dataset.layer).toBe("interface")
    expect(q("[data-testid=structure-layer-empty]")!.textContent).toContain("Интерфейса пока нет")
    await act(async () => void q("[data-testid=structure-layer-ask]")!.click())
    expect(onAsk).toHaveBeenCalledTimes(1)
  })

  it("disables the button while asking", async () => {
    await render(<LayerEmpty layer="interface" onAsk={() => {}} asking />)
    expect((q("[data-testid=structure-layer-ask]") as HTMLButtonElement).disabled).toBe(true)
  })

  it("the links layer has no button", async () => {
    await render(<LayerEmpty layer="links" onAsk={() => {}} />)
    expect(q("[data-testid=structure-layer-empty]")!.dataset.layer).toBe("links")
    expect(q("[data-testid=structure-layer-empty]")!.textContent).toContain("Связей пока нет")
    expect(document.querySelector("button")).toBeNull()
  })
})
