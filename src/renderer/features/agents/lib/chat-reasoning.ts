/**
 * The reasoning level and «Ультракод» per chat and provider, like the model
 * choice: a sub-chat keeps its own selection, a chat without one follows this
 * device's default for the provider (Settings → Модели keeps it in step with
 * the shared default). A project task's chat without its own selection runs
 * at the task's stored effort instead (what the task card shows). Codex keeps
 * its level in the exact model id; only its fan-out «Ультракод» (a model
 * without `[ultra]`) is stored here.
 *
 * The old two-state «Глубоко» switch (`preferences:extended-thinking-enabled`)
 * was a no-op on adaptive Claude models; an explicit «on» still reads as
 * «Высокий» until a level is picked.
 */
import { atom } from "jotai"
import { atomFamily } from "jotai/utils"
import { atomWithProfileStorage } from "../../../lib/profile-storage"
import { appStore } from "../../../lib/jotai-store"
import { isReasoningLevel, type ReasoningSelection } from "../../../../shared/model-config"

export const DEFAULT_REASONING: ReasoningSelection = { level: null, ultra: false }

const LEGACY_THINKING_KEY = "preferences:extended-thinking-enabled"

const chatReasoningStorageAtom = atomWithProfileStorage<Record<string, ReasoningSelection>>("agents:subChatReasoning", {}, { getOnInit: true })
const defaultReasoningStorageAtom = atomWithProfileStorage<Record<string, ReasoningSelection>>("agents:defaultReasoning", {}, { getOnInit: true })

/** A stored value that is not a selection (an older build, hand edits) counts as none. */
export function normalizeReasoning(value: unknown): ReasoningSelection | null {
  if (!value || typeof value !== "object") return null
  const raw = value as { level?: unknown; ultra?: unknown }
  const level = isReasoningLevel(raw.level) ? raw.level : null
  return { level, ultra: raw.ultra === true }
}

function legacyClaudeDefault(): ReasoningSelection | null {
  try {
    return globalThis.localStorage?.getItem(LEGACY_THINKING_KEY) === "true" ? { level: "high", ultra: false } : null
  } catch {
    return null
  }
}

const chatKey = (subChatId: string, provider: string) => `${subChatId}|${provider}`

/**
 * Task chats: the task's effort per `subChatId|provider`, kept in memory while
 * the chat is open (the composer fills it from `projectOrchestrator.taskForChat`).
 */
const taskReasoningAtom = atom<Record<string, ReasoningSelection>>({})

/** Sets or clears (`null`) the task effort a task chat's composer starts from. */
export function setTaskChatReasoning(subChatId: string, provider: string, selection: ReasoningSelection | null | undefined): void {
  if (!subChatId) return
  const key = chatKey(subChatId, provider)
  const current = appStore.get(taskReasoningAtom)
  const next = selection ? normalizeReasoning(selection) : null
  const existing = current[key]
  if (!next) {
    if (!existing) return
    const { [key]: _removed, ...rest } = current
    appStore.set(taskReasoningAtom, rest)
    return
  }
  if (existing && existing.level === next.level && existing.ultra === next.ultra) return
  appStore.set(taskReasoningAtom, { ...current, [key]: next })
}

/**
 * What a chat runs with for a provider: its own selection, else (a project
 * task's chat) the task's effort, else the default, else the provider's own default.
 */
export function resolveChatReasoning(
  stored: Record<string, ReasoningSelection>,
  defaults: Record<string, ReasoningSelection>,
  subChatId: string,
  provider: string,
  task: Record<string, ReasoningSelection> = {},
): ReasoningSelection {
  const own = subChatId ? normalizeReasoning(stored[chatKey(subChatId, provider)]) : null
  if (own) return own
  const fromTask = subChatId ? normalizeReasoning(task[chatKey(subChatId, provider)]) : null
  if (fromTask) return fromTask
  const fallback = normalizeReasoning(defaults[provider])
  if (fallback) return fallback
  return (provider === "claude-code" ? legacyClaudeDefault() : null) ?? DEFAULT_REASONING
}

/** `subChatId` empty = this device's default for new chats (the new-chat form). */
export const chatReasoningAtomFamily = atomFamily((key: { subChatId: string; provider: string }) =>
  atom(
    (get) => resolveChatReasoning(get(chatReasoningStorageAtom), get(defaultReasoningStorageAtom), key.subChatId, key.provider, get(taskReasoningAtom)),
    (get, set, next: ReasoningSelection) => {
      const value = normalizeReasoning(next) ?? DEFAULT_REASONING
      if (!key.subChatId) {
        set(defaultReasoningStorageAtom, { ...get(defaultReasoningStorageAtom), [key.provider]: value })
        return
      }
      const stored = get(chatReasoningStorageAtom)
      const current = normalizeReasoning(stored[chatKey(key.subChatId, key.provider)])
      if (current && current.level === value.level && current.ultra === value.ultra) return
      set(chatReasoningStorageAtom, { ...stored, [chatKey(key.subChatId, key.provider)]: value })
    },
  ),
  (a, b) => a.subChatId === b.subChatId && a.provider === b.provider,
)

/** The default for new chats on a provider (Settings sync and the new-chat form write it). */
export function setDefaultReasoning(provider: string, selection: ReasoningSelection): void {
  appStore.set(defaultReasoningStorageAtom, { ...appStore.get(defaultReasoningStorageAtom), [provider]: normalizeReasoning(selection) ?? DEFAULT_REASONING })
}

/** A sub-chat's selection, read when a turn is sent (transports). */
export function readChatReasoning(subChatId: string, provider: string): ReasoningSelection {
  return appStore.get(chatReasoningAtomFamily({ subChatId, provider }))
}

/**
 * The selection to send with a turn, pinned to the sub-chat (a later default
 * change must not change a running conversation). Undefined: send nothing.
 */
export function turnReasoning(subChatId: string, provider: string): ReasoningSelection | undefined {
  const selection = readChatReasoning(subChatId, provider)
  if (subChatId) appStore.set(chatReasoningAtomFamily({ subChatId, provider }), selection)
  return selection.level || selection.ultra ? selection : undefined
}
