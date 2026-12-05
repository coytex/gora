import { Loader2, Pencil, Plus, Trash2 } from "../../../icons/gora"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { Button } from "../../ui/button"
import { IconAction } from "../../ui/icon-action"
import { Input } from "../../ui/input"
import { Switch } from "../../ui/switch"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { useSettingsFormDirty } from "../../../features/settings/settings-editing"
import { confirmDialog } from "../../ui/confirm-dialog"
import { useT, translate } from "../../../lib/i18n"
import { customAcpTemplates } from "../../../../shared/custom-acp"

type Draft = {
  id: string | null
  label: string
  command: string
  args: string
  model: string
  template: string | null
  enabled: boolean
  env: Array<{ key: string; value: string; stored: boolean }>
}

const EMPTY_DRAFT: Draft = {
  id: null,
  label: "",
  command: "",
  args: "",
  model: "",
  template: null,
  enabled: true,
  env: [],
}

/** A JSON array is reversible for empty strings, quotes, slashes and whitespace. */
export function parseAcpArgs(text: string): string[] {
  let parsed: unknown
  try { parsed = JSON.parse(text.trim() || "[]") }
  catch { throw new Error(translate("settingsAgents.acp.argsInvalidJson")) }
  if (!Array.isArray(parsed) || parsed.some(value => typeof value !== "string")) {
    throw new Error(translate("settingsAgents.acp.argsNotArray"))
  }
  return parsed
}

export function formatAcpArgs(args: string[]): string {
  return JSON.stringify(args)
}

/** Empty stored values keep secrets; omitting a row explicitly removes it. */
export function buildAcpEnvironment(rows: Draft["env"], editing: boolean): Record<string, string> {
  const env: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (key && (editing || row.value)) env[key] = row.value
  }
  return env
}

/**
 * Settings → ACP Agents: add any Agent Client Protocol agent (Gemini CLI,
 * Goose, …) so the project orchestrator and subagents can use it.
 */
