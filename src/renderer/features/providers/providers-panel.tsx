import { OpenAICompatibleProviders } from "./openai-compatible-providers"
import { refreshClaudeModelCatalog } from "../agents/lib/claude-model-catalog-cache"
import { Bot, Download, ExternalLink, Loader2, Moon, Plus, RefreshCw } from "../../icons/gora"
import { useEffect, useId, useState, type Dispatch, type SetStateAction, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import {
  ClaudeCodeIcon,
  CodexIcon,
  CursorIcon,
  OpenRouterIcon,
} from "../../components/ui/icons"
import { Input } from "../../components/ui/input"
import { normalizeCodexApiKey } from "../../lib/atoms"
import { OPENROUTER_BASE_URL, OPENROUTER_DEFAULT_MODEL, isValidOpenRouterKey } from "../../lib/openrouter"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { LoginSessionPanel } from "./login-session-panel"
import { MethodTabs, ProviderCard, type ProviderTone } from "./provider-card"
import { useProviderCopy } from "./runtime-copy"
import { useLoginSession } from "./use-login-session"
import { useSettingsFormDirty } from "../settings/settings-editing"
import { confirmDialog } from "../../components/ui/confirm-dialog"

const ANTHROPIC_BASE_URL = "https://api.anthropic.com"
const ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-4-6"

type Overview = NonNullable<ReturnType<typeof useProvidersOverview>["data"]>
type InstallRecipe = Overview["kimi"]["installRecipes"][number]

export function useProvidersOverview() {
  return trpc.providerConnect.overview.useQuery(undefined, {
    refetchOnWindowFocus: true,
    staleTime: 2_000,
  })
}

/** Renders a sentence that holds one link: the text carries a {link} placeholder. */
function withLink(text: string, link: ReactNode): ReactNode {
  const [before = "", after = ""] = text.split("\u0000")
  return <>{before}{link}{after}</>
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useInvalidateProviders() {
  const utils = trpc.useUtils()
  return () =>
    Promise.allSettled([
      utils.providerConnect.overview.invalidate(),
      utils.providers.status.invalidate(),
      refreshClaudeModelCatalog(utils.claude.models),
      utils.providerConnect.codexIntegration.invalidate(),
      utils.providerConnect.listClaudeAccounts.invalidate(),
      utils.providerConnect.activeClaudeAccount.invalidate(),
      utils.acpAgents.list.invalidate(),
    ])
}

function KeyField({
  placeholder,
  saving,
  onSave,
  buttonLabel,
  hint,
  validate,
  draft,
}: {
  draft?: { value: string; setValue: Dispatch<SetStateAction<string>> }
  placeholder: string
  saving: boolean
  onSave: (value: string) => Promise<void> | void
  buttonLabel?: string
  hint?: ReactNode
  validate?: (value: string) => string | null
}) {
  const t = useT()
  const [internalValue, setInternalValue] = useState("")
  const value = draft?.value ?? internalValue
  const setValue = draft?.setValue ?? setInternalValue
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const busy = saving || submitting
  const formId = useId()
  useSettingsFormDirty(`provider-key-${formId}`, Boolean(value.trim()))
  const submit = async () => {
    if (busy) return
    const submittedValue = value
    const trimmed = value.trim()
    if (!trimmed) return
    const problem = validate?.(trimmed) ?? null
    setError(problem)
    if (problem) return
    setSubmitting(true)
    try {
      await onSave(trimmed)
      setValue(current => current === submittedValue ? "" : current)
    } catch (err) {
      setError(errorText(err).split(trimmed).join(t("settingsGeneral.providersPanel.hidden")))
    } finally { setSubmitting(false) }
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          type="password"
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit()
          }}
          placeholder={placeholder}
          className="h-8 font-mono text-meta"
          disabled={busy}
          autoComplete="new-password"
          spellCheck={false}
        />
        <Button size="sm" onClick={() => void submit()} disabled={!value.trim() || busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : buttonLabel ?? t("common.save")}
        </Button>
      </div>
      {error ? <p className="text-meta text-negative">{error}</p> : hint ? <p className="text-meta text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

export function SharedSlotWarning({ overview, keep }: { overview: Overview; keep: "anthropic-api-key" | "openrouter" | "custom-endpoint" }) {
  const t = useT()
  const slot = overview.sharedCustomModelSlot
  if (!slot || slot === keep) return null
  const label =
    slot === "openrouter" ? t("settingsGeneral.providersPanel.slotOpenRouter") : slot === "anthropic-api-key" ? t("settingsGeneral.providersPanel.slotAnthropic") : t("settingsGeneral.providersPanel.slotCustom")
  return <p className="text-meta text-warning">{t("settingsGeneral.providersPanel.slotReplace", { label })}</p>
}

function DisconnectButton({ label, confirmText, onConfirm }: { label?: string; confirmText: string; onConfirm: () => Promise<unknown> }) {
  const t = useT()
  label ??= t("settingsGeneral.providersPanel.disconnect")
  const [busy, setBusy] = useState(false)
  return (
    <Button
      size="sm"
      variant="ghost"
      className="text-muted-foreground hover:text-negative"
      disabled={busy}
      onClick={async () => {
        if (!(await confirmDialog({ title: confirmText, confirmText: label, destructive: true }))) return
        setBusy(true)
        try {
          await onConfirm()
        } catch (error) {
          toast.error(errorText(error))
        } finally {
          setBusy(false)
        }
      }}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : label}
    </Button>
  )
}

/** Install buttons for a CLI that is not on the runtime (this computer, or the server) yet. */
function InstallSection({
  target,
  recipes,
  manual,
  name,
}: {
  target: string
  recipes: InstallRecipe[]
  manual: string | null
  name: string
}) {
  const t = useT()
  const install = useLoginSession()
  const copy = useProviderCopy()
  const startInstall = trpc.providerConnect.startInstall.useMutation()
  const refresh = trpc.providerConnect.refresh.useMutation()
  const invalidate = useInvalidateProviders()
  const [lastRecipe, setLastRecipe] = useState<InstallRecipe | null>(null)

  const run = (recipe: InstallRecipe) => {
    setLastRecipe(recipe)
    void install.start(() => startInstall.mutateAsync({ target, recipeId: recipe.id }))
  }

  return (
    <div className="space-y-2">
      <p className="text-meta text-muted-foreground">{copy.notInstalled(name)}</p>
      {recipes.length > 0 && !install.running && (
        <div className="flex flex-wrap gap-2">
          {recipes.map((recipe) => (
            <Button key={recipe.id} size="sm" variant="secondary" className="gap-2" onClick={() => run(recipe)} title={recipe.shell}>
              <Download className="h-4 w-4" />
              {t("settingsGeneral.providersPanel.installVia", { label: recipe.label })}
            </Button>
          ))}
        </div>
      )}
      {recipes.length > 0 && !install.session && (
        <p className="font-mono text-meta text-muted-foreground">{recipes[0]!.shell}</p>
      )}
      {recipes.length === 0 && manual && <p className="font-mono text-meta text-muted-foreground">{manual}</p>}
      <LoginSessionPanel
        controller={install}
        runningHint={t("settingsGeneral.providersPanel.installRunning")}
        successText={t("settingsGeneral.providersPanel.installed")}
        onRetry={lastRecipe ? () => run(lastRecipe) : undefined}
      />
      <Button
        size="sm"
        variant="ghost"
        className="gap-2 text-muted-foreground"
        onClick={async () => {
          await refresh.mutateAsync()
          await invalidate()
        }}
      >
        <RefreshCw className="h-4 w-4" />
        {t("settingsGeneral.providersPanel.checkAfterInstall")}
      </Button>
    </div>
  )
}

// ── Claude ────────────────────────────────────────────────────────────────

export function ClaudeCard({ overview, bare }: { overview: Overview; bare?: boolean }) {
  const t = useT()
  const claude = overview.claude
  const [keyDraft, setKeyDraft] = useState("")
  const keyFormId = useId()
  useSettingsFormDirty(`claude-key-${keyFormId}`, Boolean(keyDraft.trim()))
  const [method, setMethod] = useState<"subscription" | "api-key">("subscription")
  const login = useLoginSession({ onSuccess: () => toast.success(t("settingsGeneral.providersPanel.claudeConnected")) })
  const copy = useProviderCopy()
  const startLogin = trpc.providerConnect.startClaudeLogin.useMutation()
  const saveCustomModel = trpc.providers.setCustomModel.useMutation()
  const clearCustomModel = trpc.providers.clearCustomModel.useMutation()
  const disconnectClaude = trpc.providerConnect.disconnectClaude.useMutation()
  const refresh = trpc.providerConnect.refresh.useMutation()
  const invalidate = useInvalidateProviders()

  const viaText =
    claude.via === "subscription"
      ? claude.accountName && claude.accountName !== "Claude subscription" ? t("settingsGeneral.providersPanel.viaSubscriptionNamed", { name: claude.accountName }) : t("settingsGeneral.providersPanel.viaSubscription")
      : claude.via === "api-key"
        ? t("settingsGeneral.providersPanel.viaAnthropicKey")
        : claude.via === "openrouter"
          ? t("settingsGeneral.providersPanel.viaOpenRouter")
          : claude.via === "custom-endpoint"
            ? t("settingsGeneral.providersPanel.viaCustomEndpoint", { model: claude.customModel?.model ?? "" })
            : null

  const tone: ProviderTone = login.running ? "busy" : claude.connected ? "ok" : "off"
  const startClaude = () => void login.start(() => startLogin.mutateAsync())

  return (
    <ProviderCard
      bare={bare}
      icon={<ClaudeCodeIcon className="h-5 w-5" />}
      iconClassName="bg-[#D97757] text-white"
      title="Claude"
      subtitle={viaText ?? t("settingsGeneral.providersPanel.claudeSubtitle")}
      tone={tone}
      statusText={login.running ? t("settingsGeneral.providersPanel.statusSigningIn") : claude.connected ? t("settingsGeneral.providersPanel.statusConnected") : t("settingsGeneral.providersPanel.statusNotConnected")}
    >
      {claude.connected && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.connectedVia", { via: viaText })}</p>
          {claude.via === "subscription" ? (
            <DisconnectButton
              confirmText={t("settingsGeneral.providersPanel.claudeDisconnectConfirm")}
              onConfirm={async () => {
                await disconnectClaude.mutateAsync()
                await refresh.mutateAsync()
                await invalidate()
              }}
            />
          ) : (
            <DisconnectButton
              label={t("settingsGeneral.providersPanel.removeKey")}
              confirmText={t("settingsGeneral.providersPanel.claudeRemoveKeyConfirm")}
              onConfirm={async () => {
                await clearCustomModel.mutateAsync()
                await invalidate()
              }}
            />
          )}
        </div>
      )}

      <MethodTabs
        value={method}
        onChange={setMethod}
        options={[
          { id: "subscription", label: claude.hasSubscription ? t("settingsGeneral.providersPanel.claudeAddAccount") : t("settingsGeneral.providersPanel.claudeSubscription") },
          { id: "api-key", label: t("settingsGeneral.providersPanel.apiKey") },
        ]}
      />

      {method === "subscription" ? (
        <div className="space-y-2">
          {!login.session && (
            <>
              <p className="text-meta text-muted-foreground">{copy.claudeSubscriptionHint}</p>
              <Button size="sm" onClick={startClaude} disabled={login.starting || claude.loginBinary === null}>
                {login.starting ? <Loader2 className="h-4 w-4 animate-spin" /> : t("settingsGeneral.providersPanel.claudeSignIn")}
              </Button>
              {claude.loginBinary === null && (
                <p className="text-meta text-warning">
                  {t("settingsGeneral.providersPanel.claudeNoLoginBinary")}
                </p>
              )}
            </>
          )}
          <LoginSessionPanel
            controller={login}
            runningHint={copy.claudeRunningHint}
            codePrompt={t("settingsGeneral.providersPanel.claudeCodePrompt")}
            codePlaceholder={t("settingsGeneral.providersPanel.authCode")}
            successText={t("settingsGeneral.providersPanel.claudeConnected")}
            onRetry={startClaude}
          />
        </div>
      ) : (
        <div className="space-y-2">
          <KeyField
            draft={{ value: keyDraft, setValue: setKeyDraft }}
            placeholder="sk-ant-api03-…"
            saving={saveCustomModel.isPending}
            validate={(value) => (value.startsWith("sk-ant-") && value.length > 20 ? null : t("settingsGeneral.providersPanel.anthropicKeyInvalid"))}
            hint={withLink(t("settingsGeneral.providersPanel.anthropicKeyHint", { link: "\u0000" }), (
              <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer" className="text-primary hover:underline">
                Anthropic Console
              </a>
            ))}
            onSave={async (token) => {
              await saveCustomModel.mutateAsync({ model: ANTHROPIC_DEFAULT_MODEL, baseUrl: ANTHROPIC_BASE_URL, token })
              await invalidate()
              toast.success(t("settingsGeneral.providersPanel.anthropicKeySaved"))
            }}
          />
          <SharedSlotWarning overview={overview} keep="anthropic-api-key" />
        </div>
      )}
    </ProviderCard>
  )
}

// ── Codex ─────────────────────────────────────────────────────────────────

export function CodexCard({ overview, bare }: { overview: Overview; bare?: boolean }) {
  const t = useT()
  const status = overview.availability.providers.codex
  const [keyDraft, setKeyDraft] = useState("")
  const keyFormId = useId()
  useSettingsFormDirty(`codex-key-${keyFormId}`, Boolean(keyDraft.trim()))
  const integration = trpc.providerConnect.codexIntegration.useQuery()
  const copy = useProviderCopy()
  // The one Codex login flow: `codex login --device-auth` in a hidden terminal
  // where the CLI runs; this device shows the one-time code and opens the page.
  const deviceLogin = useLoginSession({ onSuccess: () => toast.success(t("settingsGeneral.providersPanel.codexConnected")) })
  const startDeviceLogin = trpc.providerConnect.startCodexDeviceLogin.useMutation()
  const saveKey = trpc.providers.setCodexApiKey.useMutation()
  const clearKey = trpc.providers.clearCodexApiKey.useMutation()
  const logout = trpc.providerConnect.signOutCodex.useMutation()
  const invalidate = useInvalidateProviders()
  const [method, setMethod] = useState<"chatgpt" | "api-key">("chatgpt")

  const hasAppKey = status.credentialSource === "settings"
  const chatgpt = integration.data?.state === "connected_chatgpt"
  const cliKey = integration.data?.state === "connected_api_key"
  const connected = status.available
  const viaText = hasAppKey ? t("settingsGeneral.providersPanel.viaOpenAIKey") : chatgpt ? t("settingsGeneral.providersPanel.chatgptAccount") : cliKey ? t("settingsGeneral.providersPanel.viaCodexCliKey") : null
  const signingIn = deviceLogin.running
  const tone: ProviderTone = signingIn ? "busy" : connected ? "ok" : "off"

  const startChatgpt = () => void deviceLogin.start(() => startDeviceLogin.mutateAsync())

  return (
    <ProviderCard
      bare={bare}
      icon={<CodexIcon className="h-5 w-5" />}
      iconClassName="bg-white text-black dark:bg-white"
      title="Codex"
      subtitle={viaText ?? t("settingsGeneral.providersPanel.codexSubtitle")}
      tone={tone}
      statusText={signingIn ? t("settingsGeneral.providersPanel.statusSigningIn") : connected ? t("settingsGeneral.providersPanel.statusConnected") : integration.isLoading ? t("settingsGeneral.providersPanel.statusChecking") : t("settingsGeneral.providersPanel.statusNotConnected")}
    >
      {connected && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.connectedVia", { via: viaText })}</p>
          {hasAppKey ? (
            <DisconnectButton
              label={t("settingsGeneral.providersPanel.removeKey")}
              confirmText={t("settingsGeneral.providersPanel.codexRemoveKeyConfirm")}
              onConfirm={async () => {
                await clearKey.mutateAsync()
                await invalidate()
              }}
            />
          ) : (
            <DisconnectButton
              label={t("settingsGeneral.providersPanel.signOut")}
              confirmText={copy.signOutCodex}
              onConfirm={async () => {
                await logout.mutateAsync()
                await invalidate()
              }}
            />
          )}
        </div>
      )}

      <MethodTabs
        value={method}
        onChange={setMethod}
        options={[
          { id: "chatgpt", label: t("settingsGeneral.providersPanel.chatgptAccount") },
          { id: "api-key", label: t("settingsGeneral.providersPanel.apiKey") },
        ]}
      />

      {method === "chatgpt" ? (
        <div className="space-y-2">
          {!deviceLogin.session && (
            <>
              <p className="text-meta text-muted-foreground">{copy.codexChatgptHint}</p>
              <Button size="sm" onClick={startChatgpt} disabled={deviceLogin.starting}>
                {deviceLogin.starting ? <Loader2 className="h-4 w-4 animate-spin" /> : chatgpt ? t("settingsGeneral.providersPanel.signInAgain") : t("settingsGeneral.providersPanel.chatgptSignIn")}
              </Button>
            </>
          )}
          <LoginSessionPanel
            controller={deviceLogin}
            runningHint={copy.codexRunningHint}
            successText={t("settingsGeneral.providersPanel.codexConnected")}
            onRetry={startChatgpt}
          />
        </div>
      ) : (
        <KeyField
            draft={{ value: keyDraft, setValue: setKeyDraft }}
          placeholder="sk-…"
          saving={saveKey.isPending}
          validate={(value) => (normalizeCodexApiKey(value) ? null : t("settingsGeneral.providersPanel.openAIKeyInvalid"))}
          hint={withLink(t("settingsGeneral.providersPanel.codexKeyHint", { link: "\u0000" }), (
            <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer" className="text-primary hover:underline">
              platform.openai.com
            </a>
          ))}
          onSave={async (apiKey) => {
            await saveKey.mutateAsync({ apiKey: normalizeCodexApiKey(apiKey)! })
            await invalidate()
            toast.success(t("settingsGeneral.providersPanel.codexKeySaved"))
          }}
        />
      )}
    </ProviderCard>
  )
}

