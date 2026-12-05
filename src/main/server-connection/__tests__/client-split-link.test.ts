/**
 * Which calls the main-process client sends over the already-open WebSocket and which over HTTP
 * (src/main/server-connection/client.ts). Terminal keystrokes and resizes go with the subscriptions: one HTTP POST
 * per key meant a fresh ssh channel whenever keys outran a round trip.
 */
import { initTRPC } from "@trpc/server"
import { applyWSSHandler } from "@trpc/server/adapters/ws"
import type { AddressInfo } from "node:net"
import superjson from "superjson"
import { observable } from "@trpc/server/observable"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import WebSocket, { WebSocketServer } from "ws"
import { createServerClient, WS_MUTATION_PATHS, type ServerClient } from "../client"
import { answerTrpc } from "./trpc-fake-fetch"

const t = initTRPC.create({ transformer: superjson })
const wsCalls: string[] = []
const record = (path: string) => t.procedure.input((value: unknown) => value as Record<string, unknown>).mutation(({ input }) => {
  wsCalls.push(path)
  return { path, input }
})
const recordQuery = (path: string) => t.procedure.input((value: unknown) => value as Record<string, unknown>).query(({ input }) => {
  wsCalls.push(path)
  return { path, input }
})
const appRouter = t.router({
  terminal: t.router({ stream: t.procedure.subscription(() => observable(() => () => {})), write: record("terminal.write"), resize: record("terminal.resize"), kill: record("terminal.kill"), ack: recordQuery("terminal.ack") }),
  chats: t.router({ rename: record("chats.rename") }),
})

let wss: WebSocketServer
let client: ServerClient
const fetchCalls: string[] = []

beforeAll(async () => {
  wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/trpc-ws" })
  applyWSSHandler({ wss, router: appRouter, createContext: () => ({}) })
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()))
  const { port } = wss.address() as AddressInfo
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls.push(String(input))
    const paths = new URL(String(input)).pathname.split("/trpc/")[1]?.split(",") ?? []
    return answerTrpc(input, init, Object.fromEntries(paths.map((path) => [path, () => ({ over: "http" })])))
  })
  client = createServerClient({
    baseUrl: `http://127.0.0.1:${port}`,
    getToken: () => "t",
    fetch: fetchImpl as unknown as typeof fetch,
    WebSocket: WebSocket as unknown as typeof WebSocket,
    log: () => {},
  })
})

afterAll(async () => {
  await client.close()
  for (const socket of wss.clients) socket.terminate()
  wss.close()
})

/** Keep a subscription open, as the terminal does: the socket is lazy and only stays open for a subscriber. */
function openStream(): Promise<void> {
  return new Promise((resolve, reject) => {
    client.subscription("terminal.stream", "p", { onStarted: () => resolve(), onData: () => {}, onError: reject })
  })
}

describe("client split link", () => {
  beforeAll(async () => {
    await openStream()
  })

  it("names exactly the terminal input paths", () => {
    expect([...WS_MUTATION_PATHS].sort()).toEqual(["terminal.ack", "terminal.resize", "terminal.write"])
  })

  it("sends terminal.write, terminal.resize and terminal.ack over the WebSocket, in order, and nothing over HTTP", async () => {
    const results = await Promise.all([
      client.mutation("terminal.write", { paneId: "p", data: "a" }),
      client.mutation("terminal.write", { paneId: "p", data: "b" }),
      client.mutation("terminal.resize", { paneId: "p", cols: 80, rows: 24 }),
      client.mutation("terminal.write", { paneId: "p", data: "c" }),
      client.query("terminal.ack", { paneId: "p", end: 5 }),
    ])
    expect(results.map((r) => (r as { input: { data?: string } }).input.data ?? "other")).toEqual(["a", "b", "other", "c", "other"])
    expect(wsCalls).toEqual(["terminal.write", "terminal.write", "terminal.resize", "terminal.write", "terminal.ack"])
    expect(fetchCalls).toEqual([])
  })

  it("keeps every other mutation on HTTP", async () => {
    await client.mutation("chats.rename", { id: "1" })
    await client.mutation("terminal.kill", { paneId: "p" })
    expect(fetchCalls).toHaveLength(2)
    expect(wsCalls).not.toContain("chats.rename")
    expect(wsCalls).not.toContain("terminal.kill")
  })

  it("does not queue keys on a socket that is down: they go over HTTP (which fails fast when offline) instead of waiting for the reconnect", async () => {
    const wsBefore = wsCalls.length
    const httpBefore = fetchCalls.length
    for (const socket of wss.clients) socket.terminate()
    await new Promise((r) => setTimeout(r, 100))
    const results = await Promise.race([
      Promise.all(["a", "b", "c"].map((data) => client.mutation("terminal.write", { paneId: "p", data }))),
      new Promise<"hung">((r) => setTimeout(() => r("hung"), 800)),
    ])
    expect(results).not.toBe("hung")
    expect(results).toHaveLength(3)
    expect(fetchCalls.length).toBeGreaterThan(httpBefore) // one batched request
    expect(wsCalls.length).toBe(wsBefore)
  })
})
