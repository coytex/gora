import { operationArgsSchemas, type CommandEnvelope } from "../../../../shared/executor-protocol"
import { randomUUID } from "node:crypto"
import type { ExecutorCapabilityContext } from "../connection"
import type { DelegationVerifier, EffectiveScope } from "../delegation"
import type { GrantStore } from "../grant-store"
import { checkCapabilityAuthority } from "./authority"
import type { ExecutorAuditSink } from "../audit"
import { auditCapabilityOutcome } from "./outcome-audit"

export interface ExecutorBrowserPane {
  navigate(url: string): Promise<unknown>; click(selector: string): Promise<unknown>
  type(selector: string, text: string): Promise<unknown>; screenshot(): Promise<string>; close(): void
}
export interface BrowserCapabilityOptions {
  grants: Pick<GrantStore, "getStatus" | "registerOwnedWork">; delegations?: DelegationVerifier
  createPane(grantId: string): Promise<ExecutorBrowserPane>
  isPaused?(): boolean
  audit?: Pick<ExecutorAuditSink, "record">
}
interface PaneLease {
  promise: Promise<ExecutorBrowserPane>
  pane?: ExecutorBrowserPane
  retired: boolean
  closed: boolean
  unregister(): void
}
/** A grant owns its own ephemeral browser window/session; it cannot resolve or
 * execute code in the app renderer, trusted approval dialog or owner's browser. */
export class BrowserCapability {
  readonly #panes = new Map<string, PaneLease>()
  readonly #pauses = new Set<string>()
  #generation = 0
  #nextPane = 0
  constructor(readonly options: BrowserCapabilityOptions) {}
  async pause(context: { grantId: string; commandId: string }): Promise<void> {
    this.#pauses.add(`${context.grantId}:${context.commandId}`)
    ++this.#generation
    // Destroying the isolated native pane aborts its pending navigation, DOM
    // execution and capture. A delayed acquisition is retired before use too.
    let failure: unknown
    for (const [grantId, lease] of this.#panes) {
      try { this.#retire(grantId, lease) } catch (error) { failure = error }
    }
    if (failure) throw failure
  }
  async resume(context: { grantId: string; commandId: string; resumeAllowed: boolean }): Promise<void> {
    this.#pauses.delete(`${context.grantId}:${context.commandId}`)
  }
  #retire(grantId: string, lease: PaneLease): void {
    lease.retired = true
    if (this.#panes.get(grantId) === lease) this.#panes.delete(grantId)
    if (!lease.pane || lease.closed) return
    lease.pane.close()
    lease.closed = true
    lease.unregister()
  }
  async execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<{ ok: boolean; code?: string; data?: unknown }> {
    const status = this.options.grants.getStatus(command.grantId), grant = status.ok ? status.grant.grant : undefined, started = performance.now()
    let result: { ok: boolean; code?: string; data?: unknown }
    try { result = await this.#execute(command, scope, context) } catch { result = { ok: false, code: context?.signal.aborted ? "ABORTED" : "BROWSER_FAILED" } }
    await auditCapabilityOutcome(this.options.audit, grant, command, result, performance.now() - started)
    return result
  }
  async #execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<{ ok: boolean; code?: string; data?: unknown }> {
    const generation = this.#generation
    let lease: PaneLease | undefined
    const denied = () => context?.signal.aborted || generation !== this.#generation || lease?.retired ? "ABORTED" : this.#pauses.size || this.options.isPaused?.() ? "OWNER_HANDOFF" : checkCapabilityAuthority(this.options.grants, command, scope, this.options.delegations)
    const rejection = denied(); if (rejection) return { ok: false, code: rejection }
    if (!command.op.startsWith("browser.") || !["ui.browser", "computer.full"].includes(command.scope) || !operationArgsSchemas[command.op].safeParse(command.args).success) return { ok: false, code: "SCOPE_DENIED" }
    if (command.op === "browser.navigate") {
      const url = new URL(command.args.url)
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return { ok: false, code: "TARGET_NOT_ALLOWED" }
    }
    try {
      lease = this.#panes.get(command.grantId)
      if (!lease) {
        const mine: PaneLease = { promise: undefined!, retired: false, closed: false, unregister: () => {} }
        lease = mine
        mine.promise = Promise.resolve().then(() => this.options.createPane(command.grantId)).then(pane => {
          mine.pane = pane
          if (mine.retired) this.#retire(command.grantId, mine)
          return pane
        }, error => { if (this.#panes.get(command.grantId) === mine) this.#panes.delete(command.grantId); mine.unregister(); throw error })
        this.#panes.set(command.grantId, mine)
        mine.unregister = this.options.grants.registerOwnedWork(command.grantId, { id: `browser:${command.grantId}:${++this.#nextPane}`, kind: "browser-session", stop: async () => { this.#retire(command.grantId, mine); await mine.promise; this.#retire(command.grantId, mine); return { outcome: "ABORTED" } } })
      }
      const pane = await lease.promise, after = denied(); if (after) { this.#retire(command.grantId, lease); return { ok: false, code: after } }
      let data: unknown
      if (command.op === "browser.navigate") data = await pane.navigate(command.args.url)
      else if (command.op === "browser.click") data = await pane.click(command.args.selector)
      else if (command.op === "browser.type") data = await pane.type(command.args.selector, command.args.text)
      else data = { pngBase64Url: await pane.screenshot() }
      const final = denied(); return final ? { ok: false, code: final } : { ok: true, data }
    } catch { return { ok: false, code: denied() ?? "BROWSER_FAILED" } }
  }
}

export async function createElectronExecutorBrowserPane(grantId: string): Promise<ExecutorBrowserPane> {
  const { BrowserWindow } = await import("electron")
  const window = new BrowserWindow({ width: 1100, height: 760, title: "Gora — temporary agent browser", webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: `executor-${grantId}-${randomUUID()}`, webSecurity: true, allowRunningInsecureContent: false } })
  const contents = window.webContents, session = contents.session
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  session.on("will-download", event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: "deny" }))
  const web = (raw: string) => { try { const url = new URL(raw); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password } catch { return false } }
  contents.on("will-navigate", (event, url) => { if (!web(url)) event.preventDefault() })
  contents.on("will-redirect", (event, url) => { if (!web(url)) event.preventDefault() })
  const run = (body: string) => contents.executeJavaScript(`(() => { ${body} })()`, true)
  return {
    navigate: async url => { if (!web(url)) throw new Error("URL refused"); await window.loadURL(url); return { url: contents.getURL() } },
    click: selector => run(`const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Target missing'); element.click(); return {clicked:true};`),
    type: (selector, text) => run(`const element = document.querySelector(${JSON.stringify(selector)}); if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error('Editable target missing'); element.focus(); const setter = Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set; setter.call(element, ${JSON.stringify(text)}); element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true})); return {typed:true};`),
    screenshot: async () => (await contents.capturePage()).resize({ width: 1280 }).toPNG().toString("base64url"),
    close: () => { if (!window.isDestroyed()) window.destroy(); void session.clearStorageData() },
  }
}
