/**
 * «Внешние агенты»: install, update, roll back and sign in the registry agents
 * (OpenCode, Qwen Code, Antigravity, Grok). Each agent is one group of rows:
 * the version that runs and the one this Gora pins, the install job, sign-in
 * (the agent's own login in a terminal, or its key) and what the agent said
 * about itself. Same layout as «Claude Code на сервере»; every change is
 * owner-only on the server.
 */
import { useState } from "react"
import { toast } from "sonner"
import { Loader2 } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import type { AcpAgentStatus, AcpBinaryJob } from "../../../shared/acp-agent-spec"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { SettingsActions, SettingsGroup, SettingsRow, SettingsSection, SettingsStatus, type SettingsStatusTone } from "../settings/settings-layout"
import { LoginSessionPanel } from "./login-session-panel"
import { useLoginSession } from "./use-login-session"

const WORKING = new Set(["downloading", "verifying", "activating"])
const working = (job: AcpBinaryJob | undefined) => Boolean(job && WORKING.has(job.phase))

const PHASE_KEYS = {
  downloading: "settingsAgents.acpSpecs.phase.downloading",
  verifying: "settingsAgents.acpSpecs.phase.verifying",
  activating: "settingsAgents.acpSpecs.phase.activating",
} as const

const ERROR_KEYS: Record<string, string> = {
  busy: "settingsAgents.acpSpecs.error.busy",
  "unsupported-platform": "settingsAgents.acpSpecs.error.unsupportedPlatform",
  "download-failed": "settingsAgents.acpSpecs.error.downloadFailed",
  checksum: "settingsAgents.acpSpecs.error.checksum",
  "probe-failed": "settingsAgents.acpSpecs.error.probeFailed",
  "not-installed": "settingsAgents.acpSpecs.error.notInstalled",
  failed: "settingsAgents.acpSpecs.error.failed",
}

const SOURCE_KEYS = {
  managed: "settingsAgents.acpSpecs.source.managed",
  path: "settingsAgents.acpSpecs.source.path",
  npx: "settingsAgents.acpSpecs.source.npx",
  missing: "settingsAgents.acpSpecs.source.missing",
} as const

export function AcpAgentsCard() {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.acpSpecs.status.useQuery(undefined, {
    refetchInterval: (state: { state: { data: AcpAgentStatus[] | undefined } }) => ((state.state.data ?? []).some((agent) => working(agent.job)) ? 1500 : false),
  })
  const refresh = () => {
    void utils.acpSpecs.status.invalidate()
    // Availability and the model lists of the pickers follow what is installed and signed in.
    void utils.providers.status.invalidate()
  }
  const agents = Array.isArray(query.data) ? (query.data as AcpAgentStatus[]) : undefined
  return (
    <SettingsSection title={t("settingsAgents.acpSpecs.title")} description={t("settingsAgents.acpSpecs.description")} data-acp-agents-card>
      {!agents ? (
        <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>
      ) : (
        agents.map((agent) => <AgentGroup key={agent.id} agent={agent} onChanged={refresh} />)
      )}
    </SettingsSection>
  )
}

function AgentGroup({ agent, onChanged }: { agent: AcpAgentStatus; onChanged: () => void }) {
  const t = useT()
  const fail = (error: { message: string }) => toast.error(t("settingsAgents.acpSpecs.toastFailed", { name: agent.label }), { description: error.message })
  const install = trpc.acpSpecs.install.useMutation({ onSettled: onChanged, onError: fail })
  const rollback = trpc.acpSpecs.rollback.useMutation({ onSettled: onChanged, onError: fail })
  const check = trpc.acpSpecs.check.useMutation({
    onSettled: onChanged,
    onError: fail,
    onSuccess: (result) => {
      if (!result.ok) toast.error(t("settingsAgents.acpSpecs.check.failed", { name: agent.label }), { description: result.error ?? undefined })
      else if (result.authenticated === false) toast.warning(t("settingsAgents.acpSpecs.check.needsLogin", { name: agent.label }))
      else toast.success(t("settingsAgents.acpSpecs.check.ok", { name: agent.label }))
    },
  })
  const startLogin = trpc.acpSpecs.startLogin.useMutation()
  const login = useLoginSession({ onSuccess: onChanged })
  const busy = working(agent.job) || install.isPending || rollback.isPending
  const installed = agent.source === "managed" || agent.source === "path"
  const version = agent.activeVersion ?? t("settingsAgents.acpSpecs.versionUnknown")
  // The state in words, on the left: never a bare version number next to an install button.
  const state = agent.source === "managed" ? t("settingsAgents.acpSpecs.stateInstalled", { version })
    : agent.source === "path" ? t("settingsAgents.acpSpecs.statePath", { version })
    : agent.source === "npx" ? t("settingsAgents.acpSpecs.stateNpx")
    : t("settingsAgents.acpSpecs.stateMissing")
  const canInstall = agent.installable && (!installed || agent.updateAvailable) && Boolean(agent.pinnedVersion)
  const loginOptions = agent.authOptions.filter((option) => option.hasLogin)
  const keyOptions = agent.authOptions.filter((option) => option.kind === "env")
  const authTone: SettingsStatusTone = agent.auth === "signed-in" ? "ok" : agent.auth === "signed-out" ? "error" : "neutral"
  const authText = agent.auth === "signed-in" ? t("settingsAgents.acpSpecs.auth.signedIn")
    : agent.auth === "signed-out" ? t("settingsAgents.acpSpecs.auth.signedOut")
    : agent.authOptional ? t("settingsAgents.acpSpecs.auth.optional") : t("settingsAgents.acpSpecs.auth.unknown")

  return (
    <SettingsGroup aria-label={agent.label} data-acp-agent={agent.id}>
      <SettingsRow label={agent.label} description={<><span data-acp-agent-version>{state}</span>{canInstall ? <span className="block">{t("settingsAgents.acpSpecs.willInstall", { version: agent.pinnedVersion })}</span> : null}</>}>
        {canInstall ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => install.mutate({ id: agent.id })}>
            {busy && <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
            {installed ? t("settingsAgents.acpSpecs.update") : t("settingsAgents.acpSpecs.install")}
          </Button>
        ) : installed && agent.source === "managed" ? <SettingsStatus tone="ok">{t("settingsAgents.acpSpecs.upToDate")}</SettingsStatus> : null}
        {agent.previousVersion && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => rollback.mutate({ id: agent.id, target: "previous" })}>
            {t("settingsAgents.acpSpecs.rollbackTo", { version: agent.previousVersion })}
          </Button>
        )}
      </SettingsRow>
      <JobRow job={agent.job} />
      {installed && (
        <SettingsRow label={t("settingsAgents.acpSpecs.signIn")} description={agent.caps ? capsLine(agent, t) : undefined}>
          <SettingsStatus tone={authTone}>{authText}</SettingsStatus>
          {loginOptions.map((option) => (
            <Button key={option.id} size="sm" variant="ghost" disabled={startLogin.isPending || login.running}
              onClick={() => void login.start(() => startLogin.mutateAsync({ id: agent.id, optionId: option.id }) as never)}>
              {t("settingsAgents.acpSpecs.login")}
            </Button>
          ))}
          <Button size="sm" variant="ghost" disabled={check.isPending} onClick={() => check.mutate({ id: agent.id })}>
            {check.isPending && <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
            {t("settingsAgents.acpSpecs.check.button")}
          </Button>
        </SettingsRow>
      )}
      {(login.session || login.startError) && (
        <div className="px-2 pb-2">
          <LoginSessionPanel controller={login} runningHint={t("settingsAgents.acpSpecs.loginRunning")} successText={t("settingsAgents.acpSpecs.loginDone")} />
        </div>
      )}
      {installed && keyOptions.map((option) => <KeyRow key={option.id} agent={agent} fields={option.fields} onSaved={onChanged} />)}
    </SettingsGroup>
  )
}

