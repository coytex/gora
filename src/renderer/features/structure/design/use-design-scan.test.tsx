// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyDesignScan, type DesignScan } from "../../../../shared/design-scan"
import { useDesignScan } from "./use-design-scan"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ data: undefined as unknown, isError: false, isLoading: false, useQuery: vi.fn() }))
vi.mock("../../../lib/trpc", () => ({
  trpc: { design: { scan: { useQuery: (input: unknown, opts: unknown) => { h.useQuery(input, opts); return { data: h.data, isError: h.isError, isLoading: h.isLoading } } } } },
}))

type Result = ReturnType<typeof useDesignScan>
function run(projectId: string | null): Result {
  let out: Result | undefined
  function Probe() { out = useDesignScan(projectId); return null }
  const root = createRoot(document.createElement("div"))
  act(() => root.render(<Probe />))
  act(() => root.unmount())
  return out as Result
}

beforeEach(() => { h.data = undefined; h.isError = false; h.isLoading = false; h.useQuery.mockClear() })

describe("useDesignScan", () => {
  it("falls back to the empty scan and reports empty", () => {
    const r = run("p")
    expect(r.scan).toEqual(emptyDesignScan())
    expect(r.empty).toBe(true)
    expect(r.drift).toEqual([])
    expect(r.driftCounts["missing-in-code"]).toBe(0)
  })

  it("returns the stored scan with its drift and counts", () => {
    const scan: DesignScan = {
      ...emptyDesignScan(5), branch: "main",
      drift: [{ id: "a", status: "raw-value", subject: "f.tsx", message: "raw color" }, { id: "b", status: "raw-value", subject: "g.tsx", message: "raw size" }],
    }
    h.data = scan
    const r = run("p")
    expect(r.empty).toBe(false)
    expect(r.drift).toHaveLength(2)
    expect(r.driftCounts["raw-value"]).toBe(2)
  })

  it("is disabled without a project and passes loading and error through", () => {
    h.isLoading = true
    h.isError = true
    const r = run(null)
    expect(h.useQuery.mock.calls[0]![1]).toMatchObject({ enabled: false })
    expect(r.isLoading).toBe(true)
    expect(r.isError).toBe(true)
  })
})
