"use client"

import { useT } from "../../../lib/i18n"
import { TextLink, TodaySection } from "./section"
import { deadlineNote } from "./today-helpers"
import type { TodayGoal } from "./today-types"

/**
 * Every active goal as one quiet line: title, the percentage when it moved —
 * otherwise a link to add a step — and the next step beneath, all on the
 * list's one left edge (the goal's emoji stays in the data, not on the page).
 * An overdue deadline is a prompt, not an alarm.
 */
export function GoalRows({ goals, onOpenGoals }: { goals: TodayGoal[]; onOpenGoals: () => void }) {
  const t = useT()
  if (goals.length === 0) return null
  return (
    <TodaySection title={t("hub.goalRows.title", { count: goals.length })} onOpen={onOpenGoals}>
      <ul className="today-rows">
        {goals.map((goal) => {
          const pct = goal.pct != null && goal.pct > 0 ? Math.min(100, Math.round(goal.pct)) : null
          const step = goal.nextStep?.trim() || null
          const note = deadlineNote(goal.daysLeft)
          return (
            <li key={goal.id} className="today-goal">
              <div className="min-w-0">
                <div className="today-goal-title">{goal.title}</div>
                {step ? <div className="today-goal-step">{step}</div> : null}
                {note ? (
                  <div className="today-goal-note">
                    {note.overdue ? (
                      <>
                        {t("hub.goalRows.overdue")} <TextLink onClick={onOpenGoals}>{t("hub.goalRows.update")}</TextLink>
                      </>
                    ) : (
                      note.text
                    )}
                  </div>
                ) : null}
              </div>
              {pct != null ? (
                <span className="today-goal-pct">{pct}%</span>
              ) : step ? (
                <span />
              ) : (
                <TextLink className="today-link--ghost" onClick={onOpenGoals}>{t("hub.goalRows.addStep")}</TextLink>
              )}
            </li>
          )
        })}
      </ul>
    </TodaySection>
  )
}
