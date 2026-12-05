/** A tRPC stand-in for the component tests: queries read `data[path]`, mutations are recorded in `calls` and answer `results[path]`. */
export interface TrpcMockState {
  data: Record<string, unknown>
  results: Record<string, unknown>
  calls: Array<[string, unknown]>
  fail: Record<string, unknown>
}
export function createTrpcMock(state: TrpcMockState) {
  const deep = (): unknown => new Proxy(function () {}, { get: () => deep(), apply: () => Promise.resolve(undefined) })
  const node = (path: string[]): unknown => new Proxy({}, {
    get: (_target, key: string) => {
      const name = path.join(".")
      if (key === "useQuery") return () => ({ data: state.data[name], isLoading: false, isFetching: false, isError: false, refetch: async () => ({}) })
      if (key === "useMutation") return (opts?: { onSuccess?: (r: unknown, v: unknown) => void; onError?: (e: unknown) => void }) => {
        const run = (input: unknown) => {
          state.calls.push([name, input])
          if (state.fail[name]) { opts?.onError?.(state.fail[name]); throw state.fail[name] }
          const result = typeof state.results[name] === "function" ? (state.results[name] as (i: unknown) => unknown)(input) : state.results[name]
          opts?.onSuccess?.(result, input)
          return result
        }
        return { isPending: false, variables: undefined, mutate: (input: unknown) => { try { run(input) } catch { /* handled by onError */ } }, mutateAsync: async (input: unknown) => run(input) }
      }
      if (key === "useUtils") return () => deep()
      return node([...path, key])
    },
  })
  return node([])
}
