"use client"

import { memo, useCallback, useMemo, useState } from "react"
import { modelVariantLabel } from "../../../../shared/model-config"
import { Rocket } from "../../../icons/gora"
import { translate, useT } from "../../../lib/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { useSetAtom } from "jotai"
import {
  agentsSettingsDialogActiveTabAtom,
  agentsSettingsDialogOpenAtom,
} from "@/lib/atoms"
import { getProfileKey, isProfileFenced, useRuntimeTarget } from "@/lib/runtime-target"
import { trpc } from "@/lib/trpc"
import { captureLegacySubagentSelection, serializeLegacySubagentSelection } from "@/features/agents/lib/legacy-subagent-selection"
import { planSubagentSelection, validateSubagentModelId } from "@/features/settings/subagent-defaults-state"
import type { ManagedSubagentProviderId, SubagentSelection } from "../../../../shared/subagent-selection"

export type PlanProvider = ManagedSubagentProviderId

export interface PlanTaskInput {
  id: string
  title: string
  prompt: string
  files?: string[]
}

export interface PlanComposerResult {
  planId: string
  branch: string
  base?: string
  provider: PlanProvider
  model?: string
  mode: "plan" | "agent"
  prep?: { prompt: string }
  tasks: PlanTaskInput[]
  integration?: { prompt: string; buildCommand?: string }
}

interface PlanComposerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onLaunch: (plan: PlanComposerResult) => void
}

/**
 * Parse the tasks textarea. Supports two formats:
 *  - JSON array of { title, prompt, files? }
 *  - One task per line: "Title | prompt"  (files optional as third pipe field, comma-separated)
 */
function parseTasks(raw: string): PlanTaskInput[] {
  const trimmed = raw.trim()
  if (!trimmed) return []

  // JSON array branch
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      const arr = Array.isArray(parsed) ? parsed : [parsed]
      return arr
        .map((entry: any, i: number): PlanTaskInput | null => {
          if (!entry || typeof entry !== "object") return null
          const title = String(entry.title ?? "").trim()
          const prompt = String(entry.prompt ?? "").trim()
          if (!title || !prompt) return null
          const filesRaw = entry.files
          const files = Array.isArray(filesRaw)
            ? filesRaw.map((f: unknown) => String(f)).filter(Boolean)
            : typeof filesRaw === "string" && filesRaw.trim()
              ? filesRaw.split(",").map((f) => f.trim()).filter(Boolean)
              : undefined
          return { id: String(entry.id ?? `task-${i}`), title, prompt, files }
        })
        .filter((t): t is PlanTaskInput => t !== null)
    } catch {
      // fall through to line parsing
    }
  }

  // Line-based "Title | prompt [| files]"
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.map((line, i) => {
    const parts = line.split("|")
    const title = (parts[0] ?? "").trim()
    const prompt = (parts[1] ?? "").trim()
    const filesRaw = (parts[2] ?? "").trim()
    const files = filesRaw
      ? filesRaw.split(",").map((f) => f.trim()).filter(Boolean)
      : undefined
    return { id: `task-${i}`, title: title || translate("shell.planComposer.taskN", { n: i + 1 }), prompt, files }
  }).filter((t) => t.prompt)
}

