/**
 * The phone shell's place model: pure data and pure functions, no React, no atoms, no history. One stack of entries is the
 * whole navigation state; the browser history mirrors it (phone-nav.ts), so system Back is just «pop one entry».
 */
import type { DashboardSection } from "../../agents/atoms"

export type PhoneTab = "home" | "chats" | "spaces" | "services"
export const PHONE_TABS: readonly PhoneTab[] = ["home", "chats", "spaces", "services"]

/** The five segments of a project screen. «chat» is the project's chat (the legacy chat view); the rest mount panels. */
export type ProjectSegment = "chat" | "tasks" | "preview" | "changes" | "project"
export const PROJECT_SEGMENTS: readonly ProjectSegment[] = ["chat", "tasks", "preview", "changes", "project"]

export type PhoneView = "settings" | "board" | "automations"

/** A place the Back button can return to. `tab` is the bottom-bar tab the place belongs to (the bar highlights it). */
export type PhoneEntry =
  /** A tab root: Главная, Чаты, Пространства, Сервисы. */
  | { kind: "tab"; tab: PhoneTab }
  /** The Gora hub conversation, full screen. */
  | { kind: "chat"; tab: PhoneTab }
  /** A project: its chat (or the new-chat form when `chatId` is null) and the segment row. `sub` is a pushed sub-screen of a segment. */
  | { kind: "project"; tab: PhoneTab; projectId: string; chatId: string | null; segment: ProjectSegment; sub?: string | null }
  /** A legacy dashboard section page (Файлы, Календарь, Агенты...) in the unchanged desktop view, under the bar. */
  | { kind: "section"; tab: PhoneTab; section: DashboardSection }
  /** Настройки, Доска задач, Автоматизации. */
  | { kind: "view"; tab: PhoneTab; view: PhoneView }
  /** A screen an area registered (registerPhoneScreen): space page, search, file viewer, settings section... */
  | { kind: "screen"; tab: PhoneTab; id: string; params?: Record<string, string> }

export interface NavSnapshot {
  stack: PhoneEntry[]
  /** Open bottom sheets; every one is its own history entry, so Back closes the top sheet first. */
  sheets: number
}

export const tabRoot = (tab: PhoneTab): PhoneEntry => ({ kind: "tab", tab })
export const initialSnapshot = (tab: PhoneTab = "home"): NavSnapshot => ({ stack: [tabRoot(tab)], sheets: 0 })
export const topOf = (snapshot: NavSnapshot): PhoneEntry => snapshot.stack[snapshot.stack.length - 1] ?? tabRoot("home")
export const isTabRoot = (entry: PhoneEntry) => entry.kind === "tab"

/** Spaces own the diary; every other legacy section lives under Сервисы. */
export function sectionTab(section: DashboardSection): PhoneTab {
  return section === "diary" || section === "notes" ? "spaces" : section === "chat" ? "chats" : "services"
}

/** Same place for the Back stack: a segment or a sub-screen is not a different place. */
export function sameRoute(a: PhoneEntry, b: PhoneEntry): boolean {
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case "tab": return a.tab === (b as typeof a).tab
    case "chat": return true
    case "project": return a.projectId === (b as typeof a).projectId && a.chatId === (b as typeof a).chatId
    case "section": return a.section === (b as typeof a).section
    case "view": return a.view === (b as typeof a).view
    case "screen": return a.id === (b as typeof a).id && JSON.stringify(a.params ?? {}) === JSON.stringify((b as typeof a).params ?? {})
  }
}

// ------------------------------------------------------------------------------------------------ URL hash

const SECTIONS = new Set<string>(["agents", "today", "analytics", "people", "memory", "diary", "calendar", "goals", "habits", "finance", "boards", "files", "studio", "notes"])
const VIEWS = new Set<string>(["settings", "board", "automations"])

/** `#/home`, `#/chat`, `#/p/<project>[/<chat|->[/<segment>[/<sub>]]]`, `#/files`, `#/settings`, `#/s/<id>?k=v`. */
export function entryHash(entry: PhoneEntry): string {
  switch (entry.kind) {
    case "tab": return `#/${entry.tab}`
    case "chat": return "#/chat"
    case "section": return `#/${entry.section}`
    case "view": return `#/${entry.view}`
    case "project": {
      const base = `#/p/${encodeURIComponent(entry.projectId)}`
      const chat = entry.chatId ? encodeURIComponent(entry.chatId) : "-"
      if (entry.segment === "chat" && !entry.sub) return entry.chatId ? `${base}/${chat}` : base
      return `${base}/${chat}/${entry.segment}${entry.sub ? `/${encodeURIComponent(entry.sub)}` : ""}`
    }
    case "screen": {
      const params = Object.entries(entry.params ?? {})
      const query = params.length ? `?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}` : ""
      return `#/s/${encodeURIComponent(entry.id)}${query}`
    }
  }
}

