"use client"

import * as DialogPrimitive from "@radix-ui/react-dialog"
import { useEffect, useMemo, useState } from "react"
import { ChevronLeft, ChevronRight, ImageOff, Moon, Sun, X } from "../../../../icons/gora"
import { formatDate, useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import type { ShotTheme, ShotViewport } from "../../../../../shared/design-pipeline"
import { choiceOf, neighbourShot, resolveShot, viewerOptions, type ShotChoice, type ShotItem } from "./build-model"
import { stateName, VIEWPORT_ICON } from "./shot-strip"

const chip = "flex h-7 items-center gap-1 rounded-md px-2 text-meta transition-colors"
const pressedClass = "bg-foreground/[0.12] text-foreground"
const idleClass = "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"

/**
 * The large view of a screen's pictures: one picture at its own size, with a switch for the window, the theme and the state (each
 * shows only what the screen has), arrows and ← → to walk through all of them. Closes with Esc or the cross.
 */
export function ShotViewer({ shots, startId, title, onClose }: { shots: readonly ShotItem[]; startId: string; title: string; onClose: () => void }) {
  const t = useT()
  const first = shots.find((s) => s.id === startId) ?? shots[0] ?? null
  const [pick, setPick] = useState<{ choice: ShotChoice; priority?: keyof ShotChoice } | null>(first ? { choice: choiceOf(first) } : null)
  const [failed, setFailed] = useState<string | null>(null)
  const shot = useMemo(() => (pick ? resolveShot(shots, pick.choice, pick.priority) : null), [shots, pick])
  const options = useMemo(() => (shot ? viewerOptions(shots, choiceOf(shot)) : null), [shots, shot])
  const walk = (step: 1 | -1) => {
    const next = shot ? neighbourShot(shots, shot.id, step) : null
    if (next) setPick({ choice: choiceOf(next) })
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") walk(1)
      else if (e.key === "ArrowLeft") walk(-1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // `walk` reads the current picture
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shot?.id, shots])

  if (!shot || !options) return null
  // what the owner presses is what they get when it exists; the rest of the choice is the picture they were looking at
  const set = (patch: Partial<ShotChoice>) => setPick({ choice: { ...choiceOf(shot), ...patch }, priority: Object.keys(patch)[0] as keyof ShotChoice })
  const windowName = t(`structure.designBuild.viewport.${shot.viewport}`)
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <DialogPrimitive.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100%-2rem)] w-[min(1120px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-2 rounded-xl border border-foreground/10 bg-background p-3 outline-none" data-testid="build-viewer">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 pr-8">
            <DialogPrimitive.Title className="min-w-0 truncate text-body font-medium text-foreground" data-testid="build-viewer-title">{title}</DialogPrimitive.Title>
            <div className="flex items-center gap-0.5" role="group" aria-label={t("structure.designBuild.viewer.window")}>
              {options.viewports.map((v: ShotViewport) => {
                const Icon = VIEWPORT_ICON[v]
                return <button key={v} type="button" aria-pressed={v === shot.viewport} onClick={() => set({ viewport: v })} className={cn(chip, v === shot.viewport ? pressedClass : idleClass)} data-testid="build-viewer-viewport" data-viewport={v}><Icon className="h-3.5 w-3.5" />{t(`structure.designBuild.viewport.${v}`)}</button>
              })}
            </div>
            {options.themes.length > 1 ? (
              <div className="flex items-center gap-0.5" role="group" aria-label={t("structure.designBuild.viewer.theme")}>
                {options.themes.map((th: ShotTheme) => (
                  <button key={th} type="button" aria-pressed={th === shot.theme} onClick={() => set({ theme: th })} className={cn(chip, th === shot.theme ? pressedClass : idleClass)} data-testid="build-viewer-theme" data-theme={th}>{th === "light" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}{t(`structure.designBuild.theme.${th}`)}</button>
                ))}
              </div>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-center gap-0.5" role="group" aria-label={t("structure.designBuild.viewer.state")}>
              {options.states.map((s) => <button key={s} type="button" aria-pressed={s === shot.state} onClick={() => set({ state: s })} className={cn(chip, s === shot.state ? pressedClass : idleClass)} data-testid="build-viewer-state" data-state={s}>{stateName(t, s)}</button>)}
            </div>
          </div>
          <div className="relative flex min-h-[200px] min-w-0 flex-1 items-start justify-center overflow-auto rounded-lg bg-foreground/[0.04] p-2">
            {failed === shot.id ? (
              <div className="flex h-[240px] flex-col items-center justify-center gap-2 text-meta text-muted-foreground" data-testid="build-viewer-failed"><ImageOff className="h-5 w-5" />{t("structure.designBuild.viewer.failed")}</div>
            ) : (
              <img key={shot.id} src={shot.url} alt={t("structure.designBuild.shot.alt", { title, state: stateName(t, shot.state), window: windowName })} onError={() => setFailed(shot.id)} className="h-auto max-h-[70vh] w-auto max-w-full rounded-md border border-foreground/10 bg-background" data-testid="build-viewer-image" />
            )}
            {shots.length > 1 ? (
              <>
                <button type="button" onClick={() => walk(-1)} className="absolute left-3 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background" aria-label={t("structure.designBuild.viewer.prev")} data-testid="build-viewer-prev"><ChevronLeft className="h-4 w-4" /></button>
                <button type="button" onClick={() => walk(1)} className="absolute right-3 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background" aria-label={t("structure.designBuild.viewer.next")} data-testid="build-viewer-next"><ChevronRight className="h-4 w-4" /></button>
              </>
            ) : null}
          </div>
          <p className="text-meta text-muted-foreground" data-testid="build-viewer-caption">{t("structure.designBuild.viewer.caption", { state: stateName(t, shot.state), window: windowName, theme: t(`structure.designBuild.theme.${shot.theme}`), date: formatDate(shot.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) })}</p>
          <DialogPrimitive.Close className="absolute right-3 top-3 flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground" aria-label={t("common.close")} data-testid="build-viewer-close"><X className="h-3.5 w-3.5" /></DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