function capsLine(agent: AcpAgentStatus, t: ReturnType<typeof useT>): string {
  const caps = agent.caps!
  const yes = t("settingsAgents.acpSpecs.yes")
  const no = t("settingsAgents.acpSpecs.no")
  return t("settingsAgents.acpSpecs.caps", {
    models: caps.models.length,
    images: caps.image ? yes : no,
    resume: caps.loadSession ? yes : no,
    plan: caps.modes.some((mode) => /plan/i.test(mode)) ? yes : no,
  })
}

function JobRow({ job }: { job: AcpBinaryJob }) {
  const t = useT()
  if (job.phase === "idle") return null
  let tone: SettingsStatusTone = "busy"
  let text: string
  if (job.phase === "done") {
    tone = "ok"
    text = job.kind === "rollback" ? t("settingsAgents.acpSpecs.result.rolledBack", { version: job.version ?? "" }) : t("settingsAgents.acpSpecs.result.installed", { version: job.version ?? "" })
  } else if (job.phase === "failed") {
    tone = "error"
    const code = (job.error ?? "failed").split(":")[0]!
    const reason = t(ERROR_KEYS[code] ?? ERROR_KEYS.failed!)
    text = job.error && job.error.includes(":") && (code === "download-failed" || code === "probe-failed") ? `${reason}: ${job.error.slice(code.length + 1).trim()}` : reason
  } else {
    text = t(PHASE_KEYS[job.phase as keyof typeof PHASE_KEYS], { version: job.version ?? "" })
  }
  return (
    <SettingsRow data-acp-agent-job={job.phase}>
      <SettingsStatus tone={tone} role="status">{text}</SettingsStatus>
    </SettingsRow>
  )
}

/** The values an agent reads from its environment; a stored value is never shown, an empty field keeps it. */
function KeyRow({ agent, fields, onSaved }: { agent: AcpAgentStatus; fields: Array<{ key: string; secret: boolean; optional: boolean; set: boolean }>; onSaved: () => void }) {
  const t = useT()
  const [values, setValues] = useState<Record<string, string>>({})
  const save = trpc.acpSpecs.setEnv.useMutation({
    onSuccess: () => { setValues({}); onSaved(); toast.success(t("settingsAgents.acpSpecs.keySaved")) },
    onError: (error) => toast.error(t("settingsAgents.acpSpecs.toastFailed", { name: agent.label }), { description: error.message }),
  })
  const dirty = Object.values(values).some((value) => value.trim())
  return (
    <SettingsRow label={t("settingsAgents.acpSpecs.keys")} description={fields.map((field) => field.key).join(", ")} stacked>
      <div className="space-y-2">
        {fields.map((field) => (
          <Input
            key={field.key}
            type={field.secret ? "password" : "text"}
            autoComplete="new-password"
            aria-label={field.key}
            placeholder={field.set ? t("settingsAgents.acpSpecs.keyStored", { name: field.key }) : field.optional ? t("settingsAgents.acpSpecs.keyOptional", { name: field.key }) : field.key}
            value={values[field.key] ?? ""}
            onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
          />
        ))}
        <SettingsActions>
          <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate({ id: agent.id, values: Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim())) })}>
            {t("common.save")}
          </Button>
          {fields.some((field) => field.set) && (
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ id: agent.id, values: Object.fromEntries(fields.filter((field) => field.set).map((field) => [field.key, ""])) })}>
              {t("settingsAgents.acpSpecs.keyClear")}
            </Button>
          )}
        </SettingsActions>
      </div>
    </SettingsRow>
  )
}
