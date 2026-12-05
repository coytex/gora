import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { expect, it } from "vitest"
import { refreshClaudeModelCatalog } from "./claude-model-catalog-cache"

it("replaces a first in-flight account discovery and ignores its late result", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const queryKey = ["claude.models", { refresh: true }]
  let oldResolve!: (value: string[]) => void
  let newResolve!: (value: string[]) => void
  const oldRequest = new Promise<string[]>(resolve => { oldResolve = resolve })
  const newRequest = new Promise<string[]>(resolve => { newResolve = resolve })
  let requests = 0
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: () => ++requests === 1 ? oldRequest : newRequest,
    staleTime: Infinity,
  })
  const unsubscribe = observer.subscribe(() => {})
  try {
    expect(requests).toBe(1)
    expect(client.getQueryData(queryKey)).toBeUndefined()
    const refresh = refreshClaudeModelCatalog({
      cancel: () => client.cancelQueries({ queryKey }),
      invalidate: () => client.invalidateQueries({ queryKey }),
    })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(requests).toBe(2)
    newResolve(["new-account-model"])
    await refresh
    oldResolve(["old-account-model"])
    await Promise.resolve()
    expect(client.getQueryData(queryKey)).toEqual(["new-account-model"])
  } finally {
    oldResolve([])
    newResolve([])
    unsubscribe()
    client.clear()
  }
})
