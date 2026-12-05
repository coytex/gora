/**
 * A message typed on Главная («Спросить Gora») waits here until the Gora chat takes it. The chat reads it with
 * `takePhoneHubPrompt()` when it mounts or becomes visible, puts it in its composer and sends it (patch for the integrator
 * in the area notes: chat-view-inner.tsx, hub mode).
 */
import { atom, useAtomValue } from "jotai"
import { useEffect, useRef } from "react"
import { appStore } from "../../../../../lib/jotai-store"

export const phoneHubPromptAtom = atom<string | null>(null)

export const setPhoneHubPrompt = (text: string) => appStore.set(phoneHubPromptAtom, text)

/** Returns the waiting message once and forgets it. */
export function takePhoneHubPrompt(): string | null {
  const text = appStore.get(phoneHubPromptAtom)
  if (text !== null) appStore.set(phoneHubPromptAtom, null)
  return text
}

/**
 * The Gora chat's side of the handoff: when a prompt waits, puts it in the composer (once the editor handle exists) and sends it.
 * Consuming the prompt nulls the atom, which re-runs the effect; the send timer therefore lives in a ref that only unmount
 * clears, otherwise the effect's own cleanup would cancel the send it has just scheduled (the text stayed unsent).
 */
export function usePhoneHubPromptSend({ enabled, getEditor, send }: { enabled: boolean; getEditor: () => { setValue: (text: string) => void } | null | undefined; send: () => void | Promise<void> }) {
  const prompt = useAtomValue(phoneHubPromptAtom)
  const sendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef({ getEditor, send })
  latest.current = { getEditor, send }
  useEffect(() => () => { if (sendTimer.current) clearTimeout(sendTimer.current) }, [])
  useEffect(() => {
    if (!enabled || !prompt) return
    let tries = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const attempt = () => {
      const editor = latest.current.getEditor()
      if (!editor) {
        if (++tries < 50) retry = setTimeout(attempt, 100)
        return
      }
      const text = takePhoneHubPrompt()
      if (!text) return
      editor.setValue(text)
      sendTimer.current = setTimeout(() => { sendTimer.current = undefined; void latest.current.send() }, 50)
    }
    attempt()
    return () => { if (retry) clearTimeout(retry) }
  }, [enabled, prompt])
}
