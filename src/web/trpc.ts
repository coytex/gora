/**
 * The web build's `src/renderer/lib/trpc.ts` (swapped in by vite.web.config.ts, the original is the Electron one).
 *
 * Same exports, same RendererRouter type, so no renderer call site changes. The only difference is the link: the web
 * link of ./link.ts instead of `ipcLink`. One untyped client for the React provider and for the vanilla proxy.
 */
import { createTRPCReact } from "@trpc/react-query"
import { createTRPCClientProxy, createTRPCUntypedClient } from "@trpc/client"
import type { createLocalDesktopRouter } from "../main/server-connection"
import { createClientHandlers } from "./client-handlers"
import { getDirectUploads } from "./files"
import { tickets } from "./tickets"
import { createWebLink } from "./link"
import { getLogin } from "./session"
import { getWebTarget } from "./runtime"

/** What the Electron IPC handler serves; the web build keeps the type and answers it itself (see ./link.ts). */
export type RendererRouter = ReturnType<typeof createLocalDesktopRouter>

export const trpc = createTRPCReact<RendererRouter>()

const target = getWebTarget()

const webLink = createWebLink({
  getLogin,
  clientHandlers: createClientHandlers({
    target,
    call: (type, path, input) => (type === "query" ? trpcUntypedClient.query(path, input) : trpcUntypedClient.mutation(path, input)),
    uploads: getDirectUploads,
    previewTicket: (port) => tickets().previewTicket(port),
  }),
  onTransport: (event) => {
    if (event.kind === "ok") target.report("connected")
    else target.report(event.kind, event.message)
  },
})

export const trpcUntypedClient = createTRPCUntypedClient<RendererRouter>({ links: [webLink.link] })

export const trpcClient = createTRPCClientProxy<RendererRouter>(trpcUntypedClient)

/** Drop the socket (logout). */
export const closeWebTransport = webLink.close
