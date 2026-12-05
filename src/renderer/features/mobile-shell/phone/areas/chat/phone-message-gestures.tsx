import { useEffect, useState, type RefObject } from "react"
import { toast } from "sonner"
import { useT } from "../../../../../lib/i18n"
import { PhoneSheet, PhoneSheetRow } from "../../phone-sheet"
import { usePhoneShell } from "../../../viewport"

export const LONG_PRESS_MS = 450
const MOVE_TOLERANCE = 10
const SKIP = 'a[href], button, input, textarea, select, [contenteditable="true"], [data-tool-row], pre'

export interface MessageTarget { kind: "user" | "assistant"; id: string; text: string }

/** The message under a node: the owner's bubble or an assistant turn, with the text a long-press copies. Null elsewhere (a tool row, a code block, a control). */
export function findMessageTarget(node: EventTarget | null): MessageTarget | null {
  const el = node instanceof Element ? node : null
  if (!el || el.closest(SKIP)) return null
  const user = el.closest<HTMLElement>("[data-user-message-id]")
  if (user) {
    const text = Array.from(user.querySelectorAll<HTMLElement>('[data-part-type="text"]')).map((n) => n.textContent ?? "").join("\n").trim()
    return text ? { kind: "user", id: user.dataset.userMessageId ?? "", text } : null
  }
  const assistant = el.closest<HTMLElement>("[data-assistant-message-id]")
  if (assistant) {
    const parts = Array.from(assistant.querySelectorAll<HTMLElement>('[data-part-type="text"]')).map((n) => n.textContent ?? "").filter(Boolean)
    const text = (parts.length ? parts.join("\n\n") : Array.from(assistant.children).filter((c) => !c.matches("[data-message-actions]")).map((c) => c.textContent ?? "").join("\n")).trim()
    return text ? { kind: "assistant", id: assistant.dataset.assistantMessageId ?? "", text } : null
  }
  return null
}

/**
 * Long-press on a message (the owner's or an answer) opens an actions sheet: copy, select text, branch from here. Phone only;
 * renders nothing elsewhere. Mounted by the chat next to its scroll container so a streaming feed is never touched.
 */
export function PhoneMessageGestures({ containerRef, onFork }: { containerRef: RefObject<HTMLElement | null>; onFork?: (messageId: string) => void }) {
  const phone = usePhoneShell()
  const t = useT()
  const [target, setTarget] = useState<MessageTarget | null>(null)
  const [selecting, setSelecting] = useState<string | null>(null)

  useEffect(() => {
    if (!phone) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let start: { x: number; y: number } | null = null
    let fired = false
    let swallowUntil = 0
    const inside = (node: EventTarget | null) => node instanceof Node && !!containerRef.current?.contains(node)
    const cancel = () => { if (timer) clearTimeout(timer); timer = null; start = null }
    // the finger lifting after a long press would click the message under it: that one click is swallowed
    const onEnd = () => { cancel(); if (fired) { fired = false; swallowUntil = Date.now() + 400 } }
    const onStart = (event: TouchEvent) => {
      cancel()
      if (event.touches.length !== 1 || !inside(event.target)) return
      const found = findMessageTarget(event.target)
      if (!found) return
      const touch = event.touches[0]!
      start = { x: touch.clientX, y: touch.clientY }
      timer = setTimeout(() => { timer = null; fired = true; setTarget(found) }, LONG_PRESS_MS)
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (start && touch && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > MOVE_TOLERANCE) cancel()
    }
    // Android opens its own text menu on a long press; the sheet replaces it on messages
    const onMenu = (event: Event) => { if (inside(event.target) && findMessageTarget(event.target)) event.preventDefault() }
    const onClick = (event: MouseEvent) => {
      if (Date.now() < swallowUntil) { event.preventDefault(); event.stopPropagation(); swallowUntil = 0 }
    }
    document.addEventListener("touchstart", onStart, { passive: true })
    document.addEventListener("touchmove", onMove, { passive: true })
    document.addEventListener("touchend", onEnd)
    document.addEventListener("touchcancel", cancel)
    document.addEventListener("contextmenu", onMenu)
    document.addEventListener("click", onClick, true)
    return () => {
      cancel()
      document.removeEventListener("touchstart", onStart)
      document.removeEventListener("touchmove", onMove)
      document.removeEventListener("touchend", onEnd)
      document.removeEventListener("touchcancel", cancel)
      document.removeEventListener("contextmenu", onMenu)
      document.removeEventListener("click", onClick, true)
    }
  }, [phone, containerRef])

  if (!phone) return null
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => toast.success(t("common.copied")), () => undefined)
    setTarget(null)
  }
  return (
    <>
      {target && (
        <PhoneSheet open onOpenChange={(o) => { if (!o) setTarget(null) }} title={t("phoneChat.msg.sheet")}>
          <PhoneSheetRow onClick={() => copy(target.text)}>{t("phoneChat.msg.copy")}</PhoneSheetRow>
          <PhoneSheetRow onClick={() => setSelecting(target.text)}>{t("phoneChat.msg.select")}</PhoneSheetRow>
          {target.kind === "assistant" && onFork && <PhoneSheetRow onClick={() => { onFork(target.id); setTarget(null) }}>{t("phoneChat.msg.fork")}</PhoneSheetRow>}
        </PhoneSheet>
      )}
      {selecting !== null && (
        <PhoneSheet open onOpenChange={(o) => { if (!o) setSelecting(null) }} title={t("phoneChat.msg.selectTitle")}>
          <div className="gora-pm-select" data-selectable="">{selecting}</div>
        </PhoneSheet>
      )}
    </>
  )
}
