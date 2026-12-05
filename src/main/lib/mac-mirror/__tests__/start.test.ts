import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-mirror-start-test" }, shell: {}, ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: class { static getAllWindows() { return [] } static fromId() { return null } } }))

const { startMacMirror, configureMacMirror } = await import("../index")
const { MacMirrorService } = await import("../service")
const { makeStore } = await import("./helpers")

describe("startMacMirror", () => {
  it("applies finished work only for mirror projects, and ignores every other project", async () => {
    const { store } = makeStore()
    store.saveProject({ projectId: "mirror", macRoot: "/Users/o/App", deviceId: "d", importedAt: 1, baseCommit: "a", appliedCommit: "a", lastAppliedAt: null })
    const service = new MacMirrorService({ store, projectPath: () => null, isPrivate: () => false, projectIdOfChat: () => null, createFromUpload: async () => { throw new Error("no") }, creationStatus: () => null })
    const trigger = vi.spyOn(service, "trigger").mockResolvedValue(null)
    configureMacMirror(service)
    let listener: ((event: { projectId: string; chatId: string; undo: boolean }) => void) | undefined
    startMacMirror((l) => { listener = l }, { profileId: "profile-1" })
    listener!({ projectId: "ordinary", chatId: "c1", undo: false })
    expect(trigger).not.toHaveBeenCalled()
    listener!({ projectId: "mirror", chatId: "c2", undo: false })
    expect(trigger).toHaveBeenCalledWith("mirror", "c2")
    configureMacMirror(null)
  })
})
