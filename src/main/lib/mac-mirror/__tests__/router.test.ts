import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-mirror-router-test" }, shell: {}, ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: class { static getAllWindows() { return [] } static fromId() { return null } } }))

const { macMirrorRouter } = await import("../../trpc/routers/mac-mirror")
const { configureMacMirror } = await import("../../mac-mirror")
const { MacMirrorService } = await import("../../mac-mirror/service")
const { makeStore } = await import("../../mac-mirror/__tests__/helpers")

const ctxOf = (identity: unknown) => ({ identity, getWindow: () => null }) as never
const owner = ctxOf({ kind: "local-renderer", windowId: 1 })
const device = ctxOf({ kind: "device", deviceId: "d1" })
const agent = ctxOf({ kind: "agent", tokenId: "t1", scopes: ["tasks:read"] })

type CreateFn = (input: { name: string; uploadId: string }, waitMs: number) => Promise<{ opId: string; status: { status: "running" } }>
let createFromUpload: ReturnType<typeof vi.fn<CreateFn>>
let service: InstanceType<typeof MacMirrorService>
beforeEach(() => {
  const { store } = makeStore()
  createFromUpload = vi.fn<CreateFn>(async () => ({ opId: "op", status: { status: "running" } }))
  service = new MacMirrorService({ store, now: () => 5, projectPath: () => null, isPrivate: () => false, projectIdOfChat: () => null, createFromUpload, creationStatus: () => null })
  configureMacMirror(service)
})
afterEach(() => configureMacMirror(null))

describe("macMirror router", () => {
  it("an agent token (the hub's own tools included) can neither read, approve, decline nor complete a request", async () => {
    const id = (service.requestMirror({ chatId: "hub", path: "/Users/me/App" }) as { requestId: string }).requestId
    const caller = macMirrorRouter.createCaller(agent)
    await expect(caller.request({ requestId: id })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(caller.begin({ requestId: id })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(caller.decline({ requestId: id })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(caller.complete({ requestId: id, uploadId: "u", deviceId: "d" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(caller.undo({ projectId: "p", sessionId: "s" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(service.requestView(id)?.status).toBe("awaiting")
    expect(createFromUpload).not.toHaveBeenCalled()
  })

  it("the owner's window and devices read the card, and approval is one step, once", async () => {
    const id = (service.requestMirror({ chatId: "hub", path: "/Users/me/App" }) as { requestId: string }).requestId
    expect(await macMirrorRouter.createCaller(owner).request({ requestId: id })).toMatchObject({ id, status: "awaiting", macRoot: "/Users/me/App" })
    const view = await macMirrorRouter.createCaller(device).recordScan({ requestId: id, scan: { files: 1, bytes: 2, isGitRepo: false, skippedSecrets: [".env"], skippedOther: 0 } })
    expect(view?.scan?.skippedSecrets).toEqual([".env"])
    expect(await macMirrorRouter.createCaller(owner).begin({ requestId: id })).toEqual({ macRoot: "/Users/me/App", name: "App" })
    await expect(macMirrorRouter.createCaller(owner).begin({ requestId: id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  })

  it("a project is never created for a request that was not approved", async () => {
    const id = (service.requestMirror({ chatId: "hub", path: "/Users/me/App" }) as { requestId: string }).requestId
    await expect(macMirrorRouter.createCaller(owner).complete({ requestId: id, uploadId: "u", deviceId: "d" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
    await macMirrorRouter.createCaller(owner).decline({ requestId: id })
    await expect(macMirrorRouter.createCaller(owner).begin({ requestId: id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
    expect(createFromUpload).not.toHaveBeenCalled()
  })

  it("the desktop halves refuse on the server: there is no Mac folder to look at", async () => {
    await expect(macMirrorRouter.createCaller(owner).scan({ requestId: "r" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
    await expect(macMirrorRouter.createCaller(owner).approve({ requestId: "r" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  })

  it("an unknown request is NOT_FOUND on approval and null on read", async () => {
    expect(await macMirrorRouter.createCaller(owner).request({ requestId: "nope" })).toBeNull()
    await expect(macMirrorRouter.createCaller(owner).begin({ requestId: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})