export function AgentsAcpAgentsTab({ embedded = false }: { embedded?: boolean } = {}) {
  const t = useT()
  const agents = trpc.acpAgents.list.useQuery()
  // Asked of each agent's endpoint (slow: a tiny completion), so it never holds the list back.
  const capabilities = trpc.acpAgents.capabilities.useQuery(undefined, { staleTime: 10 * 60_000, retry: false })
  const chatOnly = new Set((capabilities.data ?? []).filter((item) => item.toolCalling === "chat-only").map((item) => item.id))
  const templates = useMemo(() => customAcpTemplates(t), [t])
  const utils = trpc.useUtils()
  const create = trpc.acpAgents.create.useMutation()
  const update = trpc.acpAgents.update.useMutation()
  const remove = trpc.acpAgents.delete.useMutation()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [baseline, setBaseline] = useState<string | null>(null)
  const dirty = draft !== null && JSON.stringify(draft) !== baseline
  useSettingsFormDirty("ai-acp-agent", dirty)
  const openDraft = (next: Draft) => { setDraft(next); setBaseline(JSON.stringify(next)) }

  const saving = create.isPending || update.isPending
  const refresh = () => void utils.acpAgents.list.invalidate()

  const startFromTemplate = (templateId: string) => {
    const tpl = templates.find((x) => x.id === templateId)
    if (!tpl) return
    openDraft({
      ...EMPTY_DRAFT,
      label: tpl.id === "custom" ? "" : tpl.label,
      command: tpl.command,
      args: formatAcpArgs(tpl.args),
      template: tpl.id,
      env: tpl.envKeys.map((key) => ({ key, value: "", stored: false })),
    })
  }

  const editAgent = async (id: string) => {
    if (dirty && !(await confirmDialog({ title: t("settingsAgents.acp.discard.title"), description: t("settingsAgents.acp.discard.description"), confirmText: t("settingsAgents.acp.discard.confirm"), destructive: true }))) return
    const a = agents.data?.find((x) => x.id === id)
    if (!a) return
    openDraft({
      id: a.id,
      label: a.label,
      command: a.command,
      args: formatAcpArgs(a.args),
      model: a.model ?? "",
      template: a.template,
      enabled: a.enabled,
      env: a.envKeys.map((key) => ({ key, value: "", stored: true })),
    })
  }

  const save = async () => {
    if (!draft) return
    try {
      const env = buildAcpEnvironment(draft.env, Boolean(draft.id))
      const payload = {
        label: draft.label,
        command: draft.command,
        args: parseAcpArgs(draft.args),
        env,
        model: draft.model || null,
        template: draft.template,
        enabled: draft.enabled,
      }
      if (draft.id) await update.mutateAsync({ id: draft.id, agent: payload })
      else await create.mutateAsync(payload)
      toast.success(draft.id ? t("settingsAgents.acp.toast.updated") : t("settingsAgents.acp.toast.added"))
      setDraft(null)
      refresh()
    } catch (error) {
      toast.error(t("settingsAgents.acp.toast.saveFailed"), {
        description: draft.env.reduce((message, row) => row.value ? message.split(row.value).join(t("settingsAgents.acp.masked")) : message, error instanceof Error ? error.message : String(error)),
      })
    }
  }

  const argsHint = t("settingsAgents.acp.editor.argsHint", { example: "\u0000" }).split("\u0000")
  const argsExample = '["", "--label=a b"]'
  const templateNote = useMemo(
    () => templates.find((x) => x.id === draft?.template),
    [templates, draft?.template],
  )

  return (
    <div className={embedded ? "settings-acp-agents space-y-6 min-w-0" : "settings-acp-agents space-y-6 min-w-0 p-6"}>
      {!embedded && <div className="settings-form-intro space-y-2">
        <h3 className="text-caption font-semibold text-foreground">{t("settingsAgents.acp.title")}</h3>
        <p className="text-meta text-muted-foreground">
          {t("settingsAgents.acp.intro")}
        </p>
      </div>}

      {agents.error && <p role="alert" className="break-words text-meta text-negative">{t("settingsAgents.acp.loadAgentsFailed")} {agents.error.message}</p>}
      <section className="settings-acp-list overflow-hidden rounded-lg border border-border bg-background">
        {agents.isLoading ? (
          <div className="flex items-center justify-center p-6">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : (agents.data ?? []).length === 0 ? (
          <div className="p-4 text-caption text-muted-foreground">{t("settingsAgents.acp.empty")}</div>
        ) : (
          (agents.data ?? []).map((agent) => (
            <div
              key={agent.id}
              className="settings-acp-row flex flex-wrap items-center gap-3 border-b border-border p-3 last:border-b-0"
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full shrink-0",
                  agent.available ? "bg-positive" : "bg-muted-foreground",
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="text-caption font-medium truncate">
                  {agent.label} <span className="text-meta text-muted-foreground">{agent.providerId}</span>
                  {chatOnly.has(agent.id) ? (
                    <span className="ml-2 rounded border border-border px-1.5 py-0.5 text-meta font-normal text-muted-foreground">
                      {t("settingsAgents.acp.chatOnly")}
                    </span>
                  ) : null}
                </div>
                {chatOnly.has(agent.id) ? (
                  <div className="text-meta text-warning">{t("settingsAgents.acp.chatOnlyWarning")}</div>
                ) : null}
                <div className="text-meta text-muted-foreground truncate">
                  {agent.command} {formatAcpArgs(agent.args)}
                  {agent.detail ? ` — ${agent.detail}` : ""}
                </div>
              </div>
              <IconAction label={t("settingsAgents.acp.editAgent")} onClick={() => editAgent(agent.id)}>
                <Pencil className="size-4" />
              </IconAction>
              <IconAction
                label={t("settingsAgents.acp.deleteAgent")}
                danger
                disabled={remove.isPending}
                onClick={async () => {
                  if (!(await confirmDialog({ title: t("settingsAgents.acp.delete.title", { label: agent.label }), description: t("settingsAgents.acp.delete.description"), confirmText: t("common.delete"), destructive: true }))) return
                  try { await remove.mutateAsync({ id: agent.id }); refresh() }
                  catch { toast.error(t("settingsAgents.acp.delete.failed")) }
                }}
              >
                <Trash2 className="size-4" />
              </IconAction>
            </div>
          ))
        )}
      </section>

      {!draft ? (
        <div className="settings-acp-templates flex flex-wrap gap-2">
          {templates.map((tpl) => (
            <Button key={tpl.id} variant="outline" size="sm" onClick={() => startFromTemplate(tpl.id)}>
              <Plus className="size-4 mr-1" />
              {tpl.label}
            </Button>
          ))}
        </div>
      ) : (
        <fieldset disabled={saving} className="settings-acp-editor space-y-3 min-w-0 rounded-lg border border-border bg-background p-4">
          <h4 className="text-caption font-medium">{draft.id ? t("settingsAgents.acp.editor.edit") : t("settingsAgents.acp.editor.new")}</h4>
          {templateNote && (templateNote.install || templateNote.note) && (
            <p className="text-meta text-muted-foreground">
              {templateNote.install ? t("settingsAgents.acp.editor.install", { install: templateNote.install }) : ""}
              {templateNote.note}
            </p>
          )}
          <Field label={t("settingsAgents.acp.editor.name")}>
            <Input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
          </Field>
          <Field label={t("settingsAgents.acp.editor.command")}>
            <Input
              value={draft.command}
              placeholder="gemini"
              onChange={(e) => setDraft({ ...draft, command: e.target.value })}
            />
          </Field>
          <Field label={t("settingsAgents.acp.editor.args")}>
            <Input
              value={draft.args}
              placeholder='["--experimental-acp"]'
              onChange={(e) => setDraft({ ...draft, args: e.target.value })}
            />
          </Field>
          <p className="text-meta text-muted-foreground">{argsHint[0]}<code>{argsExample}</code>{argsHint[1]}</p>
          <Field label={t("settingsAgents.acp.editor.model")}>
            <Input
              value={draft.model}
              placeholder={t("settingsAgents.acp.editor.modelPlaceholder")}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
            />
          </Field>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-meta font-medium text-muted-foreground">{t("settingsAgents.acp.editor.env")}</span>
              <IconAction
                label={t("settingsAgents.acp.editor.addVar")}
                onClick={() => setDraft({ ...draft, env: [...draft.env, { key: "", value: "", stored: false }] })}
              >
                <Plus className="size-4" />
              </IconAction>
            </div>
            <p className="text-meta text-muted-foreground">{t("settingsAgents.acp.editor.envHint")}</p>
            {draft.env.map((row, index) => (
              <div key={index} className="flex flex-wrap sm:flex-nowrap gap-2">
                <Input
                  className="w-full sm:w-2/5"
                  aria-label={t("settingsAgents.acp.editor.varName")}
                  value={row.key}
                  placeholder="NAME"
                  onChange={(e) => {
                    const env = [...draft.env]
                    env[index] = { ...row, key: e.target.value }
                    setDraft({ ...draft, env })
                  }}
                />
                <Input
                  className="min-w-0 flex-1"
                  aria-label={row.key ? t("settingsAgents.acp.editor.valueOf", { name: row.key }) : t("settingsAgents.acp.editor.valueOfVar")}
                  autoComplete="new-password"
                  type="password"
                  value={row.value}
                  placeholder={row.stored ? t("settingsAgents.acp.editor.stored") : t("settingsAgents.acp.editor.value")}
                  onChange={(e) => {
                    const env = [...draft.env]
                    env[index] = { ...row, value: e.target.value }
                    setDraft({ ...draft, env })
                  }}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("settingsAgents.acp.editor.removeVar")}
                  title={t("settingsAgents.acp.editor.removeVar")}
                  onClick={() => setDraft({ ...draft, env: draft.env.filter((_, i) => i !== index) })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Switch aria-label={t("settingsAgents.acp.editor.enable")} checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} />
            <span className="text-caption">{t("settingsAgents.acp.editor.enabled")}</span>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </Button>
            <Button disabled={!draft.label.trim() || !draft.command.trim() || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="size-4 animate-spin mr-1" /> : null}
              {t("common.save")}
            </Button>
          </div>
        </fieldset>
      )}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-meta font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}
