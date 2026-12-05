import { useCallback, useMemo, useRef, useState, type RefObject } from "react"
import { useT } from "../../../lib/i18n"
import { trpc, trpcClient } from "../../../lib/trpc"
import { detectPaste, type SecretDetection } from "../../../../shared/secrets/detect"
import { secretErrorCode, useSecretsForProject } from "../../secrets/use-secrets"
import type { AgentsMentionsEditorHandle } from "../mentions"
import { defaultSecretName, normalizeSecretName, secretNameProblem, splitAroundDetection, type SecretNameProblem } from "../lib/secret-capture"
import { insertTextAtCursor, type SecretPasteInfo } from "../utils/paste-text"

export type SecretScope = "project" | "global"

interface Pending {
  /** The text still to place: before + key + after. Lives in memory only, never in the DOM, a draft or an undo snapshot. */
  rest: string
  detection: SecretDetection
  before: string
  after: string
  name: string
  scope: SecretScope
  range: Range | null
  editable: HTMLElement | null
}

export interface SecretCapture {
  /** The offer to show; null when no pasted key waits for an answer. */
  offer: null | {
    kind: SecretDetection["kind"]
    length: number
    name: string
    scope: SecretScope
    canProject: boolean
    problem: SecretNameProblem
    replaces: boolean
    busy: boolean
    error: string | null
  }
  onSecretPaste: (info: SecretPasteInfo) => void
  setName: (name: string) => void
  setScope: (scope: SecretScope) => void
  save: () => Promise<void>
  keepAsText: () => void
  cancel: () => void
}

function currentRange(editable: HTMLElement | null): Range | null {
  const selection = typeof window !== "undefined" ? window.getSelection() : null
  if (!editable || !selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  return editable.contains(range.startContainer) ? range.cloneRange() : null
}

/**
 * Pasted API keys: the composer asks «save as a secret?» instead of inserting
 * the value. On accept the value goes to the server vault in its own call and
 * the editor receives a chip (`@[secret:NAME]`); the agent only ever sees the
 * name. The raw value is held in this hook's state until the owner answers.
 */
export function useSecretCapture({ editorRef, projectId }: { editorRef: RefObject<AgentsMentionsEditorHandle | null>; projectId?: string | null }): SecretCapture {
  const t = useT()
  const utils = trpc.useUtils()
  const { data: known } = useSecretsForProject(projectId)
  const taken = useMemo(() => known.map(item => item.name), [known])
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const queue = useRef<SecretPasteInfo[]>([])
  const pendingRef = useRef<Pending | null>(null)
  const takenRef = useRef(taken)
  takenRef.current = taken
  const projectRef = useRef(projectId)
  projectRef.current = projectId

  const set = useCallback((next: Pending | null) => {
    pendingRef.current = next
    setPending(next)
  }, [])

  const restoreSelection = useCallback((p: { editable: HTMLElement | null; range: Range | null }) => {
    p.editable?.focus()
    if (!p.editable) editorRef.current?.focus()
    const selection = window.getSelection()
    if (p.range && p.editable?.contains(p.range.startContainer) && selection) {
      selection.removeAllRanges()
      selection.addRange(p.range)
    }
  }, [editorRef])

  /** Offer the first key in `text`, or insert `text` as it is when it holds none. Returns after the editor is current. */
  const present = useCallback((text: string, editable: HTMLElement | null) => {
    const detection = detectPaste(text)
    if (!detection) {
      const next = queue.current.shift()
      if (text && editable) insertTextAtCursor(text, editable)
      if (next) present(next.text, next.editable)
      else set(null)
      return
    }
    const { before, after } = splitAroundDetection(text, detection)
    setError(null)
    set({
      rest: text, detection, before, after,
      name: defaultSecretName(detection, takenRef.current),
      scope: projectRef.current ? "project" : "global",
      range: currentRange(editable), editable,
    })
  }, [set])

  const onSecretPaste = useCallback((info: SecretPasteInfo) => {
    if (pendingRef.current) { queue.current.push(info); return }
    present(info.text, info.editable)
  }, [present])

  /** The answer is placed: continue with the rest of the paste, then the next queued paste. */
  const finish = useCallback((p: Pending, rest: string) => {
    if (rest) {
      present(rest, p.editable)
      return
    }
    const next = queue.current.shift()
    if (next) present(next.text, next.editable)
    else set(null)
  }, [present, set])

  const save = useCallback(async () => {
    const p = pendingRef.current
    if (!p || busy) return
    if (secretNameProblem(p.name)) return
    setBusy(true)
    setError(null)
    try {
      const meta = await trpcClient.secrets.set.mutate({
        name: p.name, value: p.detection.value, scope: p.scope, ...(p.scope === "project" && projectRef.current ? { projectId: projectRef.current } : {}),
      }) as { name: string; last4: string }
      restoreSelection(p)
      if (p.before && p.editable) insertTextAtCursor(p.before, p.editable)
      editorRef.current?.insertMention({ id: `secret:${meta.name}`, label: `${meta.name} ••••${meta.last4}`, path: "", repository: "", type: "secret" })
      void utils.secrets.list.invalidate()
      finish(p, p.after)
    } catch (e) {
      const code = secretErrorCode(e)
      setError(code ? t(`chat.secrets.error.${code}`) : t("chat.secrets.error.failed"))
    } finally {
      setBusy(false)
    }
  }, [busy, editorRef, finish, restoreSelection, t, utils])

  const keepAsText = useCallback(() => {
    const p = pendingRef.current
    if (!p) return
    restoreSelection(p)
    if (p.editable) insertTextAtCursor(p.rest, p.editable)
    finish(p, "")
  }, [finish, restoreSelection])

  const cancel = useCallback(() => {
    const p = pendingRef.current
    if (!p) return
    restoreSelection(p)
    finish(p, "")
  }, [finish, restoreSelection])

  const setName = useCallback((raw: string) => {
    const p = pendingRef.current
    if (p) set({ ...p, name: normalizeSecretName(raw) })
  }, [set])
  const setScope = useCallback((scope: SecretScope) => {
    const p = pendingRef.current
    if (p) set({ ...p, scope })
  }, [set])

  const offer = pending ? {
    kind: pending.detection.kind,
    length: pending.detection.value.length,
    name: pending.name,
    scope: pending.scope,
    canProject: !!projectId,
    problem: secretNameProblem(pending.name),
    replaces: known.some(item => item.name === pending.name && item.scope === pending.scope && (item.scope === "global" || item.projectId === projectId)),
    busy,
    error,
  } : null

  return { offer, onSecretPaste, setName, setScope, save, keepAsText, cancel }
}