// ── Cursor ────────────────────────────────────────────────────────────────

export function CursorCard({ overview, bare }: { overview: Overview; bare?: boolean }) {
  const t = useT()
  const cursor = overview.cursor
  const status = overview.availability.providers.cursor
  const saveKey = trpc.providers.setCursorApiKey.useMutation()
  const clearKey = trpc.providers.clearCursorApiKey.useMutation()
  const invalidate = useInvalidateProviders()
  const tone: ProviderTone = cursor.connected ? (cursor.cliInstalled ? "ok" : "warn") : "off"

  return (
    <ProviderCard
      bare={bare}
      icon={<CursorIcon className="h-5 w-5" />}
      iconClassName="bg-foreground text-background"
      title="Cursor"
      subtitle={cursor.connected ? t("settingsGeneral.providersPanel.cursorKey") : t("settingsGeneral.providersPanel.cursorSubtitle")}
      tone={tone}
      statusText={cursor.connected ? (cursor.cliInstalled ? t("settingsGeneral.providersPanel.statusConnected") : t("settingsGeneral.providersPanel.statusNeedsInstall")) : t("settingsGeneral.providersPanel.statusNotConnected")}
    >
      {cursor.connected ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-meta text-muted-foreground">{status.detail ?? t("settingsGeneral.providersPanel.cursorKeySaved")}</p>
          <DisconnectButton
            label={t("settingsGeneral.providersPanel.removeKey")}
            confirmText={t("settingsGeneral.providersPanel.cursorRemoveKeyConfirm")}
            onConfirm={async () => {
              await clearKey.mutateAsync()
              await invalidate()
            }}
          />
        </div>
      ) : (
        <KeyField
          placeholder="crsr_…"
          saving={saveKey.isPending}
          validate={(value) => (value.length >= 20 ? null : t("settingsGeneral.providersPanel.keyTooShort"))}
          hint={withLink(t("settingsGeneral.providersPanel.cursorKeyHint", { link: "\u0000" }), (
            <a href="https://cursor.com/dashboard?tab=integrations" target="_blank" rel="noreferrer" className="text-primary hover:underline">
              {t("settingsGeneral.providersPanel.cursorDashboard")}
            </a>
          ))}
          onSave={async (apiKey) => {
            await saveKey.mutateAsync({ apiKey })
            await invalidate()
            toast.success(t("settingsGeneral.providersPanel.cursorConnected"))
          }}
        />
      )}
      {!cursor.cliInstalled && (
        <InstallSection target="cursor" name="Cursor CLI" recipes={cursor.installRecipes} manual={cursor.manualInstall} />
      )}
    </ProviderCard>
  )
}

