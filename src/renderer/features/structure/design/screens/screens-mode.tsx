"use client"

import { useCallback, useState } from "react"
import { Square } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { CanvasEditor } from "../canvas/canvas-editor"
import type { DesignModeViewProps } from "../registry"
import { ScreensView } from "./screens-view"
import { useDesignGenerate } from "../generate/generate-panel"
import { useIsOwner } from "../build/use-owner"

const key = (projectId: string) => `gora.designCanvas.${projectId}`
function readPref(projectId: string): boolean | null {
  try { const v = localStorage.getItem(key(projectId)); return v === "1" ? true : v === "0" ? false : null } catch { return null }
}

/**
 * The «Экраны» mode: the canvas editor when the project has boards (or the owner opened it), the screens map otherwise; a small
 * button moves between them. The map and everything else of the mode stay as they were.
 */
export function ScreensMode(props: DesignModeViewProps) {
  const t = useT()
  const { projectId } = props
  const owner = useIsOwner()
  const [pref, setPref] = useState<boolean | null>(() => readPref(projectId))
  const docQ = trpc.design.canvasRev.useQuery({ projectId }, { retry: false, staleTime: 10_000, refetchOnWindowFocus: false })
  const choose = useCallback((on: boolean) => { setPref(on); try { localStorage.setItem(key(projectId), on ? "1" : "0") } catch { /* private mode */ } }, [projectId])
  const hasBoards = (docQ.data?.boards ?? 0) > 0
  const showCanvas = pref ?? hasBoards
  const gen = useDesignGenerate({ projectId, owner, onCanvas: showCanvas })
  // One wrapper for both views: the generate panel stays open (and keeps what was typed) when a pick turns the map into the canvas.
  return (
    <div className="flex h-full min-h-0 min-w-0">
      <div className="relative h-full min-h-0 min-w-0 flex-1">
      {showCanvas ? <CanvasEditor projectId={projectId} chatId={props.chatId ?? undefined} onBack={() => choose(false)} /> : (
        <>
          <ScreensView {...props} />
          <button type="button" onClick={() => choose(true)} className="absolute left-1/2 top-2 z-20 flex h-7 -translate-x-1/2 items-center gap-1 rounded-md bg-background/95 px-2 text-meta text-muted-foreground shadow-sm ring-1 ring-border hover:text-foreground" title={t("structure.designCanvas.open")} data-testid="canvas-open">
            <Square className="h-3 w-3" />
            {t("structure.designCanvas.open")}
          </button>
        </>
      )}
      {gen.entry}
      </div>
      {gen.panel}
    </div>
  )
}
