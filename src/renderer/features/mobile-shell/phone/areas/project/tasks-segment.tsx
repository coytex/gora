import { useMemo, useState } from "react"
import { Check, Plus } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { phoneNav, usePhoneTop } from "../../phone-nav"
import type { PhoneSegmentProps } from "../../phone-registry"
import { formatAgo, type WpChat } from "../../../../work-projects/work-projects-model"
import { useProjectScreen } from "./use-project-screen"

const DONE_SHOWN = 5

/**
 * «Задачи» (mockup 07): the project's chats as agent tasks in three groups, waiting for you, working, done. A tap opens the chat.
 */
export function TasksSegment({ projectId, chatId }: PhoneSegmentProps) {
  const t = useT()
  const screen = useProjectScreen(projectId, chatId)
  const top = usePhoneTop()
  const [allDone, setAllDone] = useState(false)
  const groups = useMemo(() => {
    const chats = (screen.wp?.chats ?? []).filter((chat) => !chat.isMain)
    const byRecent = (a: WpChat, b: WpChat) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0)
    return {
      wait: chats.filter((c) => c.state === "wait").sort(byRecent),
      work: chats.filter((c) => c.state === "work").sort(byRecent),
      idle: chats.filter((c) => c.state === "idle").sort(byRecent),
    }
  }, [screen.wp])
  const open = (chat: WpChat) => { if (top.kind === "project") phoneNav.replace({ ...top, chatId: chat.id, segment: "chat", sub: null }) }
  const meta = (chat: WpChat) => [chat.branch, formatAgo(chat.updatedAt, t)].filter(Boolean).join(" · ")
  const empty = groups.wait.length + groups.work.length + groups.idle.length === 0
  const done = allDone ? groups.idle : groups.idle.slice(0, DONE_SHOWN)

  const section = (state: "wait" | "work" | "idle", list: WpChat[], shown: WpChat[]) => list.length === 0 ? null : (
    <section key={state} aria-label={t(`phoneProject.tasks.${state}`)}>
      <h2 className="gora-pjb-group">{t(`phoneProject.tasks.${state}`)} <span>· {list.length}</span></h2>
      {shown.map((chat) => (
        <button key={chat.id} type="button" className="gora-pjb-task" data-state={state} onClick={() => open(chat)}>
          <span className="gora-pjb-task-mark" data-state={state} aria-hidden="true">{state === "idle" ? <Check size={18} /> : <i />}</span>
          <span className="gora-pjb-task-text">
            <span className="gora-pjb-task-name">{chat.name || t("macDock.chatRow.newChat")}</span>
            {meta(chat) && <span className="gora-pjb-task-meta">{meta(chat)}</span>}
          </span>
          {state === "wait" && <span className="gora-pjb-task-pill">{t("phoneProject.tasks.answer")}</span>}
        </button>
      ))}
      {state === "idle" && !allDone && list.length > DONE_SHOWN && <button type="button" className="gora-pjb-more" onClick={() => setAllDone(true)}>{t("phoneProject.tasks.more", { n: list.length - DONE_SHOWN })}</button>}
    </section>
  )

  return (
    <div className="gora-pjb">
      <div className="gora-pjb-scroll">
        {empty ? <p className="gora-pjb-empty" role="status">{t("phoneProject.tasks.empty")}</p> : (
          <>
            {section("wait", groups.wait, groups.wait)}
            {section("work", groups.work, groups.work)}
            {section("idle", groups.idle, done)}
          </>
        )}
      </div>
      <button type="button" className="gora-pjb-newtask" onClick={() => { if (top.kind === "project") phoneNav.replace({ ...top, chatId: null, segment: "chat", sub: null }) }}>
        <Plus size={20} aria-hidden="true" /><span>{t("phoneProject.tasks.new")}</span>
      </button>
    </div>
  )
}
