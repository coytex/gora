"use client"

import { useAtomValue } from "jotai"
import { memo } from "react"
import { useT } from "../../../lib/i18n"
import { parseRouteNote, routeNoteLine } from "../../../../shared/route-note"
import { routeNotesAtom } from "../atoms/route-notes"

/** One quiet line under the owner's message when the server ran the turn elsewhere than asked: live from the start reply, then from the stored message. */
export const RouteNoteLine = memo(function RouteNoteLine({ messageId, metadata }: { messageId: string; metadata?: { route?: unknown } | null }) {
  const t = useT()
  const live = useAtomValue(routeNotesAtom).get(messageId)
  const note = live ?? parseRouteNote(metadata?.route)
  if (!note) return null
  const { key, params } = routeNoteLine(note)
  return <p className="mt-1 max-w-[85%] text-caption text-muted-foreground" data-route-note={note.kind} title={note.note}>{t(key, params)}</p>
})
