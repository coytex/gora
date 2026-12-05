/**
 * Pictures of a page for an agent's own tools (`screenshot`, `preview_open`, `preview_screenshot`) taken by a Gora
 * desktop window: the server has no browser (and no paired Mac to drive), but a window that is open for the project
 * can photograph the chat's own version in the same hidden page «Результаты» uses. The agent's call waits here; the
 * window polls `agentSnap.pending` every few seconds, takes the picture and sends it back with `agentSnap.fulfil`.
 * No window polling = the tool says so at once, in plain words, instead of failing.
 */
import { randomUUID } from "node:crypto"

export interface AgentSnapRequest {
  id: string
  chatId: string
  /** Path on the chat's own version (default "/"); ignored when `url` is set. */
  path: string
  /** An explicit localhost address (a dev server the agent started itself). */
  url: string | null
  width: number
}

export type AgentSnapOutcome =
  | { ok: true; png: Buffer; title: string; url: string }
  | { ok: false; code: "offline" | "starting" | "timeout" | "failed"; message?: string }

interface Waiting {
  request: AgentSnapRequest
  claimed: boolean
  resolve: (outcome: AgentSnapOutcome) => void
  timer: ReturnType<typeof setTimeout>
}

/** A window that polled within this long ago is open. */
const ONLINE_MS = 15_000
/** The ACP proxy cuts a tool call at 30 s. */
export const AGENT_SNAP_TIMEOUT_MS = 26_000

const waiting = new Map<string, Waiting>()
let lastSeen = 0

/**
 * The server's own browser (src/main/lib/preview-results/server-capture.ts): when it can take the picture, no window is
 * needed. It answers null when it cannot (no working Chromium), and the owner's open window is asked as before.
 */
export type ServerAgentSnap = (input: { chatId: string; path: string; url: string | null; width: number }) => Promise<AgentSnapOutcome | null>
let serverSnap: ServerAgentSnap | null = null

export function installServerAgentSnap(fn: ServerAgentSnap | null): void {
  serverSnap = fn
}

export function desktopSnapsOnline(now = Date.now()): boolean {
  return now - lastSeen < ONLINE_MS
}

export async function requestAgentSnap(input: { chatId: string; path?: string; url?: string | null; width: number }, timeoutMs = AGENT_SNAP_TIMEOUT_MS): Promise<AgentSnapOutcome> {
  if (serverSnap) {
    try {
      const outcome = await serverSnap({ chatId: input.chatId, path: normalizePath(input.path), url: input.url ?? null, width: Math.min(3840, Math.max(200, Math.round(input.width))) })
      if (outcome) return outcome
    } catch {
      /* the server's browser failed in a way it did not name: the window may still do it */
    }
  }
  return requestViaWindow(input, timeoutMs)
}

function requestViaWindow(input: { chatId: string; path?: string; url?: string | null; width: number }, timeoutMs: number): Promise<AgentSnapOutcome> {
  if (!desktopSnapsOnline()) return Promise.resolve({ ok: false, code: "offline" })
  const request: AgentSnapRequest = { id: randomUUID(), chatId: input.chatId, path: normalizePath(input.path), url: input.url ?? null, width: Math.min(3840, Math.max(200, Math.round(input.width))) }
  return new Promise((resolve) => {
    const finish = (outcome: AgentSnapOutcome) => {
      const entry = waiting.get(request.id)
      if (!entry) return
      clearTimeout(entry.timer)
      waiting.delete(request.id)
      resolve(outcome)
    }
    const timer = setTimeout(() => finish({ ok: false, code: "timeout" }), timeoutMs)
    waiting.set(request.id, { request, claimed: false, resolve: finish, timer })
  })
}

function normalizePath(path: string | undefined): string {
  if (!path) return "/"
  return path.startsWith("/") ? path.slice(0, 500) : `/${path.slice(0, 499)}`
}

/** The window asks what to photograph: every request not taken yet, each handed out once. */
export function claimAgentSnaps(now = Date.now()): AgentSnapRequest[] {
  lastSeen = now
  const out: AgentSnapRequest[] = []
  for (const entry of waiting.values()) {
    if (entry.claimed) continue
    entry.claimed = true
    out.push(entry.request)
  }
  return out
}

export function fulfilAgentSnap(id: string, outcome: AgentSnapOutcome): boolean {
  const entry = waiting.get(id)
  if (!entry) return false
  entry.resolve(outcome)
  return true
}

/** For tests. */
export function resetAgentSnaps(): void {
  serverSnap = null
  for (const entry of waiting.values()) clearTimeout(entry.timer)
  waiting.clear()
  lastSeen = 0
}

/** What to tell the agent when the window could not take the picture, in plain words. */
export function desktopShotProblem(outcome: Extract<AgentSnapOutcome, { ok: false }>): string {
  if (outcome.code === "offline") return "No Gora window is open, and this server has no browser of its own, so nobody can take the picture. Ask the owner to open this project in the Gora desktop app and keep the window open, then call this tool again. Until then, check the page from its source files."
  if (outcome.code === "starting") return "The site of this chat is still starting. Call this tool again in a few seconds."
  if (outcome.code === "timeout") return "The Gora window did not answer in time. Call this tool again in a moment."
  return `The Gora window could not load the page${outcome.message ? ` (${outcome.message})` : ""}. Check that the site starts (npm run dev in the project folder) and try again.`
}
