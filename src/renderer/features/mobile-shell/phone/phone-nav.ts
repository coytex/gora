/**
 * The phone's ONE navigation and history model. State is a stack of entries (phone-model.ts) in a jotai atom; every step is
 * exactly one browser-history entry whose `state` carries the whole snapshot, so the system Back button, the ✕/‹ buttons and a
 * reload all walk the same stack. Open bottom sheets are history entries too (a counter in the snapshot), so Back closes the top
 * sheet first, then a segment/sub-screen, then the project, then returns to the previous tab.
 *
 * Imperative API (usable from any component or hook): `phoneNav.push/replace/back/close/switchTab/openProject/setSegment/...`.
 */
import { atom, useAtomValue } from "jotai"
import type { DashboardSection } from "../../agents/atoms"
import { appStore } from "../../../lib/jotai-store"
import {
  entryFromHash,
  entryHash,
  initialSnapshot,
  planClose,
  planPush,
  planReplace,
  planSegment,
  planSwitchTab,
  sectionTab,
  stackForLink,
  tabRoot,
  topOf,
  type NavSnapshot,
  type PhoneEntry,
  type PhoneTab,
  type PhoneView,
  type ProjectSegment,
  type Transition,
} from "./phone-model"

export const phoneNavAtom = atom<NavSnapshot>(initialSnapshot())

interface HistoryState { goraPhone?: NavSnapshot; goraIdx?: number }

let historyOn = false
let idx = 0

const read = () => appStore.get(phoneNavAtom)
const loginHash = () => typeof window !== "undefined" && window.location.hash.startsWith("#token=")
const browserState = (): HistoryState => ((typeof window !== "undefined" ? window.history.state : null) as HistoryState | null) ?? {}

function write(snapshot: NavSnapshot, how: "push" | "replace") {
  appStore.set(phoneNavAtom, snapshot)
  if (!historyOn || loginHash()) return
  if (how === "push") idx += 1
  const state: HistoryState = { ...browserState(), goraPhone: snapshot, goraIdx: idx }
  try {
    if (how === "push") window.history.pushState(state, "", entryHash(topOf(snapshot)))
    else window.history.replaceState(state, "", entryHash(topOf(snapshot)))
  } catch { /* a sandboxed frame: the stack just stays in memory */ }
}

/** A navigation action that happens while a sheet is open replaces the sheet's own history entry (Back then skips it). */
function run(transition: Transition) {
  const current = read()
  switch (transition.how) {
    case "noop": return
    case "back":
      if (historyOn && !loginHash()) window.history.go(-transition.steps)
      else appStore.set(phoneNavAtom, { stack: current.stack.slice(0, current.stack.length - transition.steps), sheets: current.sheets })
      return
    case "push":
      if (current.sheets > 0) write({ ...transition.snapshot, sheets: 0 }, "replace")
      else write(transition.snapshot, "push")
      return
    case "replace":
      write(transition.snapshot, "replace")
  }
}

const currentTab = (): PhoneTab => topOf(read()).tab

