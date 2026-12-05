"use client"

import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { atom, useAtom } from "jotai"
import { Eye, EyeOff, RefreshCw } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { TextLink, TodaySection } from "./section"
import {
  agentStatusLabel,
  clampQuote,
  diaryWhen,
  formatElapsed,
  formatTime,
  isDateLikeTitle,
  moneyLine,
  providerLabel,
} from "./today-helpers"
import type { TodayAgent, TodayAgentDone, TodayMoney, TodayOverview, TodayTip, TodayTipAction } from "./today-types"

const REVEAL_KEY = "today:diary-revealed"

function readRevealed(): boolean {
  try {
    return sessionStorage.getItem(REVEAL_KEY) === "1"
  } catch {
    return false
  }
}

/** One switch for every blurred diary-derived text on the page («Дневник», «Вчера»); it lasts the session. */
const revealedAtom = atom(readRevealed())

export function useDiaryPrivacy() {
  const [revealed, setRevealed] = useAtom(revealedAtom)
  const toggleReveal = useCallback(() => {
    setRevealed((v) => {
      const next = !v
      try {
        sessionStorage.setItem(REVEAL_KEY, next ? "1" : "0")
      } catch {
        // storage unavailable — the choice lasts for this mount
      }
      return next
    })
  }, [setRevealed])
  return { revealed, toggleReveal }
}

/** The eye in a block's header: the one way to show or blur what is drawn from the diary. */
export function RevealToggle({ revealed, onToggle }: { revealed: boolean; onToggle: () => void }) {
  const t = useT()
  const label = revealed ? t("hub.diary.blur") : t("hub.diary.showLast")
  return (
    <button type="button" aria-pressed={revealed} aria-label={label} title={label} onClick={onToggle}>
      {revealed ? <EyeOff /> : <Eye />}
    </button>
  )
}

/**
 * The diary note: the last line as a quotation (blurred until the eye in the
 * header is pressed), then a quick entry — a bare
 * textarea that grows, ⌘↩ to save.
 */
export function DiaryNote({
  lastDiary,
  now,
  saving,
  onSave,
  onOpenEntry,
  onOpenDiary,
}: {
  lastDiary: TodayOverview["lastDiary"]
  now: Date
  saving: boolean
  onSave: (text: string) => Promise<void> | void
  onOpenEntry: (entryId: string) => void
  onOpenDiary: () => void
}) {
  const t = useT()
  const { revealed, toggleReveal } = useDiaryPrivacy()
  const [text, setText] = useState("")
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Grow with the text; never a scrollbar inside the page.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "0px"
    el.style.height = `${Math.max(28, el.scrollHeight)}px`
  }, [text])

  const submit = useCallback(async () => {
    const body = text.trim()
    if (!body || saving) return
    await onSave(body)
    setText("")
  }, [text, saving, onSave])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void submit()
    }
  }

  const when = lastDiary ? diaryWhen(lastDiary.at, now) : ""
  const quote = lastDiary ? (
    <blockquote className="today-quote">
      {t("hub.diary.quote", { text: clampQuote(lastDiary.line) })}
      <cite className="today-cite">
        <TextLink onClick={() => onOpenEntry(lastDiary.entryId)}>
          {isDateLikeTitle(lastDiary.title) ? when : lastDiary.title.trim()}
        </TextLink>
        {isDateLikeTitle(lastDiary.title) ? null : <>{" · "}{when}</>}
      </cite>
    </blockquote>
  ) : null

  return (
    <TodaySection
      title={t("hub.diary.title")}
      onOpen={onOpenDiary}
      meta={quote ? <RevealToggle revealed={revealed} onToggle={toggleReveal} /> : undefined}
    >
      {quote ? <div className={revealed ? undefined : "today-veil"}>{quote}</div> : null}

      <div className="today-entry">
        <textarea
          ref={textareaRef}
          className="today-entry-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("hub.diary.placeholder")}
          aria-label={t("hub.diary.quickEntry")}
          rows={1}
          disabled={saving}
        />
        {text.trim() ? (
          <div className="today-entry-foot">
            <span>{t("hub.diary.saveHint")}</span>
            <TextLink onClick={() => void submit()} disabled={saving}>
              {saving ? t("hub.diary.saving") : t("hub.diary.save")}
            </TextLink>
          </div>
        ) : null}
      </div>
    </TodaySection>
  )
}

