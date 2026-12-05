"use client"

import { useEffect, useRef, useState } from "react"
import type { ResultCardView, ShotBox, ShotSize } from "../../../shared/preview-results"
import { Button } from "../../components/ui/button"
import { Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import type { MadeUpItem } from "../../../shared/passport"
import { MacApplyRow } from "../mac-mirror/mac-apply-row"
import { MadeUpList, type MadeUpAction } from "./made-up-list"
import { acceptBlocked, applyErrorLine, cardStateKey, isOpenCard } from "./results-lib"

interface ResultCardProps {
  card: ResultCardView
  busy: boolean
  /** The accept ran into changes of the main site. */
  conflict: boolean
  /** Show the chat's name (the feed does, the preview of that chat does not). */
  showChat: boolean
  onAccept: () => void
  onReject: () => void
  /** «Отменить»: take the added work back out of the main site. */
  onUndo?: () => void
  onRework: (text: string) => void
  onAskResolve: () => void
  onOpenChat: () => void
  /** The project adds finished work to the main site by itself: no «Отклонить», and the card says so. */
  autoApply?: boolean
  /** The preview shows the card as one line; the feed shows it whole. */
  compact?: boolean
  onResolve: (item: MadeUpItem, action: MadeUpAction, replacement?: string) => void
  onOpenPassport: () => void
  className?: string
}

const stateTone: Record<ResultCardView["state"], string> = {
  waiting: "bg-accent text-foreground",
  working: "bg-muted text-muted-foreground",
  rework: "bg-muted text-foreground",
  accepted: "bg-muted text-muted-foreground",
  rejected: "bg-muted text-muted-foreground",
}

function Picture({ card, kind, size, onScroll, scrollRef }: { card: ResultCardView; kind: "before" | "after"; size: ShotSize; onScroll: (el: HTMLDivElement) => void; scrollRef: React.RefObject<HTMLDivElement | null> }) {
  const t = useT()
  const query = trpc.results.picture.useQuery({ cardId: card.id, kind, size, rev: card.shotsAt }, { staleTime: Number.POSITIVE_INFINITY, retry: 1 })
  const regions = card.regions[size]
  const boxes: ShotBox[] = regions ? regions[kind] : []
  const dims = regions ? (kind === "before" ? regions.beforeSize : regions.afterSize) : null
  return (
    <div className="min-w-0 flex-1">
      <div className="mb-1 text-meta text-muted-foreground">{kind === "before" ? t("chat.preview.results.was") : t("chat.preview.results.now")}</div>
      <div
        ref={scrollRef}
        onScroll={(event) => onScroll(event.currentTarget)}
        className="max-h-[340px] overflow-y-auto rounded-sm border border-hairline bg-white"
        data-testid={`result-picture-${kind}`}
      >
        {query.data?.url ? (
          <div className="relative">
            <img src={query.data.url} alt={kind === "before" ? t("chat.preview.results.was") : t("chat.preview.results.now")} draggable={false} className="block w-full select-none" />
            {dims
              ? boxes.map((box, index) => (
                  <div
                    key={index}
                    data-testid="result-outline"
                    className="pointer-events-none absolute rounded-[2px] border-2 border-primary bg-primary/10"
                    style={{ left: `${(box.x / dims.w) * 100}%`, top: `${(box.y / dims.h) * 100}%`, width: `${(box.w / dims.w) * 100}%`, height: `${(box.h / dims.h) * 100}%` }}
                  />
                ))
              : null}
          </div>
        ) : (
          <div className="flex h-24 items-center justify-center text-meta text-muted-foreground">
            {query.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : t("chat.preview.results.pictureMissing")}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * One result: what was done in a sentence, «Было» and «Стало» side by side (desktop or phone width) with the changed
 * place outlined, and the owner's three answers. The raw story of the run stays behind «Как это было».
 */
export function ResultCard({ card, busy, conflict, showChat, onAccept, onReject, onUndo, onRework, onAskResolve, onOpenChat, compact = false, autoApply = false, onResolve, onOpenPassport, className }: ResultCardProps) {
  const t = useT()
  const [expanded, setExpanded] = useState(!compact)
  const [size, setSize] = useState<ShotSize>(card.sizes[0] ?? "desktop")
  const [reworking, setReworking] = useState(false)
  const [text, setText] = useState("")
  const beforeRef = useRef<HTMLDivElement | null>(null)
  const afterRef = useRef<HTMLDivElement | null>(null)
  const syncing = useRef(false)
  useEffect(() => {
    if (!card.sizes.includes(size) && card.sizes[0]) setSize(card.sizes[0])
  }, [card.sizes, size])

  const syncScroll = (from: HTMLDivElement) => {
    if (syncing.current) return
    const other = from === beforeRef.current ? afterRef.current : beforeRef.current
    if (!other) return
    syncing.current = true
    other.scrollTop = from.scrollTop
    requestAnimationFrame(() => {
      syncing.current = false
    })
  }

  const open = isOpenCard(card)
  const stateWord = t(cardStateKey(card, autoApply))
  const addLabel = autoApply ? t("chat.preview.results.addToSite") : t("chat.preview.results.accept")
  const undoButton = card.applied && onUndo ? (
    <Button variant="ghost" size="sm" className="h-6 px-2 text-meta text-muted-foreground" disabled={busy} onClick={onUndo} data-testid="result-undo">
      {t("chat.preview.results.undo")}
    </Button>
  ) : null
  const errorLine = card.applyError ? applyErrorLine(card.applyError) : null
  const send = () => {
    const value = text.trim()
    if (!value) return
    onRework(value)
    setText("")
    setReworking(false)
  }
  const name = card.chatName || t("chat.preview.results.chatFallback")
  const blocked = acceptBlocked(card)

  if (compact && !expanded) {
    return (
      <>
      <div
        className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-hairline bg-background px-2 py-1.5", className)}
        data-testid="result-card"
        data-state={card.state}
        data-compact=""
      >
        <p className="min-w-0 flex-1 basis-32 truncate text-body text-foreground" title={card.summary}>
          {card.summary || t("chat.preview.results.noSummary")}
        </p>
        <span className={cn("flex-shrink-0 rounded-sm px-1.5 py-0.5 text-meta", stateTone[card.state])}>{stateWord}</span>
        {card.madeUp.length > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className={cn("flex-shrink-0 rounded-sm px-1.5 py-0.5 text-meta", card.madeUpPending > 0 ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}
            data-testid="result-madeup-chip"
          >
            {card.madeUpPending > 0 ? t("chat.preview.results.madeUpCount", { count: card.madeUpPending }) : t("chat.preview.results.madeUpAllChecked")}
          </button>
        ) : null}
        {open ? (
          <>
            <Button size="sm" className="h-6 px-2 text-meta" disabled={busy || blocked} title={blocked ? t("chat.preview.results.acceptBlocked") : undefined} onClick={onAccept} data-testid="result-accept">
              {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
              {addLabel}
            </Button>
            {autoApply ? null : (
              <Button variant="outline" size="sm" className="h-6 px-2 text-meta" disabled={busy} onClick={onReject}>
                {t("chat.preview.results.reject")}
              </Button>
            )}
          </>
        ) : null}
        {undoButton}
        <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" onClick={() => setExpanded(true)} data-testid="result-expand">
          {t("chat.preview.results.showPictures")}
        </Button>
      </div>
      <MacApplyRow chatId={card.chatId} projectId={card.projectId} className="px-2" />
      </>
    )
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-2 rounded-md border border-hairline bg-background p-3", className)} data-testid="result-card" data-state={card.state}>
      <div className="flex min-w-0 items-start gap-2">
        <p className="min-w-0 flex-1 text-body text-foreground">{card.summary || t("chat.preview.results.noSummary")}</p>
        <span className={cn("flex-shrink-0 rounded-sm px-1.5 py-0.5 text-meta", stateTone[card.state])}>{stateWord}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
        {showChat ? <span className="truncate">{name}</span> : null}
        <span>{t("chat.preview.results.changed", { files: card.files, added: card.added, removed: card.removed })}</span>
      </div>

      {card.includes?.length ? (
        <div className="truncate text-meta text-muted-foreground" title={card.includes.map((other) => other.chatName || t("chat.preview.results.chatFallback")).join("\n")} data-testid="result-includes">
          {t("chat.preview.results.includes", { count: card.includes.length })}
        </div>
      ) : null}

      <MacApplyRow chatId={card.chatId} projectId={card.projectId} />

      {errorLine ? (
        <div className={cn("text-meta", card.applyError?.code === "main-dirty" ? "text-muted-foreground" : "text-foreground")} role="alert" data-testid="result-apply-error">
          {t(errorLine.key, errorLine.params)}
          {errorLine.agentAsked ? t("chat.preview.results.applyAgentAsked") : null}
        </div>
      ) : null}

      {card.overlaps.length > 0 ? (
        <div className="text-meta text-foreground" data-testid="result-overlaps">
          {card.overlaps.map((other) => t("chat.preview.results.overlaps", { name: other.chatName || t("chat.preview.results.chatFallback") })).join(" · ")}
        </div>
      ) : null}

      <MadeUpList items={card.madeUp} busy={busy} onResolve={onResolve} />

      {card.sizes.length > 0 ? (
        <>
          <div className="flex items-center gap-1" role="group">
            {card.sizes.map((value) => (
              <Button key={value} variant="ghost" size="sm" className={cn("h-6 px-2 text-meta", size === value && "bg-accent")} aria-pressed={size === value} onClick={() => setSize(value)}>
                {value === "desktop" ? t("chat.preview.results.desktop") : t("chat.preview.results.phone")}
              </Button>
            ))}
            {card.retaking ? (
              <span className="ml-auto flex items-center gap-1 text-meta text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t("chat.preview.results.retaking")}
              </span>
            ) : null}
          </div>
          <div className={cn("flex min-w-0 gap-2", size === "phone" && "mx-auto w-full max-w-[420px]")}>
            <Picture card={card} kind="before" size={size} onScroll={syncScroll} scrollRef={beforeRef} />
            <Picture card={card} kind="after" size={size} onScroll={syncScroll} scrollRef={afterRef} />
          </div>
        </>
      ) : card.shotsFailed ? (
        <div className="text-meta text-muted-foreground">{t("chat.preview.results.noPictures")}</div>
      ) : null}

      {conflict ? (
        <div className="flex flex-wrap items-center gap-2 text-meta" role="alert">
          <span className="text-destructive">{t("chat.preview.version.conflict")}</span>
          <Button variant="outline" size="sm" className="h-6 px-2 text-meta" onClick={onAskResolve}>
            {t("chat.preview.version.askAgent")}
          </Button>
        </div>
      ) : null}

      {reworking ? (
        <div className="flex items-center gap-1">
          <input
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault()
                send()
              } else if (event.key === "Escape") setReworking(false)
            }}
            placeholder={t("chat.preview.results.reworkPlaceholder")}
            className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-body outline-none focus:border-primary"
            data-testid="result-rework-input"
          />
          <Button size="sm" className="h-7 px-2 text-meta" disabled={busy || text.trim() === ""} onClick={send}>
            {t("chat.preview.results.reworkSend")}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1">
        {open ? (
          <>
            <Button variant={autoApply ? "outline" : "default"} size="sm" className="h-7 px-3 text-meta" disabled={busy || blocked} title={blocked ? t("chat.preview.results.acceptBlocked") : undefined} onClick={onAccept} data-testid="result-accept">
              {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
              {addLabel}
            </Button>
            {autoApply ? null : (
              <Button variant="outline" size="sm" className="h-7 px-3 text-meta" disabled={busy} onClick={onReject}>
                {t("chat.preview.results.reject")}
              </Button>
            )}
            <Button variant="ghost" size="sm" className={cn("h-7 px-3 text-meta", reworking && "bg-accent")} disabled={busy} onClick={() => setReworking((on) => !on)}>
              {t("chat.preview.results.rework")}
            </Button>
          </>
        ) : null}
        {undoButton}
        {compact ? (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-meta" onClick={() => setExpanded(false)}>
            {t("chat.preview.results.hidePictures")}
          </Button>
        ) : null}
        <Button variant="link" size="sm" className="ml-auto h-7 px-1 text-meta" onClick={onOpenPassport} data-testid="result-passport-link">
          {t("chat.preview.results.passport")}
        </Button>
        <Button variant="link" size="sm" className="h-7 px-1 text-meta" onClick={onOpenChat}>
          {t("chat.preview.results.howItWas")}
        </Button>
      </div>
    </div>
  )
}