export const phoneNav = {
  get: read,
  top: () => topOf(read()),
  push: (entry: PhoneEntry) => run(planPush(read(), entry)),
  replace: (entry: PhoneEntry) => run(planReplace(read(), entry)),
  /** System Back, programmatically: closes the top sheet, or pops the stack. */
  back: () => {
    if (historyOn && !loginHash()) { window.history.back(); return }
    const current = read()
    if (current.sheets > 0) appStore.set(phoneNavAtom, { ...current, sheets: current.sheets - 1 })
    else run({ how: "back", steps: 1 })
  },
  /** ✕ and ‹ of a screen. Same as Back, except when nothing is below (a deep link): then onto the tab root. */
  close: () => run(planClose(read())),
  /** ✕ of the project screen: out of the project in one step, whichever segment or sub-screen is open (the Back rules still walk them one by one). */
  leaveProject: () => {
    const current = read()
    let n = 0
    for (let i = current.stack.length - 1; i >= 0 && current.stack[i]!.kind === "project"; i--) n++
    if (n === 0) return run(planClose(current))
    if (n >= current.stack.length) return run(planClose({ ...current, stack: [current.stack[0]!] }))
    run({ how: "back", steps: n })
  },
  switchTab: (tab: PhoneTab) => run(planSwitchTab(read(), tab)),
  openHubChat: () => run(planPush(read(), { kind: "chat", tab: currentTab() })),
  openProject: (projectId: string, options: { chatId?: string | null; segment?: ProjectSegment } = {}) =>
    run(planPush(read(), { kind: "project", tab: currentTab(), projectId, chatId: options.chatId ?? null, segment: options.segment ?? "chat", sub: null })),
  /** A segment tap of the open project; see planSegment for the Back rules. */
  setSegment: (segment: ProjectSegment) => run(planSegment(read(), segment)),
  /** A sub-screen inside a project segment (one history step, Back returns to the segment's list). */
  pushProjectSub: (sub: string) => {
    const top = topOf(read())
    if (top.kind === "project") run(planPush(read(), { ...top, sub }))
  },
  openSection: (section: DashboardSection, tab?: PhoneTab) => run(planPush(read(), { kind: "section", tab: tab ?? sectionTab(section), section })),
  openView: (view: PhoneView) => run(planPush(read(), { kind: "view", tab: currentTab(), view })),
  /** A registered screen (registerPhoneScreen), e.g. `phoneNav.openScreen("search")` or `("space-page", { id })`. */
  openScreen: (id: string, params?: Record<string, string>) => run(planPush(read(), { kind: "screen", tab: currentTab(), id, ...(params ? { params } : {}) })),
}

// ------------------------------------------------------------------------------------------------ history sync

/** Sheets that are open right now (their tokens): the snapshot's counter may never exceed it. */
const liveSheets = new Set<symbol>()

/**
 * Wires the stack to the browser history. Call once while the phone shell is mounted. A reload restores the snapshot from the
 * history entry; a link (`#/p/<id>/<chat>`, `#/files`) opens its place on top of a tab root; sheets never survive a reload.
 */
let leftSignature: string | null = null

export function startPhoneHistory(derive?: (tab: PhoneTab) => PhoneEntry | "list"): () => void {
  if (typeof window === "undefined") return () => {}
  const saved = browserState().goraPhone
  const link = loginHash() ? null : entryFromHash(window.location.hash)
  historyOn = true
  idx = browserState().goraIdx ?? 0
  let rewindSheets = 0
  if (!loginHash()) {
    // Coming back from the tablet layout (a rotation, a resize): what the legacy views show now wins over the stale snapshot
    const base = saved ?? { stack: read().stack, sheets: 0 }
    const topNow = topOf({ stack: base.stack.length ? base.stack : initialSnapshot().stack, sheets: 0 })
    const derived = leftSignature !== null && derive ? derive(topNow.tab) : null
    if (derived && JSON.stringify(derived) !== leftSignature) {
      const stack = derived === "list" ? [tabRoot(topNow.tab)] : stackForLink(derived)
      write({ stack, sheets: 0 }, "replace")
    } else if (saved) {
      write({ stack: saved.stack.length ? saved.stack : initialSnapshot().stack, sheets: 0 }, "replace")
      // Sheets never survive a reload: the entries below the saved one hold the same stack, so step back over them
      rewindSheets = saved.sheets
    } else if (link) {
      // A link opens on top of its tab root: two entries, so ✕ and Back land on the tab and not outside the app
      const stack = stackForLink(link)
      if (stack.length > 1) write({ stack: [stack[0]!], sheets: 0 }, "replace")
      write({ stack, sheets: 0 }, stack.length > 1 ? "push" : "replace")
    } else write({ stack: read().stack, sheets: 0 }, "replace")
  }
  leftSignature = null
  const onPop = (event: PopStateEvent) => {
    if (loginHash()) return
    const state = event.state as HistoryState | null
    if (state?.goraPhone) {
      idx = state.goraIdx ?? idx
      // Forward onto a sheet entry whose sheet is gone: show the stack without it
      const sheets = Math.min(state.goraPhone.sheets, liveSheets.size)
      const snapshot = sheets === state.goraPhone.sheets ? state.goraPhone : { ...state.goraPhone, sheets }
      appStore.set(phoneNavAtom, snapshot)
      if (snapshot !== state.goraPhone) { try { window.history.replaceState({ ...state, goraPhone: snapshot }, "") } catch { /* ignore */ } }
      return
    }
    // An entry without a snapshot: a hash typed by hand or a link pushed from outside
    const target = entryFromHash(window.location.hash)
    if (target) write({ stack: [...read().stack, target], sheets: 0 }, "replace")
  }
  window.addEventListener("popstate", onPop)
  if (rewindSheets > 0) { try { window.history.go(-rewindSheets) } catch { /* ignore */ } }
  return () => {
    window.removeEventListener("popstate", onPop)
    if (derive) leftSignature = JSON.stringify(derive(topOf(read()).tab))
    historyOn = false
  }
}

