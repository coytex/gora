/**
 * The bridge between the chat view and the project screen's panels. The panels of the right dock (Изменения, Файлы, Терминал...)
 * need a `DockTabContext` that only `ActiveChat` can build (worktree, git data, plan). While a chat is open its dock publishes that
 * context from the always-mounted «Превью» body (`DockTabContent`), and the phone's segments read it here, so they mount the
 * SAME panels full screen with no second copy of the git or diff state.
 */
import { useEffect, useSyncExternalStore } from "react"
import type { TabId } from "../../../../dock/dock-model"
import type { DockTabContext } from "../../../../dock/tabs/dock-tab-content"

const published = new Map<string, DockTabContext>()
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }

/** Called by `DockTabContent` (the dock's «Превью» body): the chat's context is available to the phone screen. */
export function publishDockContext(ctx: DockTabContext): void {
  if (published.get(ctx.chatId) === ctx) return
  published.set(ctx.chatId, ctx)
  emit()
}

/** The chat's dock closed or unmounted. Only the same object is removed: a newer context stays. */
export function retractDockContext(ctx: DockTabContext): void {
  if (published.get(ctx.chatId) !== ctx) return
  published.delete(ctx.chatId)
  emit()
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** The context the chat's dock published, or null while the chat view has not built it (no working copy, still loading). */
export function usePublishedDockContext(chatId: string | null): DockTabContext | null {
  return useSyncExternalStore(subscribe, () => (chatId ? published.get(chatId) ?? null : null), () => null)
}

/** What a chat without a working copy can still show (Задачи, Сведения, Результаты, Цель, Проверки): no worktree, no git. */
export function bareDockContext(chatId: string): DockTabContext {
  return { chatId, worktreePath: null, activeSubChatId: null, planPath: null, mode: "agent" }
}

export function resetDockContexts(): void { published.clear(); wanted.clear(); emit() }

// ------------------------------------------------------------------------------------------------ «the phone is looking at this panel»

/**
 * The chat view loads some data only while its dock shows a tab (the full diff of «Изменения»: `isChangesShown` in ActiveChat). On a
 * phone the dock is never open, the panel is a screen of the phone shell. A phone panel says it is on screen here; the chat view reads
 * `usePhoneWantsPanel(chatId, tab)` next to `dock.isShown(tab)`.
 */
const wanted = new Map<string, Map<TabId, number>>()
const wantListeners = new Set<() => void>()
const emitWant = () => { for (const l of wantListeners) l() }
const subscribeWant = (listener: () => void) => { wantListeners.add(listener); return () => { wantListeners.delete(listener) } }

export function setPhonePanelShown(chatId: string, tab: TabId, on: boolean): void {
  const tabs = wanted.get(chatId) ?? new Map<TabId, number>()
  const next = (tabs.get(tab) ?? 0) + (on ? 1 : -1)
  if (next > 0) tabs.set(tab, next); else tabs.delete(tab)
  if (tabs.size) wanted.set(chatId, tabs); else wanted.delete(chatId)
  emitWant()
}

/** True while a phone panel shows `tab` of the chat. Cheap and safe to call on every platform (it is false off the phone). */
export function usePhoneWantsPanel(chatId: string | null | undefined, tab: TabId): boolean {
  return useSyncExternalStore(subscribeWant, () => !!chatId && (wanted.get(chatId)?.get(tab) ?? 0) > 0, () => false)
}

/** A phone panel is mounted for `tab`: tells the chat view to load what the tab needs. */
export function useReportPhonePanel(chatId: string | null, tab: TabId): void {
  useEffect(() => {
    if (!chatId) return
    setPhonePanelShown(chatId, tab, true)
    return () => setPhonePanelShown(chatId, tab, false)
  }, [chatId, tab])
}