// ── ACP agents (Kimi, custom) ─────────────────────────────────────────────

type AgentRef = "kimi" | `acp:${string}`

/** Connection check and the agent's own sign-in methods over ACP. */
function AgentAuthSection({ agent, name }: { agent: AgentRef; name: string }) {
  const t = useT()
  const probe = trpc.providerConnect.probeAgent.useMutation()
  const authenticate = trpc.providerConnect.authenticateAgent.useMutation()
  const startTerminal = trpc.providerConnect.startAgentTerminalLogin.useMutation()
  const terminal = useLoginSession({ onSuccess: () => void probe.mutate({ agent }) })
  const invalidate = useInvalidateProviders()
  const [lastMethod, setLastMethod] = useState<string | null>(null)
  const result = probe.data

  const runMethod = async (methodId: string, isTerminal: boolean) => {
    setLastMethod(methodId)
    if (isTerminal) {
      await terminal.start(() => startTerminal.mutateAsync({ agent, methodId }))
      return
    }
    const outcome = await authenticate.mutateAsync({ agent, methodId })
    if (outcome.ok) {
      toast.success(t("settingsGeneral.providersPanel.agentSignedIn", { name }))
      await invalidate()
      probe.mutate({ agent })
    } else {
      toast.error(outcome.error ?? t("settingsGeneral.providersPanel.signInFailed"))
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="secondary" className="gap-2" disabled={probe.isPending} onClick={() => probe.mutate({ agent })}>
          {probe.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {t("settingsGeneral.providersPanel.checkConnection")}
        </Button>
        {result && (
          <span className="text-meta text-muted-foreground">
            {!result.ok
              ? t("settingsGeneral.providersPanel.probeFailed")
              : result.authenticated === true
                ? `${t("settingsGeneral.providersPanel.probeWorking")}${result.agentName ? ` · ${result.agentName}${result.agentVersion ? ` ${result.agentVersion}` : ""}` : ""}`
                : result.authenticated === false
                  ? t("settingsGeneral.providersPanel.probeNeedsSignIn")
                  : t("settingsGeneral.providersPanel.probeStarted")}
          </span>
        )}
      </div>
      {probe.error && <p className="text-meta text-negative">{probe.error.message}</p>}
      {result?.error && <p className="text-meta text-negative break-words">{result.error}</p>}
      {result?.ok && result.authenticated === false && result.authMethods.length > 0 && !terminal.running && (
        <div className="space-y-2">
          <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.signInMethod")}</p>
          <div className="flex flex-wrap gap-2">
            {result.authMethods.map((method) => (
              <Button
                key={method.id}
                size="sm"
                disabled={authenticate.isPending}
                title={method.description ?? undefined}
                onClick={() => void runMethod(method.id, Boolean(method.terminal))}
              >
                {authenticate.isPending && lastMethod === method.id ? <Loader2 className="h-4 w-4 animate-spin" /> : method.name}
              </Button>
            ))}
          </div>
          {authenticate.isPending && <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.finishInBrowser")}</p>}
        </div>
      )}
      <LoginSessionPanel
        controller={terminal}
        runningHint={t("settingsGeneral.providersPanel.terminalRunning")}
        successText={t("settingsGeneral.providersPanel.signedIn")}
        onRetry={lastMethod ? () => void runMethod(lastMethod, true) : undefined}
      />
    </div>
  )
}

export function KimiCard({ overview, bare }: { overview: Overview; bare?: boolean }) {
  const t = useT()
  const kimi = overview.kimi
  const [keyDraft, setKeyDraft] = useState("")
  const keyFormId = useId()
  useSettingsFormDirty(`kimi-key-${keyFormId}`, Boolean(keyDraft.trim()))
  const [method, setMethod] = useState<"login" | "api-key">(kimi.apiKey ? "api-key" : "login")
  const login = useLoginSession({ onSuccess: () => toast.success(t("settingsGeneral.providersPanel.kimiConnected")) })
  const copy = useProviderCopy()
  const startLogin = trpc.providerConnect.startKimiLogin.useMutation()
  const saveKey = trpc.providerConnect.setKimiApiKey.useMutation()
  const clearKey = trpc.providerConnect.clearKimiApiKey.useMutation()
  const signOut = trpc.providerConnect.signOutKimi.useMutation()
  const invalidate = useInvalidateProviders()
  const [model, setModel] = useState(kimi.apiKey?.model ?? "")
  const [baseUrl, setBaseUrl] = useState(kimi.apiKey?.baseUrl ?? "")
  const [connectionSaving, setConnectionSaving] = useState(false)

  const formId = useId()
  const [kimiBaseline, setKimiBaseline] = useState(() => ({ model: kimi.apiKey?.model ?? "", baseUrl: kimi.apiKey?.baseUrl ?? "" }))
  const endpointChanged = baseUrl.trim() !== (kimi.apiKey?.baseUrl ?? "")
  const connectionDirty = baseUrl !== kimiBaseline.baseUrl || model !== kimiBaseline.model
  useEffect(() => {
    if (connectionDirty) return
    const next = { model: kimi.apiKey?.model ?? "", baseUrl: kimi.apiKey?.baseUrl ?? "" }
    setModel(next.model); setBaseUrl(next.baseUrl); setKimiBaseline(next)
  }, [kimi.apiKey?.model, kimi.apiKey?.baseUrl, connectionDirty])
  useSettingsFormDirty(`kimi-connection-${formId}`, connectionDirty)
  const signedIn = kimi.loggedIn || Boolean(kimi.apiKey)
  const tone: ProviderTone = login.running ? "busy" : kimi.available ? "ok" : signedIn || kimi.installed ? "warn" : "off"
  const statusText = login.running
    ? t("settingsGeneral.providersPanel.statusSigningIn")
    : kimi.available
      ? t("settingsGeneral.providersPanel.statusConnected")
      : !kimi.installed
        ? t("settingsGeneral.providersPanel.statusNeedsInstall")
        : t("settingsGeneral.providersPanel.statusNeedsSignIn")
  const viaText = kimi.apiKey ? t("settingsGeneral.providersPanel.viaMoonshotKey", { model: kimi.apiKey.model }) : kimi.loggedIn ? t("settingsGeneral.providersPanel.kimiAccount") : null
  const startKimi = () => void login.start(() => startLogin.mutateAsync())
  const saveConnection = async (apiKey?: string) => {
    if (connectionSaving || saveKey.isPending) return
    if (!apiKey && endpointChanged) throw new Error(t("settingsGeneral.providersPanel.kimiNewUrlNeedsKey"))
    setConnectionSaving(true)
    try {
      await saveKey.mutateAsync({ ...(apiKey ? { apiKey } : {}), model: model || undefined, baseUrl: baseUrl || undefined })
      await invalidate()
      const next = { model: model || kimi.apiKey?.model || kimi.defaults.model, baseUrl: baseUrl || kimi.apiKey?.baseUrl || kimi.defaults.baseUrl }
      setModel(next.model); setBaseUrl(next.baseUrl); setKimiBaseline(next)
      toast.success(apiKey ? t("settingsGeneral.providersPanel.moonshotKeySaved") : t("settingsGeneral.providersPanel.kimiModelSaved"))
    } finally { setConnectionSaving(false) }
  }

  return (
    <ProviderCard
      bare={bare}
      icon={<Moon className="h-5 w-5" />}
      iconClassName="bg-[#1A1A2E] text-white"
      title="Kimi"
      subtitle={viaText ?? t("settingsGeneral.providersPanel.kimiSubtitle")}
      tone={tone}
      statusText={statusText}
    >
      <fieldset disabled={connectionSaving || saveKey.isPending} aria-busy={connectionSaving || saveKey.isPending} className="space-y-3 min-w-0">
      {!kimi.installed && (
        <InstallSection target="kimi" name="Kimi Code CLI" recipes={kimi.installRecipes} manual={kimi.manualInstall} />
      )}

      {signedIn && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.signedInVia", { via: viaText })}</p>
          <div className="flex gap-1">
            {kimi.apiKey && (
              <DisconnectButton
                label={t("settingsGeneral.providersPanel.removeKey")}
                confirmText={t("settingsGeneral.providersPanel.moonshotRemoveKeyConfirm")}
                onConfirm={async () => {
                  await clearKey.mutateAsync()
                  await invalidate()
                }}
              />
            )}
            {kimi.loggedIn && !kimi.legacy && (
              <DisconnectButton
                label={t("settingsGeneral.providersPanel.signOut")}
                confirmText={copy.signOutKimi}
                onConfirm={async () => {
                  await signOut.mutateAsync()
                  await invalidate()
                }}
              />
            )}
          </div>
        </div>
      )}

      {kimi.installed && (
        <>
          <MethodTabs
            value={method}
            onChange={setMethod}
            options={[
              { id: "login", label: t("settingsGeneral.providersPanel.kimiAccount") },
              { id: "api-key", label: t("settingsGeneral.providersPanel.moonshotKey") },
            ]}
          />
          {method === "login" ? (
            <div className="space-y-2">
              {!login.session && (
                <>
                  <p className="text-meta text-muted-foreground">{copy.kimiLoginHint}</p>
                  <Button size="sm" onClick={startKimi} disabled={login.starting}>
                    {login.starting ? <Loader2 className="h-4 w-4 animate-spin" /> : kimi.loggedIn ? t("settingsGeneral.providersPanel.signInAgain") : t("settingsGeneral.providersPanel.kimiSignIn")}
                  </Button>
                </>
              )}
              <LoginSessionPanel
                controller={login}
                runningHint={copy.kimiRunningHint}
                successText={t("settingsGeneral.providersPanel.kimiConnected")}
                onRetry={startKimi}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <KeyField
                draft={{ value: keyDraft, setValue: setKeyDraft }}
                placeholder={kimi.apiKey ? t("settingsGeneral.providersPanel.newKeyPlaceholder") : "sk-…"}
                saving={connectionSaving || saveKey.isPending}
                hint={withLink(t("settingsGeneral.providersPanel.kimiKeyHint", { link: "\u0000" }), (
                  <a href="https://platform.moonshot.ai/console/api-keys" target="_blank" rel="noreferrer" className="text-primary hover:underline">
                    {t("settingsGeneral.providersPanel.moonshotPlatform")}
                  </a>
                ))}
                onSave={saveConnection}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  aria-label={t("settingsGeneral.providersPanel.kimiModelAria")}
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder={kimi.defaults.model}
                  className="h-8 font-mono text-meta"
                />
                <Input
                  aria-label={t("settingsGeneral.providersPanel.kimiBaseUrlAria")}
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder={kimi.defaults.baseUrl}
                  className="h-8 font-mono text-meta"
                />
              </div>
              {kimi.apiKey && endpointChanged && <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.kimiUrlChanged")}</p>}
              {kimi.apiKey && (model !== kimi.apiKey.model || baseUrl !== kimi.apiKey.baseUrl) && (model || baseUrl) && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saveKey.isPending || endpointChanged}
                  onClick={() => void saveConnection().catch(error => toast.error(errorText(error)))}
                >
                  {t("settingsGeneral.providersPanel.saveModel")}
                </Button>
              )}
            </div>
          )}
          {signedIn && <AgentAuthSection agent="kimi" name="Kimi" />}
        </>
      )}
      </fieldset>
    </ProviderCard>
  )
}

// ── OpenRouter ────────────────────────────────────────────────────────────

export function OpenRouterCard({ overview, bare }: { overview: Overview; bare?: boolean }) {
  const t = useT()
  const openRouter = overview.openRouter
  const saveCustomModel = trpc.providers.setCustomModel.useMutation()
  const clearCustomModel = trpc.providers.clearCustomModel.useMutation()
  const invalidate = useInvalidateProviders()
  const [model, setModel] = useState(openRouter.model ?? "")
  const [connectionSaving, setConnectionSaving] = useState(false)
  const [baselineModel, setBaselineModel] = useState(openRouter.model ?? "")
  const formId = useId()
  const modelDirty = model !== baselineModel
  useSettingsFormDirty(`openrouter-model-${formId}`, modelDirty)
  useEffect(() => {
    if (!modelDirty) { setModel(openRouter.model ?? ""); setBaselineModel(openRouter.model ?? "") }
  }, [openRouter.model, modelDirty])

  return (
    <ProviderCard
      bare={bare}
      icon={<OpenRouterIcon className="h-5 w-5" />}
      iconClassName="bg-[#6566F1] text-white"
      title="OpenRouter"
      subtitle={openRouter.connected ? t("settingsGeneral.providersPanel.openRouterModel", { model: openRouter.model }) : t("settingsGeneral.providersPanel.openRouterSubtitle")}
      tone={openRouter.connected ? "ok" : "off"}
      statusText={openRouter.connected ? t("settingsGeneral.providersPanel.statusConnected") : t("settingsGeneral.providersPanel.statusNotConnected")}
    >
      <fieldset disabled={connectionSaving || saveCustomModel.isPending || clearCustomModel.isPending} aria-busy={connectionSaving || saveCustomModel.isPending || clearCustomModel.isPending} className="space-y-3 min-w-0">
      {openRouter.connected && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.openRouterUsedBy")}</p>
          <DisconnectButton
            label={t("settingsGeneral.providersPanel.removeKey")}
            confirmText={t("settingsGeneral.providersPanel.openRouterRemoveKeyConfirm")}
            onConfirm={async () => {
              setConnectionSaving(true)
              try { await clearCustomModel.mutateAsync(); await invalidate() }
              finally { setConnectionSaving(false) }
            }}
          />
        </div>
      )}
      <Input
        aria-label={t("settingsGeneral.providersPanel.openRouterModelAria")}
        value={model}
        onChange={(event) => setModel(event.target.value)}
        placeholder={OPENROUTER_DEFAULT_MODEL}
        className="h-8 font-mono text-meta"
      />
      <KeyField
        placeholder={openRouter.connected ? t("settingsGeneral.providersPanel.newKeyPlaceholder") : "sk-or-…"}
        saving={connectionSaving || saveCustomModel.isPending}
        validate={(value) => (isValidOpenRouterKey(value) ? null : t("settingsGeneral.providersPanel.openRouterKeyInvalid"))}
        hint={withLink(t("settingsGeneral.providersPanel.openRouterKeyHint", { link: "\u0000" }), (
          <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer" className="text-primary hover:underline">
            openrouter.ai/keys
          </a>
        ))}
        onSave={async (token) => {
          setConnectionSaving(true)
          try {
            const savedModel = model.trim() || OPENROUTER_DEFAULT_MODEL
            await saveCustomModel.mutateAsync({ model: savedModel, baseUrl: OPENROUTER_BASE_URL, token })
            await invalidate()
            setModel(savedModel); setBaselineModel(savedModel)
            toast.success(t("settingsGeneral.providersPanel.openRouterConnected"))
          } finally { setConnectionSaving(false) }
        }}
      />
      <SharedSlotWarning overview={overview} keep="openrouter" />
      </fieldset>
    </ProviderCard>
  )
}

