/**
 * Desktop facade router (server-runtime slice S9) against a small local router
 * and a fake server client: local target → the very same router object;
 * server target → forwarders reach the client with the same input,
 * desktop-local procedures still run locally, split → SPLIT_NOT_IMPLEMENTED,
 * offline → SERVER_OFFLINE, and the token never shows up in any serialized
 * response or error shape. Plain vitest.
 */
import { TRPCClientError } from "@trpc/client"
import { TRPCError } from "@trpc/server"
import { observable, type Unsubscribable } from "@trpc/server/observable"
import { getErrorShape } from "@trpc/server/unstable-core-do-not-import"
import { describe, expect, it, vi } from "vitest"
import { z } from "zod"
import type { RouteClass } from "../../../shared/route-manifest"
import { createLocalRendererContext, publicProcedure, router } from "../../lib/trpc"
import type { ServerConnectionState } from "../client"
import { createDesktopFacadeRouter, FACADE_CAUSE, type FacadeServerClient } from "../facade-router"

const TOKEN = "dev-token-SuperSecret-9f8e7d6c5b4a"

const localCalls: string[] = []
const localRouter = router({
  projects: router({
    list: publicProcedure.query(() => {
      localCalls.push("projects.list")
      return [{ id: "local-project" }]
    }),
    create: publicProcedure.input(z.object({ name: z.string(), at: z.date() })).mutation(({ input }) => {
      localCalls.push("projects.create")
      return { id: "local", ...input }
    }),
    openFolder: publicProcedure.mutation(() => {
      localCalls.push("projects.openFolder")
      return { canceled: true }
    }),
  }),
  external: router({
    copyPath: publicProcedure.input(z.object({ path: z.string() })).mutation(({ input }) => {
      localCalls.push("external.copyPath")
      return { ok: true, path: input.path }
    }),
  }),
  runs: router({
    attach: publicProcedure.input(z.object({ runId: z.string() })).subscription(() =>
      observable<number>((emit) => {
        localCalls.push("runs.attach")
        emit.next(1)
        emit.complete()
      }),
    ),
  }),
  mystery: router({
    thing: publicProcedure.query(() => "unclassified"),
  }),
})

const manifest: Record<string, RouteClass> = {
  "projects.list": "server",
  "projects.create": "server",
  "projects.openFolder": "split",
  "external.copyPath": "desktop-local",
  "runs.attach": "server",
  // mystery.thing deliberately unclassified
}

interface FakeClient extends FacadeServerClient {
  calls: Array<{ kind: string; path: string; input: unknown }>
  unsubscribed: number
  setState(state: ServerConnectionState, lastError?: string | null): void
  failNextWith(error: unknown): void
}

function fakeClient(initial: ServerConnectionState = "connected"): FakeClient {
  // The token lives in this closure exactly like in the real client; nothing
  // the fake returns may include it.
  const token = TOKEN
  let state = initial
  let lastError: string | null = null
  let nextError: unknown = null
  const client: FakeClient = {
    calls: [],
    unsubscribed: 0,
    getState: () => state,
    getLastError: () => lastError,
    setState(next, error = null) {
      state = next
      lastError = error
    },
    failNextWith(error) {
      nextError = error
    },
    async query(path, input) {
      client.calls.push({ kind: "query", path, input })
      if (nextError) {
        const error = nextError
        nextError = null
        throw error
      }
      return { path, input, authorized: token.length > 0 }
    },
    async mutation(path, input) {
      client.calls.push({ kind: "mutation", path, input })
      if (nextError) {
        const error = nextError
        nextError = null
        throw error
      }
      return { path, input }
    },
    subscription(path, input, observer): Unsubscribable {
      client.calls.push({ kind: "subscription", path, input })
      observer.onStarted?.()
      observer.onData({ path, n: 1 })
      observer.onData({ path, n: 2 })
      if (nextError) {
        const error = nextError
        nextError = null
        observer.onError(error)
      } else {
        observer.onComplete?.()
      }
      return {
        unsubscribe: () => {
          client.unsubscribed += 1
        },
      }
    },
  }
  return client
}

