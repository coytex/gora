import { useState, type FormEvent } from "react"
import { ArrowUp, Check, Flame, Microphone, Plus, Search } from "../../../../../icons/gora"
import { currentIntlLocale, useT } from "../../../../../lib/i18n"
import { cn } from "../../../../../lib/utils"
import { phoneNav } from "../../phone-nav"
import { openPhoneSheet } from "../../phone-sheet-host"
import { usePhoneAgents } from "../../use-phone-agents"
import { dayTitle, type DayItem } from "./format"
import { setPhoneHubPrompt } from "./hub-handoff"
import { usePhoneToday } from "./use-today"
import { useVoiceDictation } from "./use-voice-dictation"
import "./home-chats.css"

/** Главная: the day in a sentence, one line to ask Gora, and «На сегодня» (replaces the Today page on the phone). */
export function HomeScreen() {
  const t = useT()
  const today = usePhoneToday()
  const { waiting } = usePhoneAgents()
  return (
    <div className="gora-phone-tab" data-screen="home">
      <header className="ghc-head">
        <h1>{dayTitle(today.now, currentIntlLocale())}</h1>
        <button type="button" className="ghc-icon" aria-label={t("phoneHome.searchLabel")} onClick={() => phoneNav.openScreen("search")}><Search size={24} /></button>
        <button type="button" className="ghc-icon ghc-avatar" aria-label={t("phoneHome.profile")} onClick={() => phoneNav.openView("settings")}>{t("phoneHome.avatar")}</button>
      </header>
      <Summary fact={today.fact} loading={today.loading} waiting={waiting} />
      <AskGora />
      <section aria-labelledby="ghc-today">
        <div className="ghc-label">
          <h2 id="ghc-today">{t("phoneHome.home.today")}{today.items.length > 0 && <small>· {today.items.length}</small>}</h2>
          <button type="button" className="ghc-icon" aria-label={t("phoneHome.home.add")} onClick={() => phoneNav.openSection("calendar")}><Plus size={22} /></button>
        </div>
        {today.items.length === 0
          ? (today.loading ? null : <p className="ghc-empty">{t("phoneHome.home.empty")}</p>)
          : <ul className="ghc-rows">{today.items.map((item) => <DayRow key={item.key} item={item} busy={today.busy} onToggle={today.toggle} />)}</ul>}
      </section>
    </div>
  )
}

function Summary({ fact, loading, waiting }: { fact: string | null; loading: boolean; waiting: number }) {
  const t = useT()
  if (!fact && waiting === 0) return loading ? <div className="ghc-skeleton" aria-hidden="true" /> : null
  return (
    <p className="ghc-summary">
      {fact}
      {waiting > 0 && (
        <>
          {fact ? " " : null}
          <button type="button" className="ghc-summary-link" onClick={() => openPhoneSheet("agents")}>{t("phoneHome.home.waitsLink", { count: waiting })}</button>
        </>
      )}
    </p>
  )
}

/** One line: the message goes to the Gora chat, which opens on top. */
export function AskGora() {
  const t = useT()
  const [text, setText] = useState("")
  const voice = useVoiceDictation((spoken) => setText((current) => (current && !/\s$/.test(current) ? `${current} ` : current) + spoken))
  const ready = text.trim().length > 0
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    setPhoneHubPrompt(text.trim())
    setText("")
    phoneNav.openHubChat()
  }
  return (
    <form className="ghc-composer" onSubmit={submit}>
      <input
        type="text"
        enterKeyHint="send"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t("phoneHome.home.askPlaceholder")}
        aria-label={t("phoneHome.home.askPlaceholder")}
        autoComplete="off"
      />
      {voice.available && (
        <button type="button" className="ghc-icon ghc-mic" data-recording={voice.recording || undefined} disabled={voice.busy} aria-pressed={voice.recording} aria-label={t(voice.recording ? "phoneHome.home.micStop" : "phoneHome.home.mic")} onClick={voice.toggle}>
          <Microphone size={22} />
        </button>
      )}
      <button type="submit" className="ghc-icon ghc-send" data-ready={ready || undefined} disabled={!ready} aria-label={t("phoneHome.home.send")}><ArrowUp size={22} /></button>
    </form>
  )
}

function DayRow({ item, busy, onToggle }: { item: DayItem; busy: boolean; onToggle: (item: DayItem) => void }) {
  const t = useT()
  const tickable = item.sourceId !== null
  const label = item.kind === "habit" ? t("phoneHome.home.habitDone") : item.kind === "reminder" ? t("phoneHome.home.reminderDone") : t(item.done ? "phoneHome.home.reopenTask" : "phoneHome.home.doneTask")
  return (
    <li className="ghc-row" data-kind={item.kind} data-done={item.done && item.kind !== "event" ? "" : undefined} data-past={item.kind === "event" && item.done ? "" : undefined}>
      {item.kind === "event"
        ? <span className="ghc-time">{item.time}</span>
        : tickable && <button type="button" className="ghc-tick" aria-pressed={item.done} aria-label={label} disabled={busy} onClick={() => onToggle(item)}><i>{item.done && <Check size={14} strokeWidth={3} />}</i></button>}
      <span className="ghc-body">
        <span className="ghc-title">{item.title}</span>
        {item.sub && <span className="ghc-sub" data-urgent={item.urgent || undefined}><span>{item.sub}</span></span>}
      </span>
      {item.streak !== null && <span className={cn("ghc-streak")}><Flame size={16} />{item.streak}</span>}
    </li>
  )
}
