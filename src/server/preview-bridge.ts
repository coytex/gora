/**
 * The server half of the preview tools: what `preview_*` does between an agent's call and the owner's Mac.
 *
 *  - `preview_server` runs here (the project's dev server lives on this server: the preview runner);
 *  - every other tool becomes one `preview.exec` for the owner's window, carried by the executor channel
 *    (the transport is runtime-capability-tools/service.ts `preview()`), one call at a time per chat;
 *  - addresses are checked against the project's ports before they leave; page text comes back wrapped as
 *    untrusted data and capped; screenshots are stored as files and the agent gets a path, never the bytes.
 *
 * No Mac connected, a Mac that is too old, a window without a preview: each answers its own honest code
 * (PREVIEW_OFFLINE, PREVIEW_UNSUPPORTED, PREVIEW_NOT_OPEN). There is no server-side browser to fall back on.
 */
import { randomBytes } from "node:crypto"
import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  PREVIEW_ERROR_HINTS,
  isPreviewErrorCode,
  previewExecArgsSchema,
  type PreviewErrorCode,
  type PreviewExecArgs,
  type PreviewExecOutcome,
} from "../shared/executor-protocol/preview"
import { isOpenAICompatibleProviderId } from "../shared/openai-compatible"
import type { PreviewRunnerStatus } from "../shared/preview-runner"
import { previewToolDefinitions, type PreviewToolName } from "../main/lib/preview-tools/definitions"
import { redactSecrets } from "./mac-executor/activity-log"
import { agentDockerPreviewFromEnv } from "../main/lib/preview/preview-ports"
import { desktopShotProblem, type AgentSnapOutcome } from "../main/lib/preview-results/agent-snaps"

export interface PreviewToolContext {
  parent: { runId: string; subChatId: string; chatId: string }
  provider: string
  signal?: AbortSignal
}

/** Carries one typed action to the owner's window and back. The production one is the capability service. */
export interface MacPreviewTransport {
  exec(context: PreviewToolContext, args: PreviewExecArgs): Promise<PreviewExecOutcome>
  /** A connected Mac that implements ui.preview exists (the guide is only added then). */
  available(): boolean
}

export interface PreviewRunnerLike {
  status(projectId: string): Promise<PreviewRunnerStatus>
  start(projectId: string): Promise<PreviewRunnerStatus>
  stop(projectId: string): Promise<PreviewRunnerStatus>
  logs(projectId: string, lines: number): Promise<string[]>
}

export interface ShotStore {
  save(chatId: string, bytes: Buffer, extension: "png" | "jpeg"): Promise<string>
}

export interface PreviewBridgeDeps {
  transport: MacPreviewTransport
  /** The chat's project; null for a chat without one (hub chats have no preview). */
  projectOf(chatId: string): { projectId: string } | null
  /** Ports of the project the preview may open (detected processes and the owner's own list). */
  projectPorts(projectId: string): Promise<number[]>
  runner: PreviewRunnerLike
  shots: ShotStore
  /** The owner's open Gora window photographs the chat's own version (no paired Mac needed); absent: no such fallback. */
  desktopSnap?(chatId: string, input: { path: string; width: number }): Promise<AgentSnapOutcome>
  now?(): number
  sleep?(ms: number, signal?: AbortSignal): Promise<void>
}

export type PreviewToolResult = { ok: true; [key: string]: unknown } | { ok: false; code: string; error: string; [key: string]: unknown }

const TEXT_CAP = 8000
const BRIDGE_TIMEOUT_MS = 20_000
/** `open` waits for the window to attach (6 s) and for the load (10 s). */
const OPEN_TIMEOUT_MS = 25_000
const START_WAIT_MS = 150_000
/** The ACP proxy cuts a tool call at 30 s. */
const ACP_START_WAIT_MS = 25_000
const BUSY = new Set(["detecting", "installing", "starting", "waiting", "asking-ai"])
const KEEP_SHOTS = 20

const fail = (code: PreviewErrorCode | string, extra?: string): PreviewToolResult => ({
  ok: false,
  code,
  error: [isPreviewErrorCode(code) ? PREVIEW_ERROR_HINTS[code] : `The Mac refused this (${code}).`, extra].filter(Boolean).join(" "),
})

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    signal?.addEventListener("abort", done, { once: true })
  })
}

/** Page text for a model: capped, and marked as data. */
export function untrusted(text: string, cap = TEXT_CAP): string {
  const body = text.length > cap ? `${text.slice(0, cap)}\n…(cut, ${text.length - cap} more characters)` : text
  // The page cannot close the wrapper: its angle brackets are neutralised.
  const safe = body.replace(/</g, "&lt;")
  return `<untrusted-page-content>\n${safe}\n</untrusted-page-content>`
}