// ── Custom ACP agents ─────────────────────────────────────────────────────

export function CustomAgentCard({ agent, bare }: { agent: Overview["customAgents"][number]; bare?: boolean }) {
  const t = useT()
  const tone: ProviderTone = !agent.enabled ? "off" : agent.installed ? "ok" : "warn"
  return (
    <ProviderCard
      bare={bare}
      icon={<Bot className="h-5 w-5" />}
      title={agent.label}
      subtitle={[agent.command, ...agent.args].join(" ")}
      tone={tone}
      statusText={!agent.enabled ? t("settingsGeneral.providersPanel.statusOff") : agent.installed ? t("settingsGeneral.providersPanel.statusConnected") : t("settingsGeneral.providersPanel.statusNeedsInstall")}
      defaultOpen={false}
    >
      {!agent.enabled ? (
        <p className="text-meta text-muted-foreground">{t("settingsGeneral.providersPanel.enableAgentHint")}</p>
      ) : !agent.installed ? (
        <InstallSection
          target={agent.template ? `template:${agent.template}` : ""}
          name={agent.label}
          recipes={agent.installRecipes}
          manual={agent.manualInstall ?? t("settingsGeneral.providersPanel.manualInstall", { command: agent.command })}
        />
      ) : (
        <AgentAuthSection agent={agent.providerId} name={agent.label} />
      )}
    </ProviderCard>
  )
}

