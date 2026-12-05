import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { SettingsGroup, SettingsRow } from "./settings-layout"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select"

const DEADLINE_OPTIONS = [1, 2, 5, 10, 15, 30, 60, 120, 240]

type Routing = "main-first" | "always-owner" | "autonomous" | "inherit"

/**
 * Who is asked first when an agent of a task has a question: «Всё сам», «Простое сам» (default) or «Всегда меня»,
 * and (for the middle one) how many minutes the main agent has before the question comes to the owner anyway. `chatId` is the project's own chat (one project); without it the choice is the global one.
 */
export function QuestionRoutingSettings({ chatId }: { chatId?: string }) {
  const t = useT()
  const query = trpc.projectOrchestrator.questionRouting.useQuery(chatId ? { chatId } : undefined, { staleTime: 5_000 })
  const save = trpc.projectOrchestrator.setQuestionRouting.useMutation({
    onSuccess: () => { void query.refetch() },
    onError: () => toast.error(t("settingsAgents.questionRouting.saveFailed")),
  })
  const data = query.data
  const project = Boolean(chatId)
  const routing: Routing = project ? (data?.own?.routing ?? "inherit") : (data?.global ?? "main-first")
  const deadline: number | "inherit" = project ? (data?.own?.deadlineMinutes ?? "inherit") : (data?.globalDeadlineMinutes ?? 10)
  const disabled = query.isLoading || Boolean(query.error) || save.isPending
  const shown = typeof deadline === "number" ? deadline : data?.globalDeadlineMinutes ?? 10
  const options = DEADLINE_OPTIONS.includes(shown) ? DEADLINE_OPTIONS : [...DEADLINE_OPTIONS, shown].sort((a, b) => a - b)
  const tip = (key: "autonomousTip" | "mainFirstTip" | "alwaysOwnerTip" | "inheritTip") => t(`settingsAgents.questionRouting.${key}`)
  const routingOptions: Array<{ value: Routing; label: string; title: string; disabled: boolean }> = [
    ...(project ? [{ value: "inherit" as const, label: t("settingsAgents.questionRouting.inherit"), title: tip("inheritTip"), disabled }] : []),
    { value: "autonomous", label: t("settingsAgents.questionRouting.autonomous"), title: tip("autonomousTip"), disabled },
    { value: "main-first", label: t("settingsAgents.questionRouting.mainFirst"), title: tip("mainFirstTip"), disabled },
    { value: "always-owner", label: t("settingsAgents.questionRouting.alwaysOwner"), title: tip("alwaysOwnerTip"), disabled },
  ]
  // Only «main agent first» has a wait time: «always me» has no main agent in the chain, «all myself» never hands over.
  const effective = project && routing === "inherit" ? data?.global : routing
  const hintKey = effective === "autonomous" ? "hintAuto" : effective === "always-owner" ? "hintOwner" : "hintMain"
  const hint = t(`settingsAgents.questionRouting.${hintKey}`)
  return (
    <SettingsGroup>
      {/* One row: title left, short segmented control right (wraps under the title when narrow); one muted line for the chosen mode. */}
      <div className="settings-row flex-wrap content-start" style={{ rowGap: 4 }}>
        <span className="settings-row-label">{t("settingsAgents.questionRouting.title")}</span>
        <div className="settings-row-control max-w-full flex-wrap">
          <SegmentedControl
            size="sm"
            aria-label={t("settingsAgents.questionRouting.title")}
            value={routing}
            onChange={(value) => save.mutate({ routing: value, ...(chatId ? { chatId } : {}) })}
            options={routingOptions}
          />
        </div>
        <p className="settings-row-description m-0 basis-full" role="status">
          {project && routing === "inherit" ? t("settingsAgents.questionRouting.hintInherited", { hint }) : hint}
        </p>
      </div>
      {(effective === "main-first" || effective === undefined) && (
        <SettingsRow label={t("settingsAgents.questionRouting.deadline")} description={t("settingsAgents.questionRouting.deadlineHint")}>
          <Select
            value={String(deadline)}
            disabled={disabled}
            onValueChange={(value) => save.mutate({ deadlineMinutes: value === "inherit" ? null : Number(value), ...(chatId ? { chatId } : {}) })}
          >
            <SelectTrigger aria-label={t("settingsAgents.questionRouting.deadline")} className="w-auto px-2">
              <span className="text-meta">
                {deadline === "inherit" ? t("settingsAgents.questionRouting.inherit") : t("settingsAgents.questionRouting.minutes", { count: deadline })}
              </span>
            </SelectTrigger>
            <SelectContent>
              {project && <SelectItem value="inherit">{t("settingsAgents.questionRouting.inherit")}</SelectItem>}
              {options.map((option) => (
                <SelectItem key={option} value={String(option)}>{t("settingsAgents.questionRouting.minutes", { count: option })}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      )}
    </SettingsGroup>
  )
}
