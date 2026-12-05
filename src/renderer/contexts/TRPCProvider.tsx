import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { trpc, trpcUntypedClient } from "../lib/trpc"
import { installQueryPausing } from "../lib/query-pausing"
import { persistListQueries, restoreListCache, type PersistStorage } from "../lib/list-cache"

interface TRPCProviderProps {
  children: React.ReactNode
  /** Storage key of this profile's saved list cache; none while the profile is unresolved. */
  persistKey?: string
}

function listCacheStorage(): PersistStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

// Global query client instance for use outside React components
let globalQueryClient: QueryClient | null = null

export function getQueryClient(): QueryClient | null {
  return globalQueryClient
}

export function TRPCProvider({ children, persistKey }: TRPCProviderProps) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 5000,
          gcTime: 60_000,
          refetchOnWindowFocus: false,
          // Paused while the server link is down (installQueryPausing wires onlineManager to the server link), resumed once when it is back.
          networkMode: "online",
          retry: false,
        },
        mutations: {
          networkMode: "always",
          retry: false,
        },
      },
    })
    globalQueryClient = client
    // Lists saved by the last run are in the cache before the first render: folders and projects open at once.
    const storage = persistKey ? listCacheStorage() : null
    if (persistKey && storage) {
      try { restoreListCache(client, storage.getItem(persistKey)) } catch { /* unreadable: start empty */ }
    }
    return client
  })


  useEffect(() => {
    if (!persistKey) return
    return persistListQueries(queryClient, persistKey, listCacheStorage())
  }, [queryClient, persistKey])

  // Polls pause while the window is hidden or the server link is down, and queries pause (networkMode online)
  // while it is down (lib/query-pausing.ts owns focusManager and onlineManager; tunnel-online.ts only keeps isServerLinkDown).
  useEffect(() => installQueryPausing(), [])

  // Mounted with `key={profileKey}` (App): a remount creates a fresh client
  // and the unmounting one must not clobber it (server-runtime S10).
  useEffect(() => {
    return () => {
      if (globalQueryClient === queryClient) globalQueryClient = null
      queryClient.clear()
    }
  }, [queryClient])

  // One IPC client per window (see lib/trpc.ts): the vanilla `trpcClient`
  // and these hooks must share the request-id sequence trpc-electron keys
  // in-flight requests by. A profile change (remount) only needs a fresh
  // QueryClient; the main process already decides where procedures run.
  return (
    <trpc.Provider client={trpcUntypedClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider>
  )
}
