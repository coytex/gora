import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({ availability: {} as any, query: {} as any, options: {} as any, input: undefined as unknown }))
vi.mock("./use-provider-availability", () => ({ useProviderAvailability: () => fixture.availability }))
vi.mock("../../../lib/trpc", () => ({ trpc: { claude: { models: { useQuery: (input: unknown, options: unknown) => { fixture.input = input; fixture.options = options; return fixture.query } } } } }))
import { useClaudeModels } from "./use-claude-models"
import { ClaudeModelCatalogStatus } from "../components/claude-model-catalog-status"

function readCatalog() {
  let catalog!: ReturnType<typeof useClaudeModels>
  function Probe() { catalog = useClaudeModels(); return <ClaudeModelCatalogStatus catalog={catalog} /> }
  const html = renderToStaticMarkup(<Probe />)
  return { catalog, html }
}

beforeEach(() => {
  fixture.availability = { data: { providers: { "claude-code": { available: true } }, customModel: null }, isLoading: false }
  fixture.query = { data: undefined, error: null, isLoading: true, isFetching: true, isSuccess: false, refetch: vi.fn().mockResolvedValue({}) }
})

describe("shared Claude discovery UI", () => {
  it("shows loading instead of an invented static catalog", () => {
    const { catalog, html } = readCatalog()
    expect(catalog.models).toEqual([])
    expect(catalog.isReady).toBe(false)
    expect(html).toContain("Загружаю модели Claude")
    expect(fixture.options.enabled).toBe(true)
    expect(fixture.input).toEqual({ refresh: true })
  })

  it("shows query failure and provides a real retry without exposing stale models", async () => {
    Object.assign(fixture.query, { data: { models: [{ id: "old-account-model", name: "Old" }], defaultModelId: "old-account-model" }, error: new Error("Session expired"), isLoading: false, isFetching: false })
    const { catalog, html } = readCatalog()
    expect(catalog.models).toEqual([])
    expect(catalog.defaultModelId).toBeNull()
    expect(html).toContain('role="alert"')
    expect(html).toContain("Session expired")
    expect(html).toContain("Повторить")
    await catalog.retry()
    expect(fixture.query.refetch).toHaveBeenCalledOnce()
  })

  it("returns the current account catalog exactly", () => {
    Object.assign(fixture.query, { data: { models: [{ id: "future[1m]", name: "Future 1M", description: "From account" }], defaultModelId: null }, isLoading: false, isFetching: false, isSuccess: true })
    const { catalog, html } = readCatalog()
    expect(catalog.models).toEqual([{ id: "future[1m]", name: "Future 1M", description: "From account", version: "" }])
    expect(catalog.isReady).toBe(true)
    expect(html).toBe("")
  })

  it("does not query the subscription catalog or leak cached options for a custom API", () => {
    fixture.availability.data.customModel = { model: "custom-model", baseUrl: "https://example.test" }
    fixture.query.data = { models: [{ id: "old", name: "Old" }] }
    const { catalog } = readCatalog()
    expect(fixture.options.enabled).toBe(false)
    expect(catalog.models).toEqual([])
    expect(catalog.isLoading).toBe(false)
  })

  it("hides the previous account catalog while an invalidated query is refetching", () => {
    Object.assign(fixture.query, { data: { models: [{ id: "old", name: "Old account" }], defaultModelId: "old" }, isLoading: false, isFetching: true, isSuccess: true })
    const { catalog, html } = readCatalog()
    expect(catalog.models).toEqual([])
    expect(catalog.defaultModelId).toBeNull()
    expect(catalog.isReady).toBe(false)
    expect(html).toContain("Загружаю модели Claude")
  })
})
