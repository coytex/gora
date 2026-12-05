// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { LayerSwitch } from "./layer-switch"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const render = async (props: Partial<Parameters<typeof LayerSwitch>[0]> = {}) => {
  const onChange = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<LayerSwitch value="server" onChange={onChange} showLabel ariaLabel="Слои" {...props} />))
  return onChange
}
const q = (sel: string) => document.querySelector<HTMLElement>(sel)
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel))

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("LayerSwitch", () => {
  it("renders three tabs and labels only the active one", async () => {
    await render({ value: "interface" })
    expect(qa("[role=tab]").map((b) => b.dataset.layer)).toEqual(["server", "interface", "links"])
    expect(qa("[data-testid=structure-layer-label]").map((l) => l.textContent)).toEqual(["Интерфейс"])
    expect(q("[data-testid=structure-layer-interface]")!.getAttribute("aria-selected")).toBe("true")
    expect(q("[data-testid=structure-layer-server]")!.getAttribute("aria-selected")).toBe("false")
  })

  it("hides the label when narrow", async () => {
    await render({ showLabel: false })
    expect(qa("[data-testid=structure-layer-label]").length).toBe(0)
  })

  it("click calls onChange", async () => {
    const onChange = await render()
    await act(async () => void q("[data-testid=structure-layer-links]")!.click())
    expect(onChange).toHaveBeenCalledWith("links")
  })

  it("arrow keys cycle", async () => {
    const onChange = await render({ value: "links" })
    const key = (k: string) => act(async () => void q("[role=tablist]")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })))
    await key("ArrowRight")
    expect(onChange).toHaveBeenLastCalledWith("server")
    await key("ArrowLeft")
    expect(onChange).toHaveBeenLastCalledWith("interface")
  })

  it("shows counts only where given", async () => {
    await render({ counts: { server: 12, interface: 0, links: null } })
    expect(q("[data-testid=structure-layer-server]")!.textContent).toBe("Сервер12")
    expect(q("[data-testid=structure-layer-interface]")!.textContent).toBe("0")
    expect(q("[data-testid=structure-layer-links]")!.querySelector("[data-testid=structure-layer-count]")).toBeNull()
  })
})
