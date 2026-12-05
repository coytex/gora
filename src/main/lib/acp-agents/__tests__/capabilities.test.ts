/** The capability record in the profile and the hook that fills it from the library's connection. */
import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"

let sqlite: Database.Database
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getSqlite: () => sqlite }))

import { capsFingerprint, observeAcpConnection, readAcpCaps, recordAuthRequired, recordInitialize, recordSession } from "../capabilities"
import real from "./fixtures/real-handshakes.json"

beforeEach(() => { sqlite = new Database(":memory:"); migrateDatabase(sqlite, REPO_MIGRATIONS_DIR) })
afterEach(() => sqlite.close())

describe("the record", () => {
  it("is kept per engine and read back whole", () => {
    expect(readAcpCaps("opencode")).toBeNull()
    recordInitialize("opencode", real.opencode.initialize, "fp1", 100)
    recordSession("opencode", real.opencode.sessionNew, 200)
    expect(readAcpCaps("opencode")).toMatchObject({ version: "1.19.6", loadSession: true, modes: ["build", "plan"], authenticated: true, checkedAt: 200, fingerprint: "fp1" })
    expect(readAcpCaps("acp:grok")).toBeNull()
  })

  it("a reconnect of the same binary keeps what a session said; a changed binary starts over", () => {
    recordInitialize("opencode", real.opencode.initialize, "fp1")
    recordSession("opencode", real.opencode.sessionNew)
    recordInitialize("opencode", real.opencode.initialize, "fp1")
    expect(readAcpCaps("opencode")).toMatchObject({ authenticated: true, modes: ["build", "plan"] })
    recordInitialize("opencode", real.opencode.initialize, "fp2")
    expect(readAcpCaps("opencode")).toMatchObject({ authenticated: null, modes: [] })
  })

  it("an agent that asked to sign in is recorded as signed out, and a later session as signed in", () => {
    recordInitialize("acp:grok", real.grok.initialize, "fp")
    recordAuthRequired("acp:grok")
    expect(readAcpCaps("acp:grok")!.authenticated).toBe(false)
    recordSession("acp:grok", { sessionId: "s" })
    expect(readAcpCaps("acp:grok")!.authenticated).toBe(true)
  })

  it("recording a session before any initialize is a no-op, not an error", () => {
    expect(recordSession("never", {})).toBeNull()
    recordAuthRequired("never")
    expect(readAcpCaps("never")).toBeNull()
  })

  it("fingerprints differ for different parts and never contain them", () => {
    expect(capsFingerprint(["/a/agy", "acp"])).not.toBe(capsFingerprint(["/b/agy", "acp"]))
    expect(capsFingerprint(["/a/agy"])).not.toContain("agy")
  })
})

describe("the connection hook", () => {
  const fakeConnection = (over: { newSession?: () => Promise<unknown> } = {}) => ({
    initialize: vi.fn(async () => real.opencode.initialize),
    newSession: vi.fn(over.newSession ?? (async () => real.opencode.sessionNew)),
  })

  it("sees the answers of a connection assigned later, the way the library creates it, and passes them on unchanged", async () => {
    const model: { connection: ReturnType<typeof fakeConnection> | null } = { connection: null }
    const seen: Record<string, unknown> = {}
    let initialized = 0
    observeAcpConnection(model, { onInitialize: (init) => { seen.init = init; initialized++ }, onSession: (session) => { seen.session = session } })
    const connection = fakeConnection()
    model.connection = connection
    expect(model.connection).toBe(connection)
    expect(await connection.initialize()).toBe(real.opencode.initialize)
    expect(await connection.newSession()).toBe(real.opencode.sessionNew)
    expect(seen).toEqual({ init: real.opencode.initialize, session: real.opencode.sessionNew })
    // The library resets it on cleanup and connects again.
    model.connection = null
    const again = fakeConnection()
    model.connection = again
    await again.initialize()
    expect(initialized).toBe(2)
  })

  it("wraps a connection that already exists, once per model", async () => {
    const connection = fakeConnection()
    const model = { connection }
    const calls: unknown[] = []
    observeAcpConnection(model, { onInitialize: (init) => calls.push(init) })
    observeAcpConnection(model, { onInitialize: () => calls.push("second observer") })
    await connection.initialize()
    expect(calls).toEqual([real.opencode.initialize])
  })

  it("reports a sign-in request and still rethrows the agent's error; any other error is not one", async () => {
    const model: { connection: unknown } = { connection: null }
    let auth = 0
    observeAcpConnection(model, { onAuthRequired: () => { auth++ } })
    const refusing = fakeConnection({ newSession: async () => { throw Object.assign(new Error("Authentication required"), { code: -32000 }) } })
    model.connection = refusing
    await expect((model.connection as typeof refusing).newSession()).rejects.toThrow("Authentication required")
    const broken = fakeConnection({ newSession: async () => { throw new Error("boom") } })
    model.connection = broken
    await expect((model.connection as typeof broken).newSession()).rejects.toThrow("boom")
    expect(auth).toBe(1)
  })

  it("a recording that throws never fails the connection", async () => {
    const connection = fakeConnection()
    observeAcpConnection({ connection }, { onInitialize: () => { throw new Error("db closed") } })
    await expect(connection.initialize()).resolves.toBe(real.opencode.initialize)
  })

  it("a model with no connection field to watch is left alone", () => {
    expect(() => observeAcpConnection(Object.freeze({}), { onInitialize: () => undefined })).not.toThrow()
    expect(() => observeAcpConnection(null, {})).not.toThrow()
  })
})

describe("library contract", () => {
  it("@mcpc-tech/acp-ai-provider still creates the connection the hook watches and calls the methods it wraps", async () => {
    const { readFileSync } = await import("node:fs")
    const { join, resolve } = await import("node:path")
    const root = resolve(import.meta.dirname, "../../../../..")
    const source = readFileSync(join(root, "node_modules/@mcpc-tech/acp-ai-provider/index.mjs"), "utf8")
    expect(source).toContain("this.connection = new ClientSideConnection(")
    expect(source).toContain("await this.connection.initialize(initConfig)")
    expect(source).toContain("this.connection.newSession(")
    expect(source).toContain("this.connection.setSessionMode(")
    expect(source).toContain("this.sessionResponse = await this.connection.newSession(")
    // `session/load` answers are dropped by the library, which is why modes also come from the record.
    expect(source).toContain("this.connection.loadSession(")
  })
})