export const PlanComposer = memo(function PlanComposer({
  open,
  onOpenChange,
  onLaunch,
}: PlanComposerProps) {
  const t = useT()
  const { target } = useRuntimeTarget()
  const profileKey = getProfileKey()
  const ready = Boolean(target) && !isProfileFenced(target) && (target?.kind !== "server" || target.status === "connected")
  const defaults = trpc.subagents.defaults.useQuery(undefined, { enabled: open && ready, retry: false })
  const catalog = trpc.subagents.catalog.useQuery(undefined, { enabled: open && ready, retry: false, staleTime: 30_000 })
  const availableProviders = useMemo(() => (catalog.data?.providers ?? [])
    .filter(item => item.codingSubagentSupported && item.available && !item.stale)
    .map(item => ({ value: item.id as PlanProvider, label: item.label })), [catalog.data?.providers])
  const legacyPreferences = captureLegacySubagentSelection()
  const legacyEntry = catalog.data?.providers.find(item => item.id === legacyPreferences.provider)
  const legacy = serializeLegacySubagentSelection(legacyPreferences, { customModel: legacyEntry?.defaultModelId, codexModels: legacyEntry?.models })
  const [override, setOverride] = useState<SubagentSelection | null>(null)
  const effective = defaults.isSuccess ? planSubagentSelection(defaults.data ?? null, legacy, override) : override
  const provider = effective?.provider ?? ""
  const model = effective?.model ?? ""
  const canLaunch = ready && defaults.isSuccess && catalog.isSuccess
  const setSettingsOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setSettingsTab = useSetAtom(agentsSettingsDialogActiveTabAtom)

  const [branch, setBranch] = useState("")
  const [base, setBase] = useState("")
  const [mode, setMode] = useState<"plan" | "agent">("agent")
  const [prepPrompt, setPrepPrompt] = useState("")
  const [tasksText, setTasksText] = useState("")
  const [integrationPrompt, setIntegrationPrompt] = useState("")
  const [buildCommand, setBuildCommand] = useState("")
  const [error, setError] = useState<string | null>(null)

  const parsedTasks = useMemo(() => parseTasks(tasksText), [tasksText])

  const handleSubmit = useCallback(() => {
    setError(null)
    if (!canLaunch || profileKey !== getProfileKey()) {
      setError(t("shell.planComposer.errors.profileUnavailable"))
      return
    }
    if (!availableProviders.some((option) => option.value === provider)) {
      setError(t("shell.planComposer.errors.connectProvider"))
      return
    }
    if (!branch.trim()) {
      setError(t("shell.planComposer.errors.branch"))
      return
    }
    if (parsedTasks.length === 0) {
      setError(t("shell.planComposer.errors.noTasks"))
      return
    }
    let selectedModel: string | null
    try { selectedModel = validateSubagentModelId(model === "" ? null : model) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return }

    const plan: PlanComposerResult = {
      planId: crypto.randomUUID(),
      branch: branch.trim(),
      base: base.trim() || undefined,
      provider: provider as PlanProvider,
      model: selectedModel ?? undefined,
      mode,
      prep: prepPrompt.trim() ? { prompt: prepPrompt.trim() } : undefined,
      tasks: parsedTasks,
      integration: integrationPrompt.trim()
        ? {
            prompt: integrationPrompt.trim(),
            buildCommand: buildCommand.trim() || undefined,
          }
        : undefined,
    }

    onLaunch(plan)
    onOpenChange(false)
    // Reset task text but keep provider/branch context for next time
    setTasksText("")
    setPrepPrompt("")
    setIntegrationPrompt("")
    setBuildCommand("")
  }, [
    branch,
    base,
    canLaunch,
    profileKey,
    provider,
    model,
    mode,
    prepPrompt,
    parsedTasks,
    integrationPrompt,
    buildCommand,
    availableProviders,
    onLaunch,
    onOpenChange,
    t,
  ])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("shell.planComposer.title")}</DialogTitle>
          <DialogDescription>
            {t("shell.planComposer.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 max-h-[60vh] overflow-y-auto pr-1">
          {!canLaunch && <p role="status" className="text-meta text-muted-foreground">{!ready ? t("shell.planComposer.status.connect") : defaults.error || catalog.error ? t("shell.planComposer.status.unsupported") : t("shell.planComposer.status.loading")}</p>}
          {!override && effective && <p className="text-meta text-muted-foreground">{t(defaults.data ? "shell.planComposer.selection.profile" : "shell.planComposer.selection.mac", { provider: effective.provider, model: effective.model ? modelVariantLabel(effective.model, undefined, t) : t("shell.planComposer.selection.currentModel") })}</p>}

          <div className="flex flex-col gap-2">
            <Label htmlFor="plan-branch" className="text-meta">
              {t("shell.planComposer.branch")} <span className="text-red-500">*</span>
            </Label>
            <Input
              id="plan-branch"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="feature/parity-p1-p2"
              className="text-meta"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-base" className="text-meta">
                {t("shell.planComposer.baseBranch")}
              </Label>
              <Input
                id="plan-base"
                value={base}
                onChange={(e) => setBase(e.target.value)}
                placeholder="origin/main"
                className="text-meta"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-model" className="text-meta">
                {t("shell.planComposer.model")}
              </Label>
              <Input
                id="plan-model"
                value={model}
                onChange={(e) => { if (provider) setOverride({ provider, model: e.target.value || null }) }}
                placeholder={t("shell.planComposer.modelPlaceholder")}
                className="text-meta"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-provider" className="text-meta">
                {t("shell.planComposer.provider")}
              </Label>
              {availableProviders.length > 0 ? (
                <Select
                  value={provider || undefined}
                  onValueChange={(value) => setOverride({ provider: value, model: null })}
                >
                  <SelectTrigger id="plan-provider" className="text-meta">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {provider && !availableProviders.some(item => item.value === provider) && <SelectItem value={provider} disabled>{t("shell.planComposer.providerUnavailable", { provider })}</SelectItem>}
                    {availableProviders.map((p) => (
                      <SelectItem
                        key={p.value}
                        value={p.value}
                        className="text-meta"
                      >
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSettingsTab("models")
                    setSettingsOpen(true)
                  }}
                >
                  {t("shell.planComposer.connectProvider")}
                </Button>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-mode" className="text-meta">
                {t("shell.planComposer.mode")}
              </Label>
              <Select value={mode} onValueChange={(v) => setMode(v as "plan" | "agent")}>
                <SelectTrigger id="plan-mode" className="text-meta">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="agent" className="text-meta">{t("shell.planComposer.modeAgent")}</SelectItem>
                  <SelectItem value="plan" className="text-meta">{t("shell.planComposer.modePlan")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="plan-prep" className="text-meta">
              {t("shell.planComposer.prepPrompt")}
            </Label>
            <Textarea
              id="plan-prep"
              value={prepPrompt}
              onChange={(e) => setPrepPrompt(e.target.value)}
              placeholder={t("shell.planComposer.prepPlaceholder")}
              className="text-meta min-h-[60px] resize-y"
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="plan-tasks" className="text-meta">
              {t("shell.planComposer.tasks")} <span className="text-red-500">*</span>
            </Label>
            <Textarea
              id="plan-tasks"
              value={tasksText}
              onChange={(e) => setTasksText(e.target.value)}
              placeholder={t("shell.planComposer.tasksPlaceholder")}
              className="text-meta min-h-[100px] resize-y font-mono"
            />
            <span className="text-meta text-muted-foreground">
              {t("shell.planComposer.parsed", { count: parsedTasks.length })}
            </span>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="plan-integration" className="text-meta">
              {t("shell.planComposer.integrationPrompt")}
            </Label>
            <Textarea
              id="plan-integration"
              value={integrationPrompt}
              onChange={(e) => setIntegrationPrompt(e.target.value)}
              placeholder={t("shell.planComposer.integrationPlaceholder")}
              className="text-meta min-h-[60px] resize-y"
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="plan-build" className="text-meta">
              {t("shell.planComposer.buildCommand")}
            </Label>
            <Input
              id="plan-build"
              value={buildCommand}
              onChange={(e) => setBuildCommand(e.target.value)}
              placeholder="bun run build"
              className="text-meta font-mono"
            />
          </div>

          {error && (
            <div className="text-meta text-red-500">{error}</div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={handleSubmit}
            className="gap-2"
            disabled={!canLaunch || !availableProviders.some(item => item.value === provider)}
          >
            <Rocket className="h-4 w-4" />
            {t("shell.planComposer.title")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})
