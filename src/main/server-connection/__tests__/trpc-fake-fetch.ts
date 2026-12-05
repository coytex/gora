/**
 * Test helper: answers `/trpc/<path>[,<path>…]` fetches the way the real server does (the desktop client reads
 * the streaming jsonl batch format), from plain handler functions. A handler may throw a TRPCError.
 */
import { initTRPC } from "@trpc/server"
import { fetchRequestHandler } from "@trpc/server/adapters/fetch"
import superjson from "superjson"

export type FakeTrpcHandlers = Record<string, (call: { input: unknown; headers: Headers }) => unknown | Promise<unknown>>

export function answerTrpc(input: RequestInfo | URL, init: RequestInit | undefined, handlers: FakeTrpcHandlers): Promise<Response> {
  const t = initTRPC.create({ transformer: superjson })
  const procedures: Record<string, unknown> = {}
  const mutation = init?.method === "POST"
  for (const [path, handler] of Object.entries(handlers)) {
    const base = t.procedure.input((value: unknown) => value)
    const run = ({ input: value, ctx }: { input: unknown; ctx: unknown }) => handler({ input: value, headers: (ctx as { headers: Headers }).headers })
    procedures[path.replaceAll(".", "_")] = mutation ? base.mutation(run) : base.query(run)
  }
  const router = t.router(procedures as never)
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  // The real paths contain dots (nested routers); the flat fake router names them with underscores.
  const url = new URL(raw)
  const request = new Request(url.href.replace(/\/trpc\/[^?]*/, (part) => part.replaceAll(".", "_")), init)
  return fetchRequestHandler({ endpoint: "/trpc", req: request, router, createContext: (() => ({ headers: request.headers })) as never })
}