// ------------------------------------------------------------------------------------------------ sheet history entries

interface SheetEntry { depth: number; released: boolean }
const sheetEntries = new Map<symbol, SheetEntry>()

/**
 * A sheet claims one history entry while it is open. The returned `depth` is the sheet's place in the stack of sheets; the sheet
 * is still on screen exactly while `snapshot.sheets >= depth`. Re-acquiring the same token (React strict mode, a re-run effect)
 * reuses its entry.
 */
export function acquireSheetEntry(token: symbol): number {
  const existing = sheetEntries.get(token)
  if (existing) { existing.released = false; return existing.depth }
  liveSheets.add(token)
  const snapshot = read()
  const depth = snapshot.sheets + 1
  sheetEntries.set(token, { depth, released: false })
  write({ ...snapshot, sheets: depth }, "push")
  return depth
}

/** The sheet closed by itself (✕, swipe, a row was picked). Removes its history entry unless navigation already replaced it. */
export function releaseSheetEntry(token: symbol) {
  const entry = sheetEntries.get(token)
  if (!entry) return
  entry.released = true
  // One microtask of grace: a strict-mode re-run or a quick reopen takes the entry back instead of popping it
  queueMicrotask(() => {
    const current = sheetEntries.get(token)
    if (!current || !current.released) return
    sheetEntries.delete(token)
    liveSheets.delete(token)
    if (read().sheets >= current.depth) {
      if (historyOn && !loginHash()) window.history.back()
      else appStore.set(phoneNavAtom, { ...read(), sheets: current.depth - 1 })
    }
  })
}

/** Closing request from the sheet's own UI (✕, scrim, swipe-down, Escape): Back, which closes through popstate. */
export function requestSheetBack() {
  if (read().sheets > 0) phoneNav.back()
}

/** After a sheet's entry was popped by Back/popstate, forget its token. */
export function forgetSheetEntry(token: symbol) {
  sheetEntries.delete(token)
  liveSheets.delete(token)
}

// ------------------------------------------------------------------------------------------------ hooks

export const usePhoneNavState = () => useAtomValue(phoneNavAtom)
export const usePhoneTop = (): PhoneEntry => topOf(useAtomValue(phoneNavAtom))
export const useOpenSheetCount = () => useAtomValue(phoneNavAtom).sheets

/** Test seam: back to a fresh Главная stack without touching the browser history. */
export function resetPhoneNav(snapshot: NavSnapshot = initialSnapshot()) {
  sheetEntries.clear()
  liveSheets.clear()
  appStore.set(phoneNavAtom, snapshot)
  leftSignature = null
  idx = 0
}
