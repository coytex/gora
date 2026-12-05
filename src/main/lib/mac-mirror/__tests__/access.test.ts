import { describe, expect, it, vi } from "vitest"

const captured = vi.hoisted(() => ({ context: null as any, model: null as any, device: "" }))
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-mirror-access-test" }, shell: {}, ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: class { static getAllWindows() { return [] } static fromId() { return null } } }))
vi.mock("../../../../server/mac-executor/tool", () => ({
  requestMacAccess: async (client: any, _signer: unknown, context: unknown, model: unknown) => {
    captured.context = context
    captured.model = model
    captured.device = client.deviceId
    return { decision: "approved" }
  },
}))
vi.mock("../../../../server/mac-executor/delegation-signer", () => ({ ExecutorDelegationSigner: class {} }))
vi.mock("../../trpc/routers/runtime-services", () => ({
  getServerExecutorEndpoint: () => ({ identity: {}, ledger: {}, clientFor: (deviceId: string) => ({ deviceId }) }),
}))

const { requestMirrorFolderAccess, setMirrorProfileId } = await import("../access")

describe("the access request for one folder", () => {
  it("asks for files.rw on the mirror's Mac folder only, as this feature's own task", async () => {
    setMirrorProfileId("profile-1")
    const result = await requestMirrorFolderAccess({ deviceId: "mac-1", macRoot: "/Users/me/App", projectId: "p1" })
    expect(result).toEqual({ approved: true })
    expect(captured.device).toBe("mac-1")
    expect(captured.model.scopes).toEqual(["files.rw"])
    expect(captured.model.fileRoots).toEqual([{ path: "/Users/me/App", mode: "rw" }])
    expect(captured.model.uiTargets).toBeUndefined()
    expect(captured.context).toMatchObject({ profileId: "profile-1", ownerId: "profile-1", deviceId: "mac-1", taskId: "mac-mirror-p1" })
  })
})