/**
 * Every provider in one list: status, sign-in, API keys, installs. Used by
 * the first-run screen and Settings → Providers.
 */
export function ProvidersPanel({ onManageAcpAgents, placeNote = true }: {
  onManageAcpAgents?: () => void
  /** Settings pages already name the place in the page heading. */
  placeNote?: boolean
}) {
  const t = useT()
  const overview = useProvidersOverview()
  const copy = useProviderCopy()
  const refresh = trpc.providerConnect.refresh.useMutation()
  const invalidate = useInvalidateProviders()

  if (overview.isLoading && !overview.data) {
    return (
      <div className="flex items-center gap-2 py-8 text-caption text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> {t("settingsGeneral.providersPanel.checking")}
      </div>
    )
  }
  if (!overview.data) {
    return (
      <div className="space-y-2 py-4">
        <p className="text-caption text-negative">{overview.error?.message ?? t("settingsGeneral.providersPanel.statusUnavailable")}</p>
        <Button size="sm" variant="secondary" onClick={() => void overview.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    )
  }

  const data = overview.data
  return (
    <div className="space-y-3 min-w-0">
      {overview.error && <div role="alert" className="space-y-1 rounded-lg border border-hairline-strong p-3 text-meta">
        <p className="break-words text-negative">{t("settingsGeneral.providersPanel.refreshFailed")} {overview.error.message}</p>
        <p className="text-muted-foreground">{t("settingsGeneral.providersPanel.staleData")}</p>
        <Button size="sm" variant="ghost" onClick={() => void overview.refetch()}>{t("common.retry")}</Button>
      </div>}
      {placeNote && <p className="text-meta text-muted-foreground">{copy.onServer ? t("settingsGeneral.providersPanel.placeNoteServer") : t("settingsGeneral.providersPanel.placeNoteMac")}</p>}
      <ClaudeCard overview={data} />
      <CodexCard overview={data} />
      <CursorCard overview={data} />
      <KimiCard overview={data} />
      <OpenRouterCard overview={data} />
      <OpenAICompatibleProviders />
      {data.customAgents.map((agent) => (
        <CustomAgentCard key={agent.id} agent={agent} />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {onManageAcpAgents ? (
          <Button size="sm" variant="ghost" className="gap-2 text-muted-foreground" onClick={onManageAcpAgents}>
            <Plus className="h-4 w-4" />
            {t("settingsGeneral.providersPanel.addAcp")}
          </Button>
        ) : (
          <span />
        )}
        <IconAction
          label={t("settingsGeneral.providersPanel.refreshStatuses")}
          disabled={refresh.isPending}
          onClick={async () => {
            await refresh.mutateAsync()
            await invalidate()
          }}
        >
          <RefreshCw className={refresh.isPending ? "animate-spin" : undefined} />
        </IconAction>
      </div>
    </div>
  )
}
