import { buttonVariants } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { CircleStop, Eye, EyeOff } from "../../../icons/gora"
import { useCallback, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import type {
  PrivateExecutionOwnerApi,
  PrivateProviderId,
  PrivateTaskSnapshot,
} from "../../../../main/lib/private-execution/contracts"
import type { VaultOwnerApi } from "../../../../shared/vault-owner-api"
import { runVaultPrivateRequest } from "../private-request"
import { SearchableSelect } from "../../../components/ui/search-combobox"
import { translate, useIntlLocale, useT } from "../../../lib/i18n"

export interface PrivateExecutionPanelProps {
  /** Inside a settings section: the section owns the title and the box. */
  embedded?: boolean
  api: PrivateExecutionOwnerApi
  /** Mount VaultPanel for this request; the owner picks exact versions there. */
  onSelectRequest(requestId: string): void
  chatId?: string
  subChatId?: string
  purgeApi?: Pick<VaultOwnerApi, "onPurge">
  runtimeKey?: string
}
const button = buttonVariants({ variant: "outline", size: "sm" })
const field =
  "rounded-sm border border-border bg-background px-2 py-1 text-body"
/** No private file bytes are returned by list/push. Final output is fetched
 * only after a deliberate owner action and never stored in browser storage. */
export function PrivateExecutionPanel({
  embedded = false,
  api,
  onSelectRequest,
  chatId,
  subChatId,
  purgeApi,
  runtimeKey,
}: PrivateExecutionPanelProps) {
  const t = useT()
  const locale = useIntlLocale()
  const [tasks, setTasks] = useState<PrivateTaskSnapshot[]>([])
  const [models, setModels] = useState<
    Array<{ providerId: PrivateProviderId; modelId: string; name: string }>
  >([])
  const [selection, setSelection] = useState("")
  const [instruction, setInstruction] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [output, setOutput] = useState<string | null>(null)
  const epoch = useRef(0)
  const refresh = useCallback(
    () =>
      runVaultPrivateRequest({
        epoch,
        request: () => api.list(),
        onValue: setTasks,
        onError: () => {
          setTasks([])
          setOutput(null)
          setError(translate("life.privateTasks.unavailable"))
        },
      }),
    [api],
  )
  useEffect(() => {
    const owner =
      purgeApi ??
      (typeof window !== "undefined"
        ? (window as Window & { vaultOwner?: VaultOwnerApi }).vaultOwner
        : undefined)
    return owner?.onPurge(() =>
      flushSync(() => {
        epoch.current++
        setTasks([])
        setOutput(null)
        setInstruction("")
        setBusy(false)
        setError(null)
      }),
    )
  }, [purgeApi])
  useEffect(() => {
    let active = true,
      revision = 0
    epoch.current++
    setTasks([])
    setOutput(null)
    setModels([])
    setSelection("")
    setError(null)
    setInstruction("")
    setBusy(false)
    const update = () => {
      const request = ++revision
      void runVaultPrivateRequest({
        epoch,
        request: () => api.list(),
        active: () => active && request === revision,
        onValue: setTasks,
        onError: () => {
          setTasks([])
          setOutput(null)
          setError(translate("life.privateTasks.unavailable"))
        },
      })
    }
    update()
    if (api.catalog)
      void runVaultPrivateRequest({
        epoch,
        request: () => api.catalog!(),
        active: () => active,
        onValue: (value) =>
          setModels(
            value.flatMap((provider) =>
              provider.models
                .filter((model) => model.attested || model.canAttest)
                .map((model) => ({
                  providerId: provider.providerId,
                  modelId: model.id,
                  name: model.name,
                })),
            ),
          ),
        onError: () => setModels([]),
      })
    const unsubscribe = api.subscribe?.(update),
      timer = setInterval(update, 2000)
    return () => {
      active = false
      revision++
      epoch.current++
      unsubscribe?.()
      clearInterval(timer)
    }
  }, [api, chatId, subChatId, runtimeKey])
  const start = async () => {
    const selected = models.find(
      (model) => `${model.providerId}\0${model.modelId}` === selection,
    )
    if (!selected || !chatId || !subChatId) return
    setBusy(true)
    setError(null)
    const generation = epoch.current
    try {
      await api.start({
        idempotencyKey: crypto.randomUUID(),
        chatId,
        subChatId,
        providerId: selected.providerId,
        modelId: selected.modelId,
        instruction,
        durationMs: 10 * 60 * 1000,
      })
      if (generation === epoch.current) {
        setInstruction("")
        await refresh()
      }
    } catch {
      if (generation === epoch.current)
        setError(
          translate("life.privateTasks.startFailed"),
        )
    } finally {
      if (generation === epoch.current) setBusy(false)
    }
  }
  const cancel = async (runId: string) => {
    const generation = epoch.current
    setError(null)
    try {
      await api.cancel(runId)
      if (generation === epoch.current) await refresh()
    } catch {
      if (generation === epoch.current)
        setError(translate("life.privateTasks.cancelFailed"))
    }
  }
  const show = async (runId: string) => {
    const generation = epoch.current
    setError(null)
    try {
      const value = await api.output(runId)
      if (generation === epoch.current) setOutput(value)
    } catch {
      if (generation === epoch.current) {
        setOutput(null)
        setError(translate("life.privateTasks.outputUnavailable"))
      }
    }
  }
  const forget = async (runId: string) => {
    const generation = epoch.current
    setOutput(null)
    setError(null)
    try {
      await api.forget?.(runId)
      if (generation === epoch.current) await refresh()
    } catch {
      if (generation === epoch.current)
        setError(translate("life.privateTasks.forgetFailed"))
    }
  }
  const labels: Record<PrivateTaskSnapshot["state"], string> = {
    starting: t("life.privateTasks.state.starting"),
    "waiting-owner": t("life.privateTasks.state.waitingOwner"),
    running: t("life.privateTasks.state.running"),
    completed: t("life.privateTasks.state.completed"),
    cancelled: t("life.privateTasks.state.cancelled"),
    failed: t("life.privateTasks.state.failed"),
  }
  return (
    <section
      className={embedded ? "settings-card" : "space-y-3 rounded-lg border border-border p-3"}
      aria-label={t("life.workspace.privateTasksTitle")}
    >
      {!embedded && <p className="text-body font-medium">{t("life.workspace.privateTasksTitle")}</p>}
      <p className="text-meta text-muted-foreground">
        {t("life.privateTasks.intro")}
      </p>
      <p className="text-meta text-muted-foreground">
        {t("life.privateTasks.sizeLimit")}
      </p>
      {chatId && subChatId && (
        <div className="flex flex-col gap-2">
          <SearchableSelect
            aria-label={t("life.privateTasks.providerAria")}
            value={selection || null}
            onChange={setSelection}
            placeholder={t("life.privateTasks.providerPlaceholder")}
            searchPlaceholder={t("life.privateTasks.searchModel")}
            options={models.map((model) => ({
              value: `${model.providerId}\0${model.modelId}`,
              label: model.name,
              description: model.providerId,
              keywords: [model.modelId],
            }))}
          />
          <textarea
            className={field}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            maxLength={12000}
            aria-label={t("life.privateTasks.resultAria")}
            placeholder={t("life.privateTasks.resultPlaceholder")}
          />
          <p className="text-meta text-muted-foreground">
            {t("life.privateTasks.attestation")}
          </p>
          <button
            className={button}
            disabled={busy || !selection || !instruction.trim()}
            onClick={() => void start()}
          >
            {t("life.privateTasks.create")}
          </button>
          {!models.length && (
            <p className="text-meta text-muted-foreground">
              {t("life.privateTasks.noProvider")}
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-meta text-destructive">
          {error}
        </p>
      )}
      {tasks.map((task) => (
        <article
          key={task.runId}
          className="space-y-2 border-t border-border pt-3"
        >
          <p className="text-meta font-medium">
            {task.providerId} · {task.modelId} · {labels[task.state]}
          </p>
          <p className="whitespace-pre-wrap text-meta">{task.instruction}</p>
          <p className="break-all text-meta text-muted-foreground">
            {t("life.privateTasks.run", { id: task.runId, until: new Date(task.expiresAt).toLocaleString(locale) })}
          </p>
          <div className="flex items-center gap-2">
            {task.state === "waiting-owner" && task.requestId && (
              <button
                className={button}
                onClick={() => onSelectRequest(task.requestId!)}
              >
                {t("life.privateTasks.selectVersions")}
              </button>
            )}
            {["starting", "waiting-owner", "running"].includes(task.state) && (
              <IconAction
                label={t("life.privateTasks.stop")}
                danger
                onClick={() => void cancel(task.runId)}
              >
                <CircleStop />
              </IconAction>
            )}
            {task.state === "completed" && (
              <IconAction label={t("life.privateTasks.showResult")} onClick={() => void show(task.runId)}>
                <Eye />
              </IconAction>
            )}
            {api.forget &&
              ["completed", "cancelled", "failed"].includes(task.state) && (
                <button
                  className={button}
                  onClick={() => void forget(task.runId)}
                >
                  {t("life.privateTasks.forget")}
                </button>
              )}
          </div>
        </article>
      ))}
      {output !== null && (
        <div className="space-y-2 border-t border-border pt-3">
          <IconAction
            label={t("life.privateTasks.hideResult")}
            onClick={() => {
              epoch.current++
              setOutput(null)
            }}
          >
            <EyeOff />
          </IconAction>
          <pre className="whitespace-pre-wrap break-words text-body">
            {output}
          </pre>
        </div>
      )}
    </section>
  )
}
