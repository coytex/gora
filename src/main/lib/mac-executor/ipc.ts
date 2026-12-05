import { join } from "node:path"
import type { BrowserWindow, IpcMainInvokeEvent } from "electron"
import { z } from "zod"
import { scopeSchema } from "../../../shared/executor-protocol"
import { isTrustedControlIpcUrl } from "../ipc-security"
import type { DesktopMacExecutor } from "./lifecycle"
import type { ExecutorLocalState } from "../../../shared/executor-protocol/local-api"

export function assertExecutorOwnerSender(event: IpcMainInvokeEvent, window: BrowserWindow | null, options: { appPath: string; packaged: boolean; devRendererUrl?: string }): void {
  if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || !isTrustedControlIpcUrl(event.senderFrame.url, { trustedRendererFilePaths: [join(options.appPath, "out", "renderer", "index.html")], devRendererUrl: options.packaged ? null : options.devRendererUrl })) throw new Error("Mac executor owner IPC rejected")
}
const decisionSchema = z.object({ requestId: z.string().max(128), approvalToken: z.string().length(43), decision: z.enum(["approved", "denied"]), durationMs: z.number().int().positive().optional(), scopes: z.array(scopeSchema).min(1).max(6).optional(), always: z.boolean().optional() }).strict()
type IpcMainLike = Pick<Electron.IpcMain, "handle" | "removeHandler">
export interface ExecutorIpcGateOptions {
  ipcMain: IpcMainLike
  app: { getAppPath(): string; isPackaged: boolean }
  getWindow: () => BrowserWindow | null
  devRendererUrl?: string
}
/** What the window shows until the executor has started: access off, nothing running. */
const STARTING_STATE: ExecutorLocalState = { enabled: false, connection: "stopped", grants: [], requests: [], handoffs: [] }
const START_WAIT_MS = 30_000

const actions: Record<string, (executor: DesktopMacExecutor, value: unknown) => unknown> = {
  "get-state": executor => executor.getState(),
  "access-decision": (executor, value) => executor.decide(decisionSchema.parse(value)),
  "stop": (executor, value) => executor.stop(z.string().min(1).max(256).optional().parse(value)),
  "stop-service": (executor, value) => executor.stopService(z.string().min(1).max(80).parse(value)),
  "dismiss-service": (executor, value) => executor.dismissService(z.string().min(1).max(80).parse(value)),
  "set-enabled": (executor, value) => executor.setEnabled(z.boolean().parse(value)),
  "restore": executor => executor.restoreAccess(),
  "pair": executor => executor.pair(),
  "unpair": executor => executor.unpair(),
  "open-permission": (executor, value) => executor.openPermission(z.enum(["accessibility", "screen-recording", "automation", "full-disk-access"]).parse(value)),
  "check-permissions": executor => executor.checkPermissions(),
  "finish-permission": executor => executor.finishPermission(),
  "acknowledge-stopped-work": (executor, value) => { const input = z.object({ grantId: z.string().min(1).max(256), workId: z.string().min(1).max(512) }).strict().parse(value); return executor.acknowledgeStoppedWork(input.grantId, input.workId) },
  "run-handoff": (executor, value) => executor.runHandoff(z.string().max(256).parse(value)),
  "finish-handoff": (executor, value) => executor.finishHandoff(z.string().max(256).parse(value)),
}

class ExecutorIpcGate {
  executor: DesktopMacExecutor | undefined
  getWindow: () => BrowserWindow | null
  readonly channels: string[] = []
  /** Settled when an executor attaches; replaced when it detaches. */
  #ready!: Promise<DesktopMacExecutor>
  #resolve!: (executor: DesktopMacExecutor) => void
  constructor(readonly options: ExecutorIpcGateOptions, readonly ownsHandlers: boolean) {
    this.getWindow = options.getWindow
    this.#arm()
    for (const [name, action] of Object.entries(actions)) {
      const channel = `executor:${name}`
      this.channels.push(channel)
      options.ipcMain.handle(channel, async (event, value) => {
        assertExecutorOwnerSender(event as IpcMainInvokeEvent, this.getWindow(), { appPath: options.app.getAppPath(), packaged: options.app.isPackaged, ...(options.devRendererUrl ? { devRendererUrl: options.devRendererUrl } : {}) })
        // The window can ask before the executor has started (it starts after the first paint):
        // the state is "off" for that moment, any other call waits for the start.
        if (!this.executor && name === "get-state") return structuredClone(STARTING_STATE)
        return action(this.executor ?? await this.#waitForStart(), value)
      })
    }
  }
  #arm(): void { this.#ready = new Promise(resolve => { this.#resolve = resolve }) }
  #waitForStart(): Promise<DesktopMacExecutor> {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Mac executor is still starting")), START_WAIT_MS); timer.unref?.() })
    return Promise.race([this.#ready, timeout]).finally(() => clearTimeout(timer))
  }
  attach(executor: DesktopMacExecutor, getWindow: () => BrowserWindow | null): () => void {
    this.executor = executor
    this.getWindow = getWindow
    const send = (state: ExecutorLocalState) => { const window = this.getWindow(); if (window && !window.isDestroyed()) window.webContents.send("executor:state", state) }
    const unsubscribe = executor.onState(send)
    this.#resolve(executor)
    // A window that asked while the executor was starting got the "off" placeholder: bring it up to date.
    send(executor.getState())
    return () => {
      unsubscribe()
      if (this.executor === executor) { this.executor = undefined; this.#arm() }
      if (this.ownsHandlers) this.dispose()
    }
  }
  dispose(): void {
    for (const channel of this.channels) this.options.ipcMain.removeHandler(channel)
    if (gate === this) gate = undefined
  }
}
let gate: ExecutorIpcGate | undefined

/**
 * Registers every `executor:*` handler NOW, before the first window loads, so a
 * renderer that asks early finds a handler ("off" while the executor starts)
 * instead of the error «No handler registered». The executor attaches later.
 */
export function installExecutorIpcGate(options: ExecutorIpcGateOptions): () => void {
  if (!gate) gate = new ExecutorIpcGate(options, false)
  const installed = gate
  return () => installed.dispose()
}

/**
 * Off the Mac there is no executor: the window API still answers, so nothing logs «No handler registered».
 * `get-state` is the «off» state, every other call is a no-op that resolves to undefined. The renderer does not
 * call these off the Mac (the preload exposes no `macExecutor` there); this only covers an old or foreign caller.
 */
export const EXECUTOR_IPC_CHANNELS: readonly string[] = Object.keys(actions).map(name => `executor:${name}`)
export function installUnsupportedExecutorIpc(ipcMain: Pick<Electron.IpcMain, "handle" | "removeHandler">): () => void {
  for (const channel of EXECUTOR_IPC_CHANNELS) {
    ipcMain.handle(channel, (_event, _value) => (channel === "executor:get-state" ? structuredClone(STARTING_STATE) : undefined))
  }
  return () => { for (const channel of EXECUTOR_IPC_CHANNELS) ipcMain.removeHandler(channel) }
}

/** Main-frame identity + exact app origin is checked on every invocation. Child
 * frames, browser panes, device API/tRPC and agent tools have no approval path. */
export async function registerExecutorIpc(executor: DesktopMacExecutor, getWindow: () => BrowserWindow | null): Promise<() => void> {
  if (!gate) {
    const { app, ipcMain } = await import("electron")
    if (!gate) gate = new ExecutorIpcGate({ ipcMain, app, getWindow, devRendererUrl: process.env.ELECTRON_RENDERER_URL }, true)
  }
  return gate.attach(executor, getWindow)
}
