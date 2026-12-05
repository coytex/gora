// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { item } from "./structure-fixtures"
import { ROWS_STEP, StructureList } from "./structure-list"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("StructureList with a big plan", () => {
  const many = Array.from({ length: ROWS_STEP * 2 + 20 }, (_, i) => item(`endpoint:GET /r${i}`))
  const rows = () => document.querySelectorAll("[data-testid=structure-list] li").length
  const more = () => document.querySelector<HTMLElement>("[data-testid=structure-group-more]")

  it("shows the first rows of a group and grows by a step on request", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<StructureList items={many} grouped={false} selectedKey={null} onSelect={() => undefined} />))
    // the rows and the «show more» row
    expect(rows()).toBe(ROWS_STEP + 1)
    expect(more()!.textContent).toBe(`Показать ещё ${many.length - ROWS_STEP}`)
    await act(async () => void more()!.click())
    expect(rows()).toBe(ROWS_STEP * 2 + 1)
    await act(async () => void more()!.click())
    expect(rows()).toBe(many.length)
    expect(more()).toBeNull()
  })

  it("a small list has no «show more»", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<StructureList items={many.slice(0, 10)} grouped={false} selectedKey={null} onSelect={() => undefined} />))
    expect(rows()).toBe(10)
    expect(more()).toBeNull()
  })
})
