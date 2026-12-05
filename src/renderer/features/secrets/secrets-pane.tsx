import { useMemo, useState } from "react"
import { toast } from "sonner"
import { trpc, trpcClient } from "../../lib/trpc"
import { currentIntlLocale, translate, useT } from "../../lib/i18n"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Key, Pencil, Plus, Trash2 } from "../../icons/gora"
import { SettingsActions, SettingsCaption, SettingsGroup, SettingsRow, SettingsStatus } from "../settings/settings-layout"
import { normalizeSecretName, secretNameProblem } from "../agents/lib/secret-capture"
import { secretDate, secretErrorCode, type SecretMeta } from "./use-secrets"

type Draft = { mode: "add" } | { mode: "replace"; secret: SecretMeta }

const failure = (e: unknown) => {
  const code = secretErrorCode(e)
  return code ? translate(`chat.secrets.error.${code}`) : translate("chat.secrets.error.failed")
}

function lastUsed(secret: SecretMeta): string {
  const date = secretDate(secret.lastUsedAt)
  return date
    ? translate("settings.secrets.pane.usedAt", { when: date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short", year: "numeric" }) })
    : translate("settings.secrets.pane.neverUsed")
}

/**
 * Secrets of the vault: names, tails, scope and last use. Values are never
 * returned by the server; Replace and Add only send a new value in.
 * `projectId` shows that project's secrets plus the global ones; without it the list covers every project.
 */
export function SecretsPane({ projectId, embedded = false }: { projectId?: string; embedded?: boolean }) {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.secrets.list.useQuery(projectId ? { projectId } : { includeAllProjects: true }, { retry: false })
  const projects = trpc.projects.list.useQuery(undefined, { enabled: !projectId })
  const [draft, setDraft] = useState<Draft | null>(null)
  const secrets = (query.data as unknown as SecretMeta[] | undefined) ?? []
  const projectNames = useMemo(() => new Map(((projects.data ?? []) as Array<{ id: string; name: string }>).map(p => [p.id, p.name])), [projects.data])

  const scopeText = (s: SecretMeta) =>
    s.scope === "global" ? t("settings.secrets.pane.scopeGlobal")
      : projectId ? t("settings.secrets.pane.scopeProject")
        : t("settings.secrets.pane.scopeProjectNamed", { name: projectNames.get(s.projectId ?? "") ?? t("settings.secrets.pane.scopeProject") })

  const remove = async (s: SecretMeta) => {
    if (!(await confirmDialog({ title: t("settings.secrets.pane.deleteTitle", { name: s.name }), description: t("settings.secrets.pane.deleteDescription"), confirmText: t("common.delete"), destructive: true }))) return
    try {
      await trpcClient.secrets.delete.mutate({ id: s.id })
      void utils.secrets.list.invalidate()
    } catch (e) { toast.error(failure(e)) }
  }

  const body = (
    <div className={embedded ? "settings-stack settings-stack-tight" : "settings-form-body settings-page-body"}>
      <SettingsGroup>
        {query.isLoading && <SettingsStatus tone="busy">{t("settings.secrets.pane.loading")}</SettingsStatus>}
        {query.isError && <SettingsStatus tone="error">{t("settings.secrets.pane.loadFailed")}</SettingsStatus>}
        {query.isSuccess && secrets.length === 0 && <SettingsStatus tone="neutral">{t("settings.secrets.pane.empty")}</SettingsStatus>}
        {secrets.map(s => (
          <SettingsRow key={s.id} data-secret-row={s.name} label={<span className="inline-flex items-center gap-1.5"><Key className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /><span className="settings-collection-mono">{s.name}</span></span>} description={`${scopeText(s)} · ${lastUsed(s)}`}>
            <span className="settings-collection-mono text-muted-foreground" aria-label={t("settings.secrets.pane.tailLabel")}>••••{s.last4}</span>
            <IconAction label={t("settings.secrets.pane.replace")} onClick={() => setDraft({ mode: "replace", secret: s })}><Pencil /></IconAction>
            <IconAction label={t("common.delete")} danger onClick={() => void remove(s)}><Trash2 /></IconAction>
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsActions>
        <Button variant="outline" size="sm" type="button" onClick={() => setDraft({ mode: "add" })}><Plus aria-hidden="true" className="mr-2 h-4 w-4" />{t("settings.secrets.pane.add")}</Button>
      </SettingsActions>
      <SettingsCaption>{t("settings.secrets.pane.caption")}</SettingsCaption>
      {draft && <SecretValueDialog draft={draft} projectId={projectId} existing={secrets} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); void utils.secrets.list.invalidate() }} />}
    </div>
  )
  return embedded ? body : <div className="h-full overflow-y-auto">{body}</div>
}

/** Add a secret or replace a value: the value field is write-only (password-style, never prefilled). */
function SecretValueDialog({ draft, projectId, existing, onClose, onSaved }: {
  draft: Draft
  projectId?: string
  existing: SecretMeta[]
  onClose: () => void
  onSaved: () => void
}) {
  const t = useT()
  const replacing = draft.mode === "replace" ? draft.secret : null
  const [name, setName] = useState(replacing?.name ?? "")
  const [value, setValue] = useState("")
  const [scope, setScope] = useState<"project" | "global">(replacing?.scope ?? (projectId ? "project" : "global"))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = replacing ? null : name ? secretNameProblem(name) : "invalid"
  const overwrites = !replacing && existing.some(s => s.name === name && s.scope === scope && (scope === "global" || s.projectId === projectId))
  const canSave = !busy && value.trim().length > 0 && problem === null

  const save = async () => {
    if (!canSave) return
    setBusy(true)
    setError(null)
    try {
      const target = replacing ?? { name, scope, projectId: scope === "project" ? projectId ?? null : null }
      await trpcClient.secrets.set.mutate({ name: target.name, value, scope: target.scope, ...(target.scope === "project" && target.projectId ? { projectId: target.projectId } : {}) })
      toast.success(t("settings.secrets.dialog.saved", { name: target.name }))
      onSaved()
    } catch (e) {
      setError(failure(e))
    } finally { setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="w-[440px]">
        <DialogHeader>
          <DialogTitle>{replacing ? t("settings.secrets.dialog.replaceTitle", { name: replacing.name }) : t("settings.secrets.dialog.addTitle")}</DialogTitle>
          <DialogDescription>{t("settings.secrets.dialog.hint")}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void save() }}>
          {!replacing && (
            <label className="grid gap-1 text-body">
              <span className="text-meta text-muted-foreground">{t("settings.secrets.dialog.name")}</span>
              <Input value={name} onChange={(e) => setName(normalizeSecretName(e.target.value))} placeholder="OPENAI_API_KEY" spellCheck={false} autoComplete="off" className="font-mono" aria-invalid={!!name && problem !== null} />
            </label>
          )}
          <label className="grid gap-1 text-body">
            <span className="text-meta text-muted-foreground">{t("settings.secrets.dialog.value")}</span>
            <Input type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder={t("settings.secrets.dialog.valuePlaceholder")} autoComplete="off" spellCheck={false} autoFocus className="font-mono" />
          </label>
          {!replacing && projectId && (
            <SegmentedControl size="sm" aria-label={t("chat.secrets.scopeLabel")} value={scope} onChange={setScope}
              options={[{ value: "project", label: t("chat.secrets.scopeProject") }, { value: "global", label: t("chat.secrets.scopeAll") }]} />
          )}
          {(error || overwrites || (name && problem)) && (
            <p className={`text-meta ${error || problem ? "text-negative" : "text-muted-foreground"}`} role={error ? "alert" : undefined}>
              {error ?? (problem === "reserved" ? t("chat.secrets.nameReserved") : problem === "invalid" ? t("chat.secrets.nameInvalid") : t("chat.secrets.replaceNote"))}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>{t("chat.secrets.cancel")}</Button>
            <Button type="submit" size="sm" disabled={!canSave}>{t("settings.secrets.dialog.save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
