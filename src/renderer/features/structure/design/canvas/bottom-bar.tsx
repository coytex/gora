"use client"

import { useState, type ReactNode } from "react"
import { Circle, Loader2, MousePointer2, Send, Square, StickyNote, Type, X } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import { FrameGlyph } from "./canvas-glyphs"

export type Tool = "select" | "frame" | "rect" | "ellipse" | "text" | "note"
const TOOLS: ReadonlyArray<{ id: Tool; key: string; icon: (c: string) => ReactNode }> = [
  { id: "select", key: "V", icon: (c) => <MousePointer2 className={c} /> },
  { id: "frame", key: "F", icon: (c) => <FrameGlyph className={c} /> },
  { id: "rect", key: "R", icon: (c) => <Square className={c} /> },
  { id: "ellipse", key: "O", icon: (c) => <Circle className={c} /> },
  { id: "text", key: "T", icon: (c) => <Type className={c} /> },
  { id: "note", key: "C", icon: (c) => <StickyNote className={c} /> },
]

/** The bottom of the canvas: the tools, and the «Спросить ИИ» bar whose chip says what the request is about (the selection). */
export function BottomBar(p: { tool: Tool; onTool: (t: Tool) => void; canEdit: boolean; chip: string | null; onClearChip: () => void; onSend: (text: string) => Promise<boolean>; canAsk: boolean; suggestions: readonly string[] }) {
  const t = useT()
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const send = async () => {
    const v = text.trim()
    if (!v || busy || !p.canAsk) return
    setBusy(true)
    try { if (await p.onSend(v)) setText("") } finally { setBusy(false) }
  }
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex flex-col items-center gap-1.5 px-3">
      {text === "" && p.canAsk ? (
        <div className="pointer-events-auto flex max-w-full flex-wrap justify-center gap-1.5" data-testid="canvas-ask-suggestions">
          {p.suggestions.map((s) => <button key={s} type="button" className="max-w-[240px] truncate rounded-full bg-background/95 px-2.5 py-0.5 text-meta text-muted-foreground shadow-sm ring-1 ring-border hover:text-foreground" onClick={() => setText(s)}>{s}</button>)}
        </div>
      ) : null}
      <div className="pointer-events-auto flex w-full max-w-[640px] items-center gap-1 rounded-xl bg-background/95 p-1 shadow-md ring-1 ring-border" data-testid="canvas-bottom-bar">
        <div className="flex flex-shrink-0 items-center gap-0.5" role="toolbar" aria-label={t("structure.designCanvasEditor.tools")} data-testid="canvas-tools">
          {TOOLS.map((tl) => (
            <button key={tl.id} type="button" disabled={!p.canEdit && tl.id !== "select"} onClick={() => p.onTool(tl.id)} aria-pressed={p.tool === tl.id} title={`${t(`structure.designCanvasEditor.tool.${tl.id}`)} (${tl.key})`} aria-label={t(`structure.designCanvasEditor.tool.${tl.id}`)} className={cn("flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40", p.tool === tl.id ? "bg-[#0a4dff] text-white" : "text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground")} data-testid={`canvas-tool-${tl.id}`}>
              {tl.icon("h-3.5 w-3.5")}
            </button>
          ))}
        </div>
        <span className="mx-0.5 h-5 w-px flex-shrink-0 bg-border" />
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {p.chip ? (
            <span className="flex max-w-[160px] flex-shrink-0 items-center gap-1 rounded bg-[#0a4dff]/10 px-1.5 py-0.5 text-meta text-[#0a4dff] dark:text-[#9db0ff]" data-testid="canvas-ask-chip">
              <span className="truncate">{p.chip}</span>
              <button type="button" onClick={p.onClearChip} aria-label={t("structure.designCanvasEditor.clearSelection")} title={t("structure.designCanvasEditor.clearSelection")} className="flex-shrink-0"><X className="h-3 w-3" /></button>
            </span>
          ) : null}
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } e.stopPropagation() }}
            placeholder={p.canAsk ? t("structure.designCanvasEditor.askPlaceholder") : t("structure.designCanvasEditor.askNoChat")}
            disabled={!p.canAsk}
            className="h-7 min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-60"
            aria-label={t("structure.designCanvasEditor.ask")}
            data-testid="canvas-ask-input"
          />
        </div>
        <button type="button" onClick={() => void send()} disabled={!text.trim() || busy || !p.canAsk} title={t("structure.designCanvasEditor.askSend")} aria-label={t("structure.designCanvasEditor.askSend")} className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-[#0a4dff] text-white hover:bg-[#0a4dff]/90 disabled:opacity-40" data-testid="canvas-ask-send">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  )
}
