import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({ availability: {} as any, query: {} as any, options: {} as any }))
vi.mock("./use-provider-availability", () => ({ useProviderAvailability: () => fixture.availability }))
vi.mock("../../../lib/trpc", () => ({ trpc: { codex: { models: { useQuery: (_: unknown, options: unknown) => { fixture.options = options; return fixture.query } } } } }))
import { useCodexModels } from "./use-codex-models"
import { CodexModelCatalogStatus } from "../components/codex-model-catalog-status"

function read(enabled = true) {
  let catalog!: ReturnType<typeof useCodexModels>
  function Probe() { catalog = useCodexModels(enabled); return <CodexModelCatalogStatus catalog={catalog} /> }
  return { html: renderToStaticMarkup(<Probe />), catalog }
}
beforeEach(() => {
  fixture.availability = { data: { providers: { codex: { available: true } } }, isLoading: false }
  fixture.query = { data: undefined, error: null, isLoading: true, isFetching: true, isSuccess: false, refetch: vi.fn().mockResolvedValue({}) }
})
describe("shared dynamic Codex models", () => {
  it("shows loading without a fabricated catalogue", () => {
    const { catalog, html } = read()
    expect(catalog.models).toEqual([])
    expect(catalog.isReady).toBe(false)
    expect(html).toContain('role="status"')
    expect(fixture.options.enabled).toBe(true)
  })
  it("returns account IDs and names without replacing or appending effort", () => {
    Object.assign(fixture.query, { data: { models: [{ id: "future/ultra", name: "Future Ultra" }], defaultModelId: "future/ultra" }, isLoading: false, isFetching: false, isSuccess: true })
    const { catalog } = read()
    expect(catalog.models).toEqual([{ id: "future/ultra", name: "Future Ultra" }])
    expect(catalog.defaultModelId).toBe("future/ultra")
    expect(catalog.isReady).toBe(true)
  })
  it("exposes retry after discovery failure without offering stale account models", async () => {
    Object.assign(fixture.query, { data: { models: [{ id: "old", name: "Old" }], defaultModelId: "old" }, error: new Error("Account expired"), isLoading: false, isFetching: false })
    const { catalog, html } = read()
    expect(catalog.models).toEqual([])
    expect(catalog.defaultModelId).toBeNull()
    expect(html).toContain("Account expired")
    expect(html).toContain('role="alert"')
    await catalog.retry()
    expect(fixture.query.refetch).toHaveBeenCalledOnce()
  })
  it("hides cached models during a catalogue refresh", () => {
    Object.assign(fixture.query, { data: { models: [{ id: "old", name: "Old" }], defaultModelId: "old" }, isLoading: false, isFetching: true, isSuccess: true })
    expect(read().catalog.models).toEqual([])
  })
  it.each([false, true])("does not discover or expose a disabled provider (caller enabled %s)", (enabled) => {
    fixture.availability.data.providers.codex.available = false
    fixture.query.data = { models: [{ id: "old", name: "Old" }] }
    const { catalog } = read(enabled)
    expect(fixture.options.enabled).toBe(false)
    expect(catalog.models).toEqual([])
    expect(catalog.isLoading).toBe(false)
  })
})