export function createFileShotStore(root: string = join(process.env.GORA_PROFILE?.trim() || tmpdir(), "preview")): ShotStore {
  return {
    async save(chatId, bytes, extension) {
      const dir = join(root, chatId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "chat")
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const path = join(dir, `shot-${Date.now()}-${randomBytes(3).toString("hex")}.${extension === "jpeg" ? "jpg" : "png"}`)
      await writeFile(path, bytes, { mode: 0o600 })
      const old = (await readdir(dir)).filter((name) => name.startsWith("shot-")).sort().slice(0, -KEEP_SHOTS)
      await Promise.all(old.map((name) => rm(join(dir, name), { force: true })))
      return path
    },
  }
}

const entryText = (entry: Record<string, unknown>): string =>
  typeof entry.method === "string"
    ? `${entry.method} ${entry.url} → ${entry.failed ? `failed: ${entry.failed}` : (entry.status ?? "pending")}`
    : `[${entry.level}] ${entry.text}${entry.source ? ` (${entry.source})` : ""}`

export function createPreviewBridge(deps: PreviewBridgeDeps) {
  const sleep = deps.sleep ?? defaultSleep
  const queues = new Map<string, Promise<unknown>>()

  /** Calls on one chat's preview run one after another: two agents must not drive one tab at once. */
  function serial<T>(chatId: string, run: () => Promise<T>): Promise<T> {
    const result = (queues.get(chatId) ?? Promise.resolve()).then(run)
    const tail = result.catch(() => undefined)
    queues.set(chatId, tail)
    void tail.then(() => { if (queues.get(chatId) === tail) queues.delete(chatId) })
    return result
  }

  async function mac(context: PreviewToolContext, args: PreviewExecArgs): Promise<PreviewExecOutcome> {
    const parsed = previewExecArgsSchema.safeParse(args)
    if (!parsed.success) return { ok: false, code: "PREVIEW_FAILED", message: parsed.error.issues[0]?.message ?? "Invalid arguments" }
    return serial(context.parent.chatId, async () => {
      // The call stops when the run stops or the time is up: the Mac is told to cancel, not left driving the page.
      const limit = parsed.data.action === "open" ? OPEN_TIMEOUT_MS : BRIDGE_TIMEOUT_MS
      const controller = new AbortController()
      const onAbort = () => controller.abort()
      context.signal?.addEventListener("abort", onAbort, { once: true })
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          deps.transport.exec({ ...context, signal: controller.signal }, parsed.data),
          new Promise<PreviewExecOutcome>((resolve) => { timer = setTimeout(() => { controller.abort(); resolve({ ok: false, code: "PREVIEW_TIMEOUT" }) }, limit) }),
        ])
      } catch (error) {
        return { ok: false, code: "PREVIEW_FAILED", message: error instanceof Error ? error.message.slice(0, 200) : "failed" }
      } finally {
        if (timer) clearTimeout(timer)
        context.signal?.removeEventListener("abort", onAbort)
      }
    })
  }

  const outcomeFail = (outcome: Extract<PreviewExecOutcome, { ok: false }>) => fail(outcome.code, outcome.message)

  async function allowedPorts(projectId: string): Promise<Set<number>> {
    const ports = new Set(await deps.projectPorts(projectId))
    const status = await deps.runner.status(projectId).catch(() => null)
    if (status?.port && status.phase === "running") ports.add(status.port)
    return ports
  }

  function describeRunner(status: PreviewRunnerStatus) {
    return {
      phase: status.phase,
      ...(status.url ? { url: status.url } : {}),
      ...(status.port ? { port: status.port } : {}),
      ...(status.command ? { command: redactSecrets(status.command) } : {}),
      ...(status.failure ? { failure: { code: status.failure.code, ...(status.failure.message ? { message: redactSecrets(status.failure.message).slice(0, 300) } : {}) } } : {}),
      ...(status.nothing ? { nothing: status.nothing.reason } : {}),
      trusted: status.trusted,
      ...(status.logTail.length ? { logTail: status.logTail.slice(-10).map((line) => redactSecrets(line).slice(0, 300)) } : {}),
    }
  }

  async function server(input: { action: "list" | "start" | "stop" | "logs"; lines?: number }, context: PreviewToolContext, projectId: string): Promise<PreviewToolResult> {
    if (input.action === "logs") {
      const lines = await deps.runner.logs(projectId, input.lines ?? 60)
      return { ok: true, lines: untrusted(lines.map((line) => redactSecrets(line)).join("\n")) }
    }
    if (input.action === "stop") return { ok: true, ...describeRunner(await deps.runner.stop(projectId)) }
    if (input.action === "start") {
      const before = await deps.runner.status(projectId)
      if (!before.trusted) return fail("PREVIEW_NEEDS_TRUST")
      let status: PreviewRunnerStatus
      try {
        status = before.phase === "running" || BUSY.has(before.phase) ? before : await deps.runner.start(projectId)
      } catch (error) {
        // The project's previews are all in use (the cap): the agent is told, nothing was started
        return { ok: false, code: "PREVIEW_FAILED", error: error instanceof Error ? error.message : "The preview server could not be started." }
      }
      const limit = context.provider === "claude-code" || isOpenAICompatibleProviderId(context.provider) ? START_WAIT_MS : ACP_START_WAIT_MS
      const started = (deps.now ?? Date.now)()
      while (BUSY.has(status.phase) && (deps.now ?? Date.now)() - started < limit && !context.signal?.aborted) {
        await sleep(1000, context.signal)
        status = await deps.runner.status(projectId)
      }
      if (status.phase === "running") return { ok: true, ...describeRunner(status), open: "Call preview_open with this url." }
      if (BUSY.has(status.phase)) return { ok: true, pending: true, ...describeRunner(status), note: "Still starting. Call preview_server list to check." }
      return { ok: false, code: "PREVIEW_FAILED", error: `The preview server did not start (${status.failure?.code ?? status.phase}). Read preview_server logs, fix the recipe or the code, then start again.`, ...describeRunner(status) }
    }
    const status = await deps.runner.status(projectId)
    const ports = [...(await allowedPorts(projectId))].sort((a, b) => a - b)
    const window = await mac(context, { action: "status", chatId: context.parent.chatId })
    return {
      ok: true,
      server: describeRunner(status),
      ports,
      window: window.ok ? window.data : { open: false, code: window.code, hint: PREVIEW_ERROR_HINTS[window.code] },
    }
  }

  const lastPath = new Map<string, string>()
  /** No paired Mac: the open window's hidden page can still show the chat's own version. */
  const windowOnly = (): boolean => Boolean(deps.desktopSnap) && !deps.transport.available()

  async function viaWindow(chatId: string, path: string, device: "desktop" | "phone"): Promise<PreviewToolResult> {
    const outcome = await deps.desktopSnap!(chatId, { path, width: device === "phone" ? 390 : 1280 })
    if (!outcome.ok) return { ok: false, code: outcome.code === "offline" ? "PREVIEW_OFFLINE" : "PREVIEW_FAILED", error: desktopShotProblem(outcome) }
    const saved = await deps.shots.save(chatId, outcome.png, "png")
    return {
      ok: true,
      path: saved,
      bytes: outcome.png.length,
      format: "png",
      url: outcome.url,
      ...(outcome.title ? { title: untrusted(outcome.title, 200) } : {}),
      device,
      note: "Taken by the owner's open Gora window from this chat's own version of the site, the whole page. Read this file to look at it, or pass it to show_image. Clicking and reading elements need a paired Mac; for those, use the page source.",
    }
  }

  async function open(input: { url: string; wait?: boolean }, context: PreviewToolContext, projectId: string): Promise<PreviewToolResult> {
    let port = 0
    let dockerPort = false
    const docker = agentDockerPreviewFromEnv(process.env)
    try {
      const url = new URL(input.url)
      const onDockerAddr = !!docker && url.hostname === docker.host
      if ((url.protocol === "http:" || url.protocol === "https:") && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || onDockerAddr) && url.port && !url.username && !url.password) {
        port = Number(url.port)
        dockerPort = !!docker && port >= docker.min && port <= docker.max
        // The window only drives loopback pages; the proxy reaches the container under the same port.
        if (onDockerAddr) {
          if (!dockerPort) port = 0
          else input = { ...input, url: `${url.protocol}//localhost:${url.port}${url.pathname}${url.search}${url.hash}` }
        }
      }
    } catch {
      /* refused below */
    }
    if (windowOnly()) {
      if (!port) return fail("PREVIEW_URL_REFUSED")
      const url = new URL(input.url)
      const path = `${url.pathname}${url.search}`
      lastPath.set(context.parent.chatId, path)
      return viaWindow(context.parent.chatId, path, "desktop")
    }
    const ports = await allowedPorts(projectId)
    if (!port || !(ports.has(port) || dockerPort)) {
      return fail("PREVIEW_URL_REFUSED", ports.size ? `Ports of this project: ${[...ports].sort((a, b) => a - b).join(", ")}.` : "No server of this project is running: call preview_server start first.")
    }
    const outcome = await mac(context, { action: "open", chatId: context.parent.chatId, url: input.url, ...(input.wait === false ? { wait: false } : {}) })
    if (!outcome.ok) return outcomeFail(outcome)
    const data = { ...outcome.data }
    if (typeof data.title === "string") data.title = untrusted(data.title, 200)
    return { ok: true, ...data }
  }

  async function screenshot(input: { mode?: "viewport" | "full" | "element"; device?: "desktop" | "phone"; ref?: string; selector?: string }, context: PreviewToolContext): Promise<PreviewToolResult> {
    if (windowOnly()) return viaWindow(context.parent.chatId, lastPath.get(context.parent.chatId) ?? "/", input.device ?? "desktop")
    const outcome = await mac(context, { action: "screenshot", chatId: context.parent.chatId, ...(input.mode ? { mode: input.mode } : {}), ...(input.ref ? { ref: input.ref } : {}), ...(input.selector ? { selector: input.selector } : {}) })
    if (!outcome.ok) return outcomeFail(outcome)
    const encoded = outcome.data.imageBase64
    const format = outcome.data.format === "jpeg" ? "jpeg" : "png"
    if (typeof encoded !== "string" || !encoded) return fail("PREVIEW_FAILED", "The window returned no image.")
    const bytes = Buffer.from(encoded, "base64")
    const path = await deps.shots.save(context.parent.chatId, bytes, format)
    return { ok: true, path, bytes: bytes.length, format, ...(typeof outcome.data.url === "string" ? { url: outcome.data.url } : {}), note: "Read this file to look at it, or pass it to show_image to show the owner. Only a model that can read images can use it; otherwise use preview_snapshot, the text view of the page." }
  }

  const MAC_ACTIONS: Partial<Record<PreviewToolName, (input: any, chatId: string) => PreviewExecArgs>> = {
    preview_snapshot: (_input, chatId) => ({ action: "snapshot", chatId }),
    preview_console: (input, chatId) => ({ action: "console", chatId, ...input }),
    preview_click: (input, chatId) => ({ action: "click", chatId, ...input }),
    preview_type: (input, chatId) => ({ action: "type", chatId, ...input }),
    preview_resize: (input, chatId) => ({ action: "resize", chatId, ...input }),
    preview_highlight: (input, chatId) => ({ action: "highlight", chatId, ...input }),
  }

  return {
    /** A connected Mac can do preview and this chat has a project: the prompt may promise the tools. */
    available(chatId: string): boolean {
      try { return (deps.transport.available() || Boolean(deps.desktopSnap)) && deps.projectOf(chatId) !== null } catch { return false }
    },

    async execute(name: PreviewToolName, raw: unknown, context: PreviewToolContext): Promise<PreviewToolResult> {
      const definition = previewToolDefinitions[name]
      if (!definition) return fail("PREVIEW_FAILED", "Unknown preview tool.")
      const parsed = definition.schema.safeParse(raw)
      if (!parsed.success) return fail("PREVIEW_FAILED", parsed.error.issues[0]?.message ?? "Invalid arguments")
      const input = parsed.data as any
      const chatId = context.parent.chatId
      let project: { projectId: string } | null = null
      try { project = deps.projectOf(chatId) } catch { project = null }
      if (!project) return fail("PREVIEW_NO_PROJECT")
      try {
        if (name === "preview_server") return await server(input, context, project.projectId)
        if (name === "preview_open") return await open(input, context, project.projectId)
        if (name === "preview_screenshot") return await screenshot(input, context)
        if (windowOnly()) return { ok: false, code: "PREVIEW_OFFLINE", error: "No Mac is paired, so this page cannot be clicked or read element by element. You can still look at it: preview_open, then preview_screenshot (a picture of this chat's own version, taken by the owner's open Gora window). For the structure, read the page's source files." }
        const outcome = await mac(context, MAC_ACTIONS[name]!(input, chatId))
        if (!outcome.ok) return outcomeFail(outcome)
        const data = { ...outcome.data }
        if (name === "preview_snapshot") {
          const tree = String(data.tree ?? "")
          delete data.tree
          if (typeof data.title === "string") data.title = untrusted(data.title, 200)
          return { ok: true, ...data, tree: untrusted(tree) }
        }
        if (name === "preview_console") {
          const entries = (Array.isArray(data.entries) ? data.entries : []) as Record<string, unknown>[]
          delete data.entries
          return { ok: true, ...data, text: untrusted(entries.map(entryText).join("\n") || "(none)") }
        }
        if (typeof data.title === "string") data.title = untrusted(data.title, 200)
        return { ok: true, ...data }
      } catch (error) {
        return fail("PREVIEW_FAILED", error instanceof Error ? error.message.slice(0, 200) : undefined)
      }
    },
  }
}

export type PreviewBridge = ReturnType<typeof createPreviewBridge>

let configured: PreviewBridge | undefined
export function configurePreviewBridge(bridge: PreviewBridge | undefined): void {
  configured = bridge
}
export function getPreviewBridge(): PreviewBridge | undefined {
  return configured
}

export async function executePreviewTool(name: PreviewToolName, input: unknown, context: PreviewToolContext): Promise<PreviewToolResult> {
  if (!configured) return fail("PREVIEW_OFFLINE")
  return configured.execute(name, input, context)
}