/** The entry a link names; null for a hash that is not a phone place (a login token, an empty hash). */
export function entryFromHash(hash: string): PhoneEntry | null {
  const [path, query = ""] = hash.split("?")
  const parts = /^#\/(.*)$/.exec(path)?.[1]?.split("/").filter(Boolean)
  if (!parts || !parts[0]) return null
  const head = parts[0]
  if ((PHONE_TABS as readonly string[]).includes(head)) return tabRoot(head as PhoneTab)
  if (head === "chat") return { kind: "chat", tab: "chats" }
  if (head === "projects") return tabRoot("chats")
  if (VIEWS.has(head)) return { kind: "view", tab: "services", view: head as PhoneView }
  if (SECTIONS.has(head)) return { kind: "section", tab: sectionTab(head as DashboardSection), section: head as DashboardSection }
  if (head === "p" && parts[1]) {
    const dec = (value: string | undefined) => (value ? decodeURIComponent(value) : "")
    const chat = dec(parts[2])
    const segment = (PROJECT_SEGMENTS as readonly string[]).includes(parts[3] ?? "") ? (parts[3] as ProjectSegment) : "chat"
    return { kind: "project", tab: "chats", projectId: dec(parts[1]), chatId: chat && chat !== "-" ? chat : null, segment, sub: parts[4] ? dec(parts[4]) : null }
  }
  if (head === "s" && parts[1]) {
    const params: Record<string, string> = {}
    for (const pair of query.split("&")) {
      const [k, v = ""] = pair.split("=")
      if (k) params[decodeURIComponent(k)] = decodeURIComponent(v)
    }
    return { kind: "screen", tab: "services", id: decodeURIComponent(parts[1]), ...(Object.keys(params).length ? { params } : {}) }
  }
  return null
}

/** The stack a deep link opens: the entry on top of its tab root, so ✕ and Back land on the tab, not outside the app. */
export function stackForLink(entry: PhoneEntry): PhoneEntry[] {
  return entry.kind === "tab" ? [entry] : [tabRoot(entry.tab), entry]
}

// ------------------------------------------------------------------------------------------------ transitions

/** What a nav action does to the browser history: one new entry, a rewrite of the current one, a jump back, or nothing. */
export type Transition =
  | { how: "push"; snapshot: NavSnapshot }
  | { how: "replace"; snapshot: NavSnapshot }
  | { how: "back"; steps: number }
  | { how: "noop" }

export function planPush(snapshot: NavSnapshot, entry: PhoneEntry): Transition {
  const top = topOf(snapshot)
  // Pushing the place you are already on (a double tap) must not add a history step
  if (sameRoute(top, entry) && JSON.stringify(top) === JSON.stringify(entry)) return { how: "noop" }
  return { how: "push", snapshot: { stack: [...snapshot.stack, entry], sheets: snapshot.sheets } }
}

export function planReplace(snapshot: NavSnapshot, entry: PhoneEntry): Transition {
  return { how: "replace", snapshot: { stack: [...snapshot.stack.slice(0, -1), entry], sheets: snapshot.sheets } }
}

/**
 * A bottom-bar tap. On the tab's own root: nothing. Deeper inside the tab: back to its root when that root is in the stack
 * (the iOS «tap the active tab to pop to root»). From another tab: a new step, so Back returns to the tab you came from.
 */
export function planSwitchTab(snapshot: NavSnapshot, tab: PhoneTab): Transition {
  const top = topOf(snapshot)
  if (top.kind === "tab" && top.tab === tab) return { how: "noop" }
  if (top.tab === tab) {
    for (let i = snapshot.stack.length - 2; i >= 0; i--) {
      const entry = snapshot.stack[i]!
      if (entry.tab !== tab) break
      if (entry.kind === "tab") return { how: "back", steps: snapshot.stack.length - 1 - i }
    }
  }
  return planPush(snapshot, tabRoot(tab))
}

/**
 * A segment tap in a project. From the chat to another segment: a new step (Back returns to the chat). Between non-chat
 * segments: rewrite, so one Back still returns to the chat. Back to «Чат»: pop when the step below is that same project chat.
 */
export function planSegment(snapshot: NavSnapshot, segment: ProjectSegment): Transition {
  const top = topOf(snapshot)
  if (top.kind !== "project" || (top.segment === segment && !top.sub)) return { how: "noop" }
  const next: PhoneEntry = { ...top, segment, sub: null }
  if (top.segment === "chat") return { how: "push", snapshot: { stack: [...snapshot.stack, next], sheets: snapshot.sheets } }
  if (segment === "chat") {
    const below = snapshot.stack[snapshot.stack.length - 2]
    if (below && below.kind === "project" && below.projectId === top.projectId && below.chatId === top.chatId && below.segment === "chat" && !below.sub) return { how: "back", steps: 1 }
  }
  return planReplace(snapshot, next)
}

/** ✕ and ‹: one step back, or — when the entry was opened by a link and nothing is below — onto its tab root. */
export function planClose(snapshot: NavSnapshot): Transition {
  if (snapshot.stack.length > 1) return { how: "back", steps: 1 }
  const top = topOf(snapshot)
  return top.kind === "tab" ? { how: "noop" } : { how: "replace", snapshot: { stack: [tabRoot(top.tab)], sheets: snapshot.sheets } }
}

/** Applies a push/replace transition to a snapshot (what a popstate restores is read from the history entry instead). */
export function snapshotOf(transition: Transition): NavSnapshot | null {
  return transition.how === "push" || transition.how === "replace" ? transition.snapshot : null
}

/** Does this entry hide the bottom bar? Chats and projects are workspaces; screens say so themselves. */
export function hidesBar(entry: PhoneEntry, screenFullscreen: (id: string) => boolean): boolean {
  if (entry.kind === "chat" || entry.kind === "project") return true
  if (entry.kind === "screen") return screenFullscreen(entry.id)
  return false
}
