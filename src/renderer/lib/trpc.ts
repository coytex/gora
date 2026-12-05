import { createTRPCReact } from "@trpc/react-query"
import { createTRPCClientProxy, createTRPCUntypedClient } from "@trpc/client"
import { ipcLink } from "trpc-electron/renderer"
import type { createLocalDesktopRouter } from "../../main/server-connection"
import superjson from "superjson"

/**
 * What the Electron IPC handler serves: the AppRouter plus the desktop-local
 * `runtimeTarget.*` namespace (server-runtime S9). In server mode the main
 * process swaps in a facade with the same procedure paths, so this type holds
 * for both targets; the renderer never knows where a procedure runs.
 */
export type RendererRouter = ReturnType<typeof createLocalDesktopRouter>

/**
 * React hooks for tRPC
 */
export const trpc = createTRPCReact<RendererRouter>()

/**
 * The one tRPC client of this window. Both the vanilla proxy below and the
 * React provider use it: trpc-electron keys in-flight requests by
 * `${webContents}-${frame}:${op.id}` and every tRPC client numbers its
 * operations from 1, so two clients sharing the IPC channel collide
 * ("Duplicate id") as soon as both hold the same id — e.g. a long-lived
 * subscription on each side. One client, one id sequence.
 */
export const trpcUntypedClient = createTRPCUntypedClient<RendererRouter>({
  links: [ipcLink({ transformer: superjson })],
})

/**
 * Vanilla client for use outside React components (stores, utilities)
 */
export const trpcClient = createTRPCClientProxy<RendererRouter>(trpcUntypedClient)