const ctx = () => createLocalRendererContext({ getWindow: () => null, windowId: 1 })

function shapeOf(facade: ReturnType<typeof createDesktopFacadeRouter<typeof localRouter>>, error: unknown, path: string) {
  expect(error).toBeInstanceOf(TRPCError)
  return getErrorShape({
    config: facade._def._config,
    error: error as TRPCError,
    type: "query",
    path,
    input: undefined,
    ctx: undefined,
  }) as { message: string; code: number; data: Record<string, unknown> }
}

function serverFacade(client: FakeClient) {
  return createDesktopFacadeRouter({
    localRouter,
    target: {
      kind: "server",
      serverId: "srv",
      profileId: "prof",
      deviceId: "dev",
      baseUrl: "http://127.0.0.1:4820",
      protocolVersion: 1,
    },
    serverClient: client,
    manifest,
    log: () => {},
  })
}

describe("createDesktopFacadeRouter", () => {
  it("returns the original router object for the local target (zero behavior change)", async () => {
    const facade = createDesktopFacadeRouter({ localRouter, target: { kind: "local" }, manifest })
    expect(facade).toBe(localRouter)
    const result = await facade.createCaller(ctx()).projects.list()
    expect(result).toEqual([{ id: "local-project" }])
    expect(localCalls).toContain("projects.list")
  })

  it("keeps exactly the local router's procedure paths and types for the server target", () => {
    const facade = serverFacade(fakeClient())
    const original = localRouter._def.procedures as unknown as Record<string, { _def: { type: string } }>
    const forwarded = facade._def.procedures as unknown as Record<string, { _def: { type: string } }>
    expect(Object.keys(forwarded).sort()).toEqual(Object.keys(original).sort())
    for (const path of Object.keys(original)) {
      expect(forwarded[path]!._def.type, path).toBe(original[path]!._def.type)
    }
    // Desktop-local procedures are the original objects; server ones are not.
    expect(forwarded["external.copyPath"]).toBe(original["external.copyPath"])
    expect(forwarded["projects.list"]).not.toBe(original["projects.list"])
    expect(facade._def._config).toBe(localRouter._def._config)
  })

  it("forwards server-classified queries and mutations with the same input", async () => {
    localCalls.length = 0
    const client = fakeClient()
    const caller = serverFacade(client).createCaller(ctx())

    const list = await caller.projects.list()
    expect(client.calls).toEqual([{ kind: "query", path: "projects.list", input: undefined }])
    expect(list).toEqual({ path: "projects.list", input: undefined, authorized: true })

    const at = new Date("2026-10-16T10:00:00Z")
    const created = await caller.projects.create({ name: "Demo", at })
    expect(client.calls[1]).toEqual({ kind: "mutation", path: "projects.create", input: { name: "Demo", at } })
    expect((client.calls[1]!.input as { at: Date }).at).toBe(at)
    expect(created).toEqual({ path: "projects.create", input: { name: "Demo", at } })
    expect(localCalls).toEqual([])
  })

  it("runs desktop-local procedures locally without touching the client", async () => {
    localCalls.length = 0
    const client = fakeClient()
    const caller = serverFacade(client).createCaller(ctx())
    const result = await caller.external.copyPath({ path: "/Users/owner/x" })
    expect(result).toEqual({ ok: true, path: "/Users/owner/x" })
    expect(localCalls).toEqual(["external.copyPath"])
    expect(client.calls).toEqual([])
  })

  it("refuses split procedures with SPLIT_NOT_IMPLEMENTED (and never calls the client)", async () => {
    localCalls.length = 0
    const client = fakeClient()
    const facade = serverFacade(client)
    let caught: unknown
    try {
      await facade.createCaller(ctx()).projects.openFolder()
    } catch (error) {
      caught = error
    }
    const shape = shapeOf(facade, caught, "projects.openFolder")
    expect(shape.data.code).toBe("PRECONDITION_FAILED")
    expect(shape.data.cause).toBe(FACADE_CAUSE.split)
    expect(shape.message).toContain("projects.openFolder")
    expect(client.calls).toEqual([])
    expect(localCalls).toEqual([])
  })

  it("refuses unclassified procedures with UNCLASSIFIED_ROUTE", async () => {
    const facade = serverFacade(fakeClient())
    let caught: unknown
    try {
      await facade.createCaller(ctx()).mystery.thing()
    } catch (error) {
      caught = error
    }
    expect(shapeOf(facade, caught, "mystery.thing").data.cause).toBe(FACADE_CAUSE.unclassified)
  })

  it("answers SERVER_OFFLINE while the server is unreachable, without calling it", async () => {
    const client = fakeClient("offline")
    client.setState("offline", "connect ECONNREFUSED 127.0.0.1:50123")
    const facade = serverFacade(client)
    let caught: unknown
    try {
      await facade.createCaller(ctx()).projects.list()
    } catch (error) {
      caught = error
    }
    const shape = shapeOf(facade, caught, "projects.list")
    expect(shape.data.code).toBe("PRECONDITION_FAILED")
    expect(shape.data.httpStatus).toBe(412)
    expect(shape.data.cause).toBe(FACADE_CAUSE.offline)
    expect(shape.message).toMatch(/unreachable/)
    expect(client.calls).toEqual([])

    client.setState("unauthenticated")
    try {
      await facade.createCaller(ctx()).projects.list()
    } catch (error) {
      caught = error
    }
    expect(shapeOf(facade, caught, "projects.list").data.cause).toBe(FACADE_CAUSE.unauthenticated)

    client.setState("version-mismatch")
    try {
      await facade.createCaller(ctx()).projects.list()
    } catch (error) {
      caught = error
    }
    expect(shapeOf(facade, caught, "projects.list").data.cause).toBe(FACADE_CAUSE.versionMismatch)
  })

  it("maps a transport failure during a call to SERVER_OFFLINE", async () => {
    const client = fakeClient("connected")
    const facade = serverFacade(client)
    client.failNextWith(TRPCClientError.from(new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })))
    let caught: unknown
    try {
      await facade.createCaller(ctx()).projects.list()
    } catch (error) {
      caught = error
    }
    const shape = shapeOf(facade, caught, "projects.list")
    expect(shape.data.cause).toBe(FACADE_CAUSE.offline)
    expect(client.calls).toHaveLength(1)
  })

  it("keeps the server's tRPC code, message and capability for a procedure error", async () => {
    const client = fakeClient("connected")
    const facade = serverFacade(client)
    client.failNextWith(
      new TRPCClientError("Cannot open a dialog on the server", {
        result: {
          error: {
            message: "Cannot open a dialog on the server",
            code: -32012,
            data: { code: "PRECONDITION_FAILED", httpStatus: 412, capability: "native.pickDirectory", path: "projects.create" },
          },
        },
      }),
    )
    let caught: unknown
    try {
      await facade.createCaller(ctx()).projects.create({ name: "x", at: new Date() })
    } catch (error) {
      caught = error
    }
    const shape = shapeOf(facade, caught, "projects.create")
    expect(shape.data.code).toBe("PRECONDITION_FAILED")
    expect(shape.data.capability).toBe("native.pickDirectory")
    expect(shape.data.remote).toBe(true)
    expect(shape.message).toBe("Cannot open a dialog on the server")

    client.failNextWith(
      new TRPCClientError("No such project", {
        result: { error: { message: "No such project", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } } },
      }),
    )
    try {
      await facade.createCaller(ctx()).projects.list()
    } catch (error) {
      caught = error
    }
    expect((caught as TRPCError).code).toBe("NOT_FOUND")
  })

  it("forwards subscriptions and only detaches the viewer on unsubscribe", async () => {
    const client = fakeClient("connected")
    const facade = serverFacade(client)
    const result = (await facade.createCaller(ctx()).runs.attach({ runId: "run-1" })) as ReturnType<typeof observable<unknown>>
    const received: unknown[] = []
    let completed = false
    const subscription = result.subscribe({
      next: (value) => received.push(value),
      complete: () => {
        completed = true
      },
    })
    expect(client.calls).toEqual([{ kind: "subscription", path: "runs.attach", input: { runId: "run-1" } }])
    expect(received).toEqual([
      { path: "runs.attach", n: 1 },
      { path: "runs.attach", n: 2 },
    ])
    expect(completed).toBe(true)
    subscription.unsubscribe()
    expect(client.unsubscribed).toBe(1)
    // Nothing but the subscription itself was ever sent (no cancel mutation).
    expect(client.calls.filter((call) => call.kind === "mutation")).toEqual([])
  })

  it("surfaces subscription errors with the facade's mapping", async () => {
    const client = fakeClient("connected")
    const facade = serverFacade(client)
    client.failNextWith(TRPCClientError.from(new TypeError("fetch failed")))
    const result = (await facade.createCaller(ctx()).runs.attach({ runId: "run-2" })) as ReturnType<typeof observable<unknown>>
    const errors: unknown[] = []
    result.subscribe({ error: (error) => errors.push(error) })
    expect(errors).toHaveLength(1)
    expect(shapeOf(facade, errors[0], "runs.attach").data.cause).toBe(FACADE_CAUSE.offline)
  })

  it("never lets the token into a serialized response or error shape", async () => {
    const client = fakeClient("connected")
    const facade = serverFacade(client)
    const caller = facade.createCaller(ctx())
    const serialized: string[] = []

    serialized.push(JSON.stringify(await caller.projects.list()))
    serialized.push(JSON.stringify(await caller.projects.create({ name: TOKEN.slice(0, 3), at: new Date(0) })))
    serialized.push(JSON.stringify(await caller.external.copyPath({ path: "/p" })))

    const failures: Array<() => Promise<unknown>> = [
      () => caller.projects.openFolder(),
      () => caller.mystery.thing(),
      () => {
        client.setState("offline", `tunnel down (${"not-the-token"})`)
        return caller.projects.list()
      },
      () => {
        client.setState("connected")
        client.failNextWith(TRPCClientError.from(new TypeError("fetch failed")))
        return caller.projects.list()
      },
      () => {
        client.failNextWith(
          new TRPCClientError("boom", {
            result: { error: { message: "boom", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } },
          }),
        )
        return caller.projects.list()
      },
    ]
    for (const [index, failure] of failures.entries()) {
      let caught: unknown
      try {
        await failure()
      } catch (error) {
        caught = error
      }
      expect(caught, `failure ${index}`).toBeInstanceOf(TRPCError)
      const error = caught as TRPCError
      serialized.push(JSON.stringify(shapeOf(facade, error, "x")))
      serialized.push(JSON.stringify({ message: error.message, code: error.code, cause: String(error.cause), stack: error.stack }))
    }
    for (const text of serialized) expect(text).not.toContain(TOKEN)
    expect(serialized.length).toBeGreaterThanOrEqual(13)
  })

  it("requires a client for a server target", () => {
    expect(() =>
      createDesktopFacadeRouter({
        localRouter,
        target: { kind: "server", serverId: "s", profileId: "p", deviceId: "d", baseUrl: "http://127.0.0.1:1", protocolVersion: 1 },
        manifest,
      }),
    ).toThrow(/server client/)
  })

  it("logs unclassified paths once at construction", () => {
    const log = vi.fn()
    createDesktopFacadeRouter({
      localRouter,
      target: { kind: "server", serverId: "s", profileId: "p", deviceId: "d", baseUrl: "http://127.0.0.1:1", protocolVersion: 1 },
      serverClient: fakeClient(),
      manifest,
      log,
    })
    expect(log.mock.calls.some(([message]) => String(message).includes("mystery.thing"))).toBe(true)
  })
})
