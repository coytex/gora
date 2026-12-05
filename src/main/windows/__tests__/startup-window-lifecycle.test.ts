import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  created: [] as any[],
  allocate: vi.fn(),
  router: vi.fn(),
  ipc: vi.fn(),
  register: vi.fn(),
}))
vi.mock("electron", () => ({
  BrowserWindow: class {
    id = 1
    destroyed = false
    on = vi.fn()
    destroy = vi.fn(() => { this.destroyed = true })
    isDestroyed = () => this.destroyed
    loadFile = vi.fn(() => Promise.resolve())
    loadURL = vi.fn(() => Promise.resolve())
    webContents = { on: vi.fn(), once: vi.fn(), setWindowOpenHandler: vi.fn() }
    constructor(readonly options: unknown) { state.allocate(); state.created.push(this) }
  },
  ipcMain: { handle: vi.fn() },
  app: { isPackaged: true },
  Notification: {}, shell: {}, clipboard: {}, nativeImage: {}, dialog: {},
}))
vi.mock("trpc-electron/main", () => ({ createIPCHandler: state.ipc }))
vi.mock("../../bootstrap/domain-runtime", () => ({ startBackgroundRunners: vi.fn() }))
vi.mock("../../lib/trpc", () => ({ createLocalRendererContext: vi.fn(), setHeadlessWindowGetter: vi.fn() }))
vi.mock("../../server-connection", () => ({ createDesktopRouter: state.router, isLocalDatabaseAvailable: () => false }))
vi.mock("../../index", () => ({ getAuthManager: vi.fn(), getBaseUrl: vi.fn() }))
vi.mock("../../lib/git/watcher", () => ({ registerGitWatcherIPC: vi.fn() }))
vi.mock("../../lib/trpc/routers/claude", () => ({ hasActiveClaudeSessions: () => false, abortAllClaudeSessions: vi.fn() }))
vi.mock("../../lib/trpc/routers/codex", () => ({ hasActiveCodexStreams: () => false, abortAllCodexStreams: vi.fn() }))
vi.mock("../../lib/vscode-theme-scanner", () => ({ registerThemeScannerIPC: vi.fn() }))
vi.mock("../../lib/network-policy", () => ({ assertServiceUrlAllowed: vi.fn() }))
vi.mock("../window-manager", () => ({ windowManager: {
  register: state.register, count: () => state.created.length, getStableId: () => "main",
} }))
vi.mock("../document-close", () => ({ prepareDocumentWindows: vi.fn() }))
vi.mock("../files-ipc", () => ({ registerFilesIPC: vi.fn() }))
vi.mock("../chat-files-ipc", () => ({ registerChatFilesIPC: vi.fn() }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  state.created = []
  state.router.mockReset().mockReturnValue({ _def: "synthetic router" })
  state.ipc.mockReset().mockReturnValue({ attachWindow: vi.fn() })
  state.register.mockReset().mockReturnValue("main")
})

describe("main window preparation failures", () => {
  it("allocates and registers no window when the desktop router is not ready", async () => {
    const error = new Error("Server connection not initialized")
    state.router.mockImplementation(() => { throw error })
    const { createWindow } = await import("../main")
    expect(() => createWindow()).toThrow(error)
    expect(state.allocate).not.toHaveBeenCalled()
    expect(state.register).not.toHaveBeenCalled()
  })

  it("destroys an unregistered window when IPC initialization fails before loading", async () => {
    const error = new Error("Synthetic IPC initialization failure")
    state.ipc.mockImplementation(() => { throw error })
    const { createWindow } = await import("../main")
    expect(() => createWindow()).toThrow(error)
    expect(state.created).toHaveLength(1)
    expect(state.created[0].destroy).toHaveBeenCalledOnce()
    expect(state.register).not.toHaveBeenCalled()
    expect(state.created[0].loadFile).not.toHaveBeenCalled()
  })

  it("preserves the first main window ID, renderer hash and privileged preload settings", async () => {
    const { createWindow } = await import("../main")
    const window = createWindow()
    expect(state.router.mock.invocationCallOrder[0]).toBeLessThan(state.allocate.mock.invocationCallOrder[0])
    expect(state.ipc.mock.invocationCallOrder[0]).toBeLessThan(state.register.mock.invocationCallOrder[0])
    expect(state.register).toHaveBeenCalledExactlyOnceWith(window)
    expect(window.loadFile).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/renderer/index.html"), { hash: "windowId=main" })
    expect(state.created[0].options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: "persist:main", preload: expect.stringContaining("/preload/index.js") })
  })
})

const window = () => ({
  isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => false),
  restore: vi.fn(), focus: vi.fn(),
})

describe("second-instance runtime readiness", () => {
  it("coalesces early requests and focuses exactly the normal initial window after readiness", async () => {
    const { createStartupWindowLifecycle } = await import("../startup-window-lifecycle")
    const initial = window(), other = window()
    const createWindow = vi.fn(() => other), getWindows = vi.fn(() => [other])
    const lifecycle = createStartupWindowLifecycle({ createWindow, getWindows })
    lifecycle.onSecondInstance(); lifecycle.onSecondInstance(); lifecycle.onSecondInstance()
    expect(createWindow).not.toHaveBeenCalled()
    expect(initial.focus).not.toHaveBeenCalled()
    expect(other.focus).not.toHaveBeenCalled()
    lifecycle.markReady(initial)
    lifecycle.markReady(initial)
    expect(initial.focus).toHaveBeenCalledOnce()
    expect(other.focus).not.toHaveBeenCalled()
    expect(createWindow).not.toHaveBeenCalled()
  })

  it("preserves normal initial startup and later existing-window restore or new-window creation", async () => {
    const { createStartupWindowLifecycle } = await import("../startup-window-lifecycle")
    const initial = window(), replacement = window()
    initial.isMinimized.mockReturnValue(true)
    const getWindows = vi.fn(() => [initial]), createWindow = vi.fn(() => replacement)
    const lifecycle = createStartupWindowLifecycle({ getWindows, createWindow })
    lifecycle.markReady(initial)
    expect(initial.focus).not.toHaveBeenCalled()
    lifecycle.onSecondInstance()
    expect(initial.restore).toHaveBeenCalledOnce()
    expect(initial.focus).toHaveBeenCalledOnce()
    getWindows.mockReturnValue([])
    lifecycle.onSecondInstance()
    expect(createWindow).toHaveBeenCalledOnce()
    expect(replacement.focus).not.toHaveBeenCalled()
  })

  it("cannot create or focus a window while runtime preparation has failed or remains pending", async () => {
    const { createStartupWindowLifecycle } = await import("../startup-window-lifecycle")
    const initial = window(), createWindow = vi.fn(() => initial)
    const lifecycle = createStartupWindowLifecycle({ createWindow, getWindows: () => [] })
    lifecycle.onSecondInstance()
    await Promise.resolve()
    lifecycle.onSecondInstance()
    expect(createWindow).not.toHaveBeenCalled()
    expect(initial.focus).not.toHaveBeenCalled()
  })
})
