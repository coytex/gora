"use client"

import { ChevronLeft, ChevronRight, MoreHorizontal, X } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"

/** The viewer's header on a phone: ✕, the name with its place in the folder, ‹ ›, «…» (the rest is in the sheet). */
export function PhoneViewerHead({ name, position, onClose, onPrev, onNext, onMore }: {
  name: string
  position: string
  onClose: () => void
  onPrev: (() => void) | null
  onNext: (() => void) | null
  onMore: () => void
}) {
  const t = useT()
  return (
    <div className="gora-pf-vhead">
      <button type="button" className="gora-pf-ib" aria-label={t("phoneFiles.closeViewer")} onClick={onClose}><X size={22} /></button>
      <span className="gora-pf-vtitle"><span className="gora-pf-ell">{name}</span><span className="gora-pf-meta gora-pf-ell">{position}</span></span>
      {(onPrev || onNext) && (
        <>
          <button type="button" className="gora-pf-ib" aria-label={t("files.viewer.previous")} disabled={!onPrev} onClick={() => onPrev?.()}><ChevronLeft size={22} /></button>
          <button type="button" className="gora-pf-ib" aria-label={t("files.viewer.next")} disabled={!onNext} onClick={() => onNext?.()}><ChevronRight size={22} /></button>
        </>
      )}
      <button type="button" className="gora-pf-ib" aria-label={t("common.more")} onClick={onMore}><MoreHorizontal size={22} /></button>
    </div>
  )
}

/** A horizontal swipe on the viewer's stage: -1 = next file (finger moved left), 1 = previous; null when it was not a clear swipe. */
export function swipeDirection(dx: number, dy: number): 1 | -1 | null {
  if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.6) return null
  return dx > 0 ? 1 : -1
}
