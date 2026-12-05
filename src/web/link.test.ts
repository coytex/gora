import { TRPCClientError, createTRPCUntypedClient, type TRPCLink } from "@trpc/client"
import type { AnyRouter } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { describe, expect, it, vi } from "vitest"
import { createClientHandlers } from "./client-handlers"
import { webClientError } from "./errors"
import { createWebLink } from "./link"
import type { WebLogin } from "./session"
import { createWebTarget } from "./target"

const login: WebLogin = { token: "t", deviceId: "d1", serverId: "srv", profileId: "prof", protocolVersion: 1 }

/** A transport that records the paths it got and answers with them (or throws what `fail` says). */
function fakeTransport(fail?: (path: string) => unknown): { link: TRPCLink<AnyRouter>; paths: string[] } {
  const paths: string[] = []
  const link: TRPCLink<AnyRouter> = () => ({ op }) =>
    observable((emit) => {
      paths.push(`${op.type}:${op.path}`)
      const failure = fail?.(op.path)
      if (failure) emit.error(failure as never)
      else {
        emit.next({ result: { type: "data", data: { served: op.path, input: op.input } }, context: op.context })
        emit.complete()
      }
      return () => {}
    })
  return { link, paths }
}

function setup(fail?: (path: string) => unknown) {
  const transport = fakeTransport(fail)
  const target = createWebTarget({ login, fetchImpl: (async () => new Response("{}")) as never })
  const opened: string[] = []
  const transportEvents: unknown[] = []
  const web = createWebLink({
    getLogin: () => login,
    transport: transport.link,
    clientHandlers: createClientHandlers({
      target,
      call: async (_type, path) => ({ urls: ["https://example.com/login"], path }),
      openWindow: (url) => opened.push(url),
    }),
    onTransport: (event) => transportEvents.push(event),
  })
  const client = createTRPCUntypedClient<AnyRouter>({ links: [web.link] })
  return { client, paths: transport.paths, opened, transportEvents, target }
}

describe("web link: route classes", () => {
  it("sends a server procedure to the transport unchanged", async () => {
    const { client, paths } = setup()
    expect(await client.query("chats.list", { a: 1 })).toEqual({ served: "chats.list", input: { a: 1 } })
    expect(paths).toEqual(["query:chats.list"])
  })

  it("rewrites an alias to the server's own name", async () => {
    const { client, paths } = setup()
    await client.query("runtimeTarget.team.overview")
    await client.mutation("runtimeTarget.access.setRole", { deviceId: "x" })
    expect(paths).toEqual(["query:runtime.team.overview", "mutation:runtime.access.setRole"])
  })

  it("answers client decisions in the browser, never touching the transport", async () => {
    const { client, paths, target } = setup()
    const status = (await client.query("runtimeTarget.getTarget")) as { kind: string; serverId: string; profileId: string }
    expect(status).toMatchObject({ kind: "server", serverId: "srv", profileId: "prof" })
    expect(await client.query("runtimeTarget.getCapabilities")).toMatchObject({ kind: "server", localDatabase: false })
    expect(paths).toEqual([])
    expect(target.getStatus().status).toBe("connecting")
  })

  it("pushes target changes to a subscription", async () => {
    const { client, target } = setup()
    const seen: string[] = []
    const subscription = client.subscription("runtimeTarget.onTargetChanged", undefined, {
      onData: (value) => seen.push((value as { status: string }).status),
    })
    await Promise.resolve()
    target.report("connected")
    target.report("offline", "x")
    subscription.unsubscribe()
    expect(seen).toEqual(["connecting", "connected", "offline"])
  })

  it("opens links with window.open semantics and refuses unsafe schemes", async () => {
    const { client, opened } = setup()
    expect(await client.mutation("external.openExternal", "https://example.com/a")).toEqual({ success: true })
    expect(await client.mutation("external.openExternal", "javascript:alert(1)")).toEqual({ success: false })
    expect(await client.mutation("external.openExternal", "gora-asset://abcdef123456")).toEqual({ success: false })
    expect(opened).toEqual(["https://example.com/a"])
  })

  it("opens the sign-in link of a provider login session after asking the server for it", async () => {
    const { client, opened } = setup()
    expect(await client.mutation("providerConnect.openUrl", { id: "s1", index: 0 })).toEqual({ opened: true })
    expect(opened).toEqual(["https://example.com/login"])
  })

  it("hides a desktop-local procedure with WEB_UNAVAILABLE", async () => {
    const { client, paths } = setup()
    const error = await client.mutation("finder.driveConnect").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TRPCClientError)
    expect((error as TRPCClientError<AnyRouter>).data).toMatchObject({ code: "PRECONDITION_FAILED", cause: "WEB_UNAVAILABLE", path: "finder.driveConnect", phase: null })
    expect(paths).toEqual([])
  })

  it("starts a hidden subscription and never delivers", async () => {
    const { client } = setup()
    const onStarted = vi.fn()
    const onData = vi.fn()
    const subscription = client.subscription("previewHost.events", undefined, { onStarted, onData })
    await Promise.resolve()
    expect(onStarted).toHaveBeenCalled()
    expect(onData).not.toHaveBeenCalled()
    subscription.unsubscribe()
  })
})

describe("web link: transport failures", () => {
  it("turns a network failure into SERVER_OFFLINE and tells the target", async () => {
    const { client, transportEvents } = setup(() => TRPCClientError.from(new TypeError("Failed to fetch")))
    const error = (await client.query("chats.list").catch((e: unknown) => e)) as TRPCClientError<AnyRouter>
    expect(error.data).toMatchObject({ code: "PRECONDITION_FAILED", cause: "SERVER_OFFLINE" })
    expect(transportEvents).toContainEqual(expect.objectContaining({ kind: "offline" }))
  })

  it("turns a 401 into SERVER_UNAUTHENTICATED", async () => {
    const unauthorized = TRPCClientError.from({ error: { message: "no", code: -32001, data: { code: "UNAUTHORIZED", httpStatus: 401 } } } as never)
    const { client, transportEvents } = setup(() => unauthorized)
    const error = (await client.query("chats.list").catch((e: unknown) => e)) as TRPCClientError<AnyRouter>
    expect(error.data).toMatchObject({ cause: "SERVER_UNAUTHENTICATED" })
    expect(transportEvents).toContainEqual(expect.objectContaining({ kind: "unauthenticated" }))
  })

  it("keeps an ordinary procedure error as it came", async () => {
    const notFound = TRPCClientError.from({ error: { message: "nope", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404, cause: "X" } } } as never)
    const { client, transportEvents } = setup(() => notFound)
    const error = (await client.query("chats.get").catch((e: unknown) => e)) as TRPCClientError<AnyRouter>
    expect(error.data).toMatchObject({ code: "NOT_FOUND", cause: "X" })
    expect(transportEvents).not.toContainEqual(expect.objectContaining({ kind: "offline" }))
  })

  it("webClientError carries the facade's shape", () => {
    expect(webClientError("SERVER_OFFLINE", "x").data).toMatchObject({ code: "PRECONDITION_FAILED", cause: "SERVER_OFFLINE", httpStatus: 412 })
  })
})
