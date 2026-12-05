"use client"

import { useState } from "react"
import { toast } from "sonner"
import { MoreHorizontal } from "../../../icons/gora"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { useT } from "../../../lib/i18n"
import { trpc, trpcClient } from "../../../lib/trpc"
import { useDeferredDelete } from "../life-actions"

/** «Quit»: habits being quit — clean days, the next milestone, «Relapse». Hidden when there are none. */
export function QuitHabits({ onChanged }: { onChanged: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const { data = [] } = trpc.habits.getBadStats.useQuery(undefined, { staleTime: 30_000 })
  const { hiddenIds, remove } = useDeferredDelete("growth-quit")
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState("")
  const refresh = () => {
    void utils.habits.getBadStats.invalidate()
    onChanged()
  }
  const relapse = trpc.habits.relapseAdd.useMutation({
    onSuccess: () => { refresh(); toast(t("goals.quit.relapseLogged")) },
    onError: (err) => toast.error(err.message || t("goals.quit.relapseFailed")),
  })
  const create = trpc.habits.create.useMutation({
    onSuccess: () => { setName(""); setAdding(false); refresh() },
    onError: (err) => toast.error(err.message || t("goals.quit.addFailed")),
  })
  const items = data.filter((h) => !hiddenIds.has(h.id))

  return (
    <section className="growth-group growth-quit" aria-label={t("goals.quit.title")}>
      {items.length ? <h2 className="growth-runhead">{t("goals.quit.title")}</h2> : null}
      {items.map((h) => (
        <div key={h.id} className="growth-quit-row">
          <span className="growth-quit-days">{h.cleanDays}</span>
          <span className="growth-quit-text">
            <span className="growth-quit-name">{h.name}</span>
            <span className="growth-quit-meta">
              {t("goals.quit.meta", { clean: t("goals.quit.cleanDays", { count: h.cleanDays }), next: t("goals.quit.nextDays", { count: h.nextMilestone }) })}
            </span>
          </span>
          <button type="button" className="growth-link growth-link--ghost" disabled={relapse.isPending} onClick={() => relapse.mutate({ habitId: h.id })}>
            {t("goals.quit.relapse")}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="growth-quit-more" aria-label={t("goals.growth.actionsFor", { name: h.name })}><MoreHorizontal /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void remove({ id: h.id, label: h.name, run: () => trpcClient.habits.delete.mutate({ id: h.id }), onDone: refresh })}>{t("common.delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ))}
      {adding ? (
        <input
          autoFocus
          className="growth-quit-input"
          placeholder={t("goals.quit.placeholder")}
          aria-label={t("goals.quit.newLabel")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (!name.trim()) setAdding(false) }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { setName(""); setAdding(false) }
            if (e.key === "Enter" && name.trim()) create.mutate({ name: name.trim(), type: "bad", frequency: "daily" })
          }}
        />
      ) : (
        <button type="button" className="growth-link growth-link--ghost" onClick={() => setAdding(true)}>{t("goals.quit.add")}</button>
      )}
    </section>
  )
}