/** One line about this month's money. Hidden without finance data. */
export function MoneyNote({ money, now, onOpenFinance }: { money: TodayMoney | null | undefined; now: Date; onOpenFinance: () => void }) {
  const t = useT()
  const line = moneyLine(money, now)
  if (!line) return null
  return (
    <TodaySection title={t("hub.money.title")} onOpen={onOpenFinance}>
      <p className="today-line">{line}</p>
    </TodaySection>
  )
}

/** Agents in flight and the ones that finished today — one line each, opening the chat. */
export function AgentsNote({
  agents,
  done,
  now,
  onOpen,
}: {
  agents: TodayAgent[]
  done: TodayAgentDone[]
  now: Date
  onOpen: (chatId: string) => void
}) {
  const t = useT()
  if (agents.length === 0 && done.length === 0) return null
  return (
    <TodaySection title={t("hub.agents.title")}>
      {agents.map((agent) => (
        <button key={agent.runId} type="button" className="today-agent" onClick={() => onOpen(agent.chatId)}>
          <span className="today-pulse" aria-hidden="true" />
          <span className="today-agent-title">
            {agent.title}
            <span className="today-agent-project"> · {agent.agent?.name ?? providerLabel(agent.provider)}</span>
          </span>
          <span className="today-agent-state today-agent-state--running">{t("hub.agents.running", { elapsed: formatElapsed(now.getTime() - agent.startedAt) })}</span>
        </button>
      ))}
      {done.map((agent) => {
        const state = agentStatusLabel(agent.status)
        return (
          <button key={agent.runId} type="button" className="today-agent" onClick={() => onOpen(agent.chatId)}>
            <span className="today-pulse today-pulse--still" aria-hidden="true" />
            <span className="today-agent-title">
              {agent.title}
              <span className="today-agent-project"> · {agent.agent?.name ?? agent.project ?? providerLabel(agent.provider)}</span>
            </span>
            <span className={cn("today-agent-state", (agent.status === "failed" || agent.status === "crashed") && "today-agent-state--failed")}>
              {state} · {formatTime(new Date(agent.finishedAt))}
            </span>
          </button>
        )
      })}
    </TodaySection>
  )
}

/** The one advice the page shows: today's AI tip, else yesterday's recommendation (which has no actions). */
export function pickAdvice(tips: TodayTip[], yesterdayAdvice?: string | null): { body: string; actions: TodayTipAction[]; tip: TodayTip | null } | null {
  const tip = tips.find((x) => x.kind === "ai")
  if (tip) return { body: tip.body, actions: tip.actions, tip }
  return yesterdayAdvice ? { body: yesterdayAdvice, actions: [], tip: null } : null
}

/**
 * One piece of advice: today's AI tip, or — until there is one — what yesterday's
 * analysis recommended. Rule tips repeat the page and are not shown.
 */
export function TipNote({
  tips,
  yesterdayAdvice,
  refreshing,
  onRefresh,
  onAction,
}: {
  tips: TodayTip[]
  yesterdayAdvice?: string | null
  refreshing: boolean
  onRefresh: () => void
  onAction: (tip: TodayTip, action: TodayTipAction) => void
}) {
  const t = useT()
  const advice = pickAdvice(tips, yesterdayAdvice)
  if (!advice) return null
  return (
    <TodaySection
      title={t("hub.tip.title")}
      meta={
        <button type="button" disabled={refreshing} onClick={onRefresh} aria-label={t("hub.tip.refresh")} title={t("hub.tip.refresh")}>
          <RefreshCw className={cn(refreshing && "animate-spin")} />
        </button>
      }
    >
      <p className="today-tip">{advice.body}</p>
      {advice.actions.length ? (
        <div className="today-tip-actions">
          {advice.actions.map((action, j) => (
            <TextLink key={`${action.type}:${j}`} onClick={() => advice.tip && onAction(advice.tip, action)}>
              {action.label}
            </TextLink>
          ))}
        </div>
      ) : null}
    </TodaySection>
  )
}
