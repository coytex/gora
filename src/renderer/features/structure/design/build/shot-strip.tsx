"use client"

import { useState } from "react"
import { DeviceLaptop, DevicePhone, DeviceTablet, ImageOff, Moon, Sun } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import type { ShotTheme, ShotViewport } from "../../../../../shared/design-pipeline"
import { groupShots, stripShots, type ShotItem } from "./build-model"

export const VIEWPORT_ICON = { phone: DevicePhone, tablet: DeviceTablet, desktop: DeviceLaptop } as const

/** The five states have names of their own; a custom state is shown as written. */
export function stateName(t: ReturnType<typeof useT>, state: string): string {
  return (["ready", "loading", "empty", "error", "edge"] as const).includes(state as never) ? t(`structure.designBuild.state.${state}`) : state
}

/** One picture on a card: lazy, with a quiet stand-in when the file cannot be loaded. */
export function ShotThumb({ shot, onOpen, label, className }: { shot: ShotItem; onOpen?: (shot: ShotItem) => void; label: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  const phone = shot.viewport === "phone"
  const body = failed ? (
    <span className="flex h-full w-full items-center justify-center bg-foreground/[0.04] text-muted-foreground"><ImageOff className="h-4 w-4" /></span>
  ) : (
    <img src={shot.url} alt={label} loading="lazy" draggable={false} onError={() => setFailed(true)} className="h-full w-full object-cover object-top" />
  )
  const frame = cn("block flex-shrink-0 overflow-hidden rounded-sm border border-foreground/15 bg-background", phone ? "h-[88px] w-[44px]" : shot.viewport === "tablet" ? "h-[72px] w-[54px]" : "h-[76px] w-[120px]", className)
  return onOpen ? (
    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(shot) }} className={cn(frame, "transition-opacity hover:opacity-85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0034FF]")} title={label} aria-label={label} data-testid="build-shot" data-shot={shot.id} data-viewport={shot.viewport} data-theme={shot.theme} data-state={shot.state}>{body}</button>
  ) : <span className={frame} title={label}>{body}</span>
}

const segment = "flex h-6 items-center gap-1 rounded-md px-1.5 text-meta transition-colors"

/**
 * The pictures of a card, grouped: a switch for the window (phone, tablet, laptop; only the ones the screen has), a switch for
 * the theme, and one thumbnail per state. A click opens the viewer on that picture.
 */
export function ShotStrip({ shots, onOpen, limit = 5 }: { shots: readonly ShotItem[]; onOpen: (shot: ShotItem) => void; limit?: number }) {
  const t = useT()
  const groups = groupShots(shots)
  const [viewport, setViewport] = useState<ShotViewport | null>(null)
  const [theme, setTheme] = useState<ShotTheme>("light")
  if (groups.length === 0) return null
  const group = groups.find((g) => g.viewport === viewport) ?? groups[groups.length - 1]!
  const strip = stripShots(group, theme, limit)
  const themes = group.themes.map((g) => g.theme)
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="build-shot-strip">
      {groups.length > 1 || themes.length > 1 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {groups.length > 1 ? groups.map((g) => {
            const Icon = VIEWPORT_ICON[g.viewport]
            const pressed = g.viewport === group.viewport
            return (
              <button key={g.viewport} type="button" onClick={(e) => { e.stopPropagation(); setViewport(g.viewport) }} aria-pressed={pressed} title={t(`structure.designBuild.viewport.${g.viewport}`)} aria-label={t(`structure.designBuild.viewport.${g.viewport}`)} data-testid="build-strip-viewport" data-viewport={g.viewport} className={cn(segment, pressed ? "bg-foreground/[0.09] text-foreground" : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground")}>
                <Icon className="h-3.5 w-3.5" /><span className="tabular-nums">{g.count}</span>
              </button>
            )
          }) : null}
          {themes.length > 1 ? (
            <span className="ml-auto flex items-center gap-0.5">
              {themes.map((th) => (
                <button key={th} type="button" onClick={(e) => { e.stopPropagation(); setTheme(th) }} aria-pressed={th === strip.theme} title={t(`structure.designBuild.theme.${th}`)} aria-label={t(`structure.designBuild.theme.${th}`)} data-testid="build-strip-theme" data-theme={th} className={cn(segment, "px-1", th === strip.theme ? "bg-foreground/[0.09] text-foreground" : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground")}>
                  {th === "light" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                </button>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 items-end gap-1.5 overflow-hidden">
        {strip.shown.map((s) => (
          <span key={s.id} className="flex min-w-0 flex-shrink-0 flex-col gap-0.5">
            <ShotThumb shot={s} onOpen={onOpen} label={t("structure.designBuild.shot.open", { state: stateName(t, s.state), window: t(`structure.designBuild.viewport.${s.viewport}`), theme: t(`structure.designBuild.theme.${s.theme}`) })} />
            <span className="max-w-[56px] truncate text-[10.5px] leading-3 text-muted-foreground">{stateName(t, s.state)}</span>
          </span>
        ))}
        {strip.more > 0 ? <span className="mb-4 flex-shrink-0 rounded-full bg-foreground/[0.06] px-1.5 text-meta leading-5 tabular-nums text-muted-foreground" data-testid="build-strip-more">+{strip.more}</span> : null}
      </div>
    </div>
  )
}
