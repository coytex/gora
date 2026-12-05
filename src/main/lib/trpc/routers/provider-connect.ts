import { observable } from "@trpc/server/observable"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import * as pty from "node-pty"
import { z } from "zod"
import { isCustomAcpProviderId } from "../../../../shared/custom-acp"
import { isOpenRouterBaseUrl } from "../../../../shared/openrouter"
import { getBundledClaudeBinaryPath, getClaudeShellEnvironment } from "../../claude/env"
import {
  countClaudeAccounts,
  disconnectActiveClaudeAccount,
  getActiveClaudeAccount,
  listClaudeAccounts,
  removeClaudeAccount,
  renameClaudeAccount,
  setActiveClaudeAccount,
  storeClaudeOAuthToken,
} from "../../claude/accounts"
import { CODEX_STATUS_TIMEOUT_MS, normalizeCodexIntegrationState, runCodexCli } from "../../codex-cli"
import { listCustomAcpAgents, resolveCustomAcpAgent } from "../../custom-acp-agents"
import { DEMO_CLAUDE_ACCOUNT_NAME, demoBlocked, isDemoMode } from "../../demo"
import { buildExtendedPath } from "../../platform"
import {
  authenticateAcpAgent,
  probeAcpAgent,
  type AcpLaunch,
} from "../../provider-connect/acp-probe"
import { claudeSetupTokenSessionOptions } from "../../provider-connect/claude-login"
import { codexDeviceLoginSessionOptions } from "../../provider-connect/codex-device-login"
import { findCommandPath } from "../../provider-connect/command-path"
import {
  detectInstallTools,
  getInstallRecipes,
  manualInstallHint,
  shellCommandFor,
  type InstallTarget,
} from "../../provider-connect/install"
import { detectKimiCliState, kimiApiKeyEnv, signOutKimiCli } from "../../provider-connect/kimi"
import {
  LoginSessionManager,
  lastMeaningfulLine,
  type LoginSessionView,
} from "../../provider-connect/login-sessions"
import { getProviderAvailability } from "../../provider-availability"
import {
  getProviderCredentialService,
  KIMI_DEFAULT_BASE_URL,
  KIMI_DEFAULT_MODEL,
} from "../../provider-credentials"
import { clearCursorRuntimeProbeCache } from "../../provider-runtime"
import { getRuntime } from "../../../runtime"
import { publicProcedure, router, splitProcedure } from "../index"
import { clearClaudeCaches } from "./claude"
import {
  getCodexIntegrationSnapshot,
  invalidateCodexIntegrationCache,
  resolveBundledCodexCliPath,
} from "./codex"

/**
 * Settings → Providers / onboarding: the one API for connecting a provider.
 * Every sign-in, account switch, API key, install, status check and sign-out
 * happens here. CLIs that need an interactive login run in a hidden
 * pseudo-terminal managed by LoginSessionManager; Claude accounts live in the
 * account store (lib/claude/accounts.ts).
 */

const ANTHROPIC_BASE_URL = "https://api.anthropic.com"

/** Demo mode: CLI sign-in, install, probe and sign-out never touch the machine's real CLI logins. */
function refuseInDemo(what: string): void {
  if (isDemoMode()) demoBlocked(what)
}

const sessions = new LoginSessionManager({
  spawn: (command, args, options) => {
    refuseInDemo("Provider sign-in")
    return pty.spawn(command, args, {
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: options.env,
    })
  },
  openExternal: (url) => getRuntime().native.openExternal(url),
})

function runtimeEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value
  }
  try {
    Object.assign(env, getClaudeShellEnvironment())
  } catch {
    // Shell env is best effort; PATH is extended below.
  }
  env.PATH = buildExtendedPath(env.PATH)
  env.TERM = "xterm-256color"
  env.COLORTERM = "truecolor"
  delete env.ELECTRON_RUN_AS_NODE
  // Launched from inside a Claude Code session: the CLIs refuse to nest.
  for (const key of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT"]) delete env[key]
  return { ...env, ...extra }
}

function notifyChanged(): void {
  getProviderCredentialService().notifyExternalChange()
}

function resolveClaudeBinary(): { path: string; kind: "bundled" | "system" } | null {
  try {
    const bundled = getBundledClaudeBinaryPath()
    if (bundled && existsSync(bundled)) return { path: bundled, kind: "bundled" }
  } catch {
    // Not available in this build.
  }
  const system = findCommandPath("claude", buildExtendedPath(process.env.PATH))
  return system ? { path: system, kind: "system" } : null
}

function activeClaudeAccount(): { name: string | null; count: number } {
  try {
    return { name: getActiveClaudeAccount()?.displayName ?? null, count: countClaudeAccounts() }
  } catch {
    return { name: null, count: 0 }
  }
}

/** Account changes invalidate cached Claude SDK state so the next turn uses the right token. */
function claudeAccountsChanged(): void {
  clearClaudeCaches()
  notifyChanged()
}

type AgentRef = "kimi" | `acp:${string}`
const agentRefSchema = z.custom<AgentRef>(
  (value) => value === "kimi" || isCustomAcpProviderId(value),
  { message: "Unknown agent" },
)

async function resolveAgentLaunch(agent: AgentRef): Promise<AcpLaunch> {
  if (agent === "kimi") {
    const env = runtimeEnv()
    const state = detectKimiCliState(env)
    if (!state.binaryPath) throw new Error("Kimi Code CLI is not installed.")
    const secrets = await getProviderCredentialService().getSecrets()
    return {
      command: state.binaryPath,
      args: ["acp"],
      env: { ...env, ...kimiApiKeyEnv(secrets.kimi) },
    }
  }
  const resolved = resolveCustomAcpAgent(agent)
  const env = runtimeEnv(resolved.env)
  return {
    command: findCommandPath(resolved.command, env.PATH) ?? resolved.command,
    args: resolved.args,
    env,
  }
}

function installTarget(input: string): InstallTarget {
  if (input === "kimi" || input === "cursor" || /^template:[a-z0-9-]+$/.test(input)) {
    return input as InstallTarget
  }
  throw new Error("Unknown install target")
}

/** Everything the Providers page needs: also the source of `providers.list`. */
export async function buildProvidersOverview() {
  const env = runtimeEnv()
  const [availability, secrets] = await Promise.all([
    getProviderAvailability(),
    getProviderCredentialService().getSecrets(),
  ])
  const tools = detectInstallTools(env.PATH)
  const claudeBinary = resolveClaudeBinary()
  const custom = secrets.customModel
  // Demo mode: a signed-in Claude subscription and Kimi CLI, no Cursor CLI —
  // never the machine's real CLI state.
  const demo = isDemoMode()
  const storedAccount = activeClaudeAccount()
  const account = demo
    ? { name: storedAccount.name ?? DEMO_CLAUDE_ACCOUNT_NAME, count: Math.max(1, storedAccount.count) }
    : storedAccount
  const kimi = demo ? { installed: true, loggedIn: true, legacy: false } : detectKimiCliState(env)
  const cursorCli = demo
    ? null
    : findCommandPath("cursor-agent", env.PATH) ?? findCommandPath("agent", env.PATH)

  const claudeVia =
    custom?.baseUrl === ANTHROPIC_BASE_URL
      ? ("api-key" as const)
      : custom && !isOpenRouterBaseUrl(custom.baseUrl)
        ? ("custom-endpoint" as const)
        : custom
          ? ("openrouter" as const)
          : account.count > 0 && availability.providers["claude-code"].available
            ? ("subscription" as const)
            : null

  return {
    availability,
    claude: {
      connected: availability.providers["claude-code"].available,
      via: claudeVia,
      accountName: account.name,
      accountCount: account.count,
      endpointBaseUrl: custom?.baseUrl ?? null,
      hasSubscription: account.count > 0,
      loginBinary: claudeBinary?.kind ?? null,
      customModel:
        custom && !isOpenRouterBaseUrl(custom.baseUrl)
          ? { model: custom.model, baseUrl: custom.baseUrl }
          : null,
    },
    cursor: {
      connected: availability.providers.cursor.available,
      cliInstalled: Boolean(cursorCli),
      installRecipes: getInstallRecipes("cursor", tools),
      manualInstall: manualInstallHint("cursor"),
    },
    kimi: {
      installed: kimi.installed,
      loggedIn: kimi.loggedIn,
      legacy: kimi.legacy,
      available: availability.providers.kimi.available,
      apiKey: secrets.kimi ? { model: secrets.kimi.model, baseUrl: secrets.kimi.baseUrl } : null,
      defaults: { model: KIMI_DEFAULT_MODEL, baseUrl: KIMI_DEFAULT_BASE_URL },
      installRecipes: getInstallRecipes("kimi", tools),
      manualInstall: manualInstallHint("kimi"),
    },
    openRouter: {
      connected: isOpenRouterBaseUrl(custom?.baseUrl),
      model: isOpenRouterBaseUrl(custom?.baseUrl) ? custom?.model ?? null : null,
    },
    customAgents: listCustomAcpAgents().map((agent) => {
      const target = agent.template ? (`template:${agent.template}` as InstallTarget) : null
      return {
        ...agent,
        installRecipes: target ? getInstallRecipes(target, tools) : [],
        manualInstall: target ? manualInstallHint(target) : null,
      }
    }),
    sharedCustomModelSlot: custom
      ? isOpenRouterBaseUrl(custom.baseUrl)
        ? ("openrouter" as const)
        : custom.baseUrl === ANTHROPIC_BASE_URL
          ? ("anthropic-api-key" as const)
          : ("custom-endpoint" as const)
      : null,
  }
}

export const providerConnectRouter = router({
  /** Everything the Providers page needs in one round trip. */
  overview: publicProcedure.query(() => buildProvidersOverview()),

  // ── Claude accounts (the account store) ───────────────────────────────

  listClaudeAccounts: publicProcedure.query(() => listClaudeAccounts()),

  /** Null when no Claude subscription account is connected. */
  activeClaudeAccount: publicProcedure.query(() => getActiveClaudeAccount()),

  setActiveClaudeAccount: publicProcedure
    .input(z.object({ accountId: z.string().min(1).max(200) }))
    .mutation(({ input }) => {
      setActiveClaudeAccount(input.accountId)
      claudeAccountsChanged()
      return { success: true }
    }),

  renameClaudeAccount: publicProcedure
    .input(z.object({ accountId: z.string().min(1).max(200), displayName: z.string().min(1).max(200) }))
    .mutation(({ input }) => {
      renameClaudeAccount(input.accountId, input.displayName)
      notifyChanged()
      return { success: true }
    }),

  removeClaudeAccount: publicProcedure
    .input(z.object({ accountId: z.string().min(1).max(200) }))
    .mutation(({ input }) => {
      removeClaudeAccount(input.accountId)
      claudeAccountsChanged()
      return { success: true }
    }),

  /** Disconnect the active Claude account (another connected account, if any, becomes active). */
  disconnectClaude: publicProcedure.mutation(() => {
    const removed = disconnectActiveClaudeAccount()
    claudeAccountsChanged()
    return { success: true, removed }
  }),

  // ── Codex status / sign-out ───────────────────────────────────────────

  codexIntegration: publicProcedure.query(() => getCodexIntegrationSnapshot()),

  signOutCodex: publicProcedure.mutation(async () => {
    refuseInDemo("Codex sign-out")
    invalidateCodexIntegrationCache()
    const logoutResult = await runCodexCli(["logout"], { timeoutMs: 15_000 })
    const statusResult = await runCodexCli(["login", "status"], { timeoutMs: CODEX_STATUS_TIMEOUT_MS })
    invalidateCodexIntegrationCache()
    notifyChanged()
    const statusOutput = [statusResult.stdout, statusResult.stderr].filter((chunk) => chunk.trim().length > 0).join("\n").trim()
    const state = normalizeCodexIntegrationState(statusOutput)
    if (state === "connected_chatgpt" || state === "connected_api_key") {
      throw new Error("Failed to log out from Codex. Please try again.")
    }
    const logoutOutput = [logoutResult.stdout, logoutResult.stderr].filter((chunk) => chunk.trim().length > 0).join("\n").trim()
    return { success: true, state, isConnected: false, logoutExitCode: logoutResult.exitCode, logoutOutput, statusOutput }
  }),

  // ── Sign-in sessions ──────────────────────────────────────────────────

  startClaudeLogin: publicProcedure.mutation((): LoginSessionView => {
    refuseInDemo("Claude sign-in")
    const binary = resolveClaudeBinary()
    if (!binary) {
      throw new Error("Claude Code is not available in this build. Use an Anthropic API key instead.")
    }
    // The token is stored where this procedure runs (the server, in server
    // mode); the session view the device polls never contains it.
    return sessions.start(
      claudeSetupTokenSessionOptions({
        command: binary.path,
        env: runtimeEnv(),
        cwd: homedir(),
        store: (token) => {
          storeClaudeOAuthToken(token, { displayName: "Claude subscription" })
        },
        onSuccess: claudeAccountsChanged,
      }),
    )
  }),

  /**
   * ChatGPT sign-in through `codex login --device-auth`, the one Codex login
   * flow: the browser flow of plain `codex login` redirects to a loopback port
   * of the machine running the CLI, which the device cannot reach when that
   * machine is the server, so both runtimes use device auth.
   */
  startCodexDeviceLogin: publicProcedure.mutation((): LoginSessionView => {
    refuseInDemo("Codex sign-in")
    const command = resolveBundledCodexCliPath()
    const checkLoggedIn = async () => {
      invalidateCodexIntegrationCache()
      const snapshot = await getCodexIntegrationSnapshot()
      return snapshot.state === "connected_chatgpt"
    }
    return sessions.start(
      codexDeviceLoginSessionOptions({
        command,
        env: runtimeEnv(),
        cwd: homedir(),
        checkLoggedIn,
        onSuccess: () => {
          invalidateCodexIntegrationCache()
          notifyChanged()
        },
      }),
    )
  }),

  startKimiLogin: publicProcedure.mutation((): LoginSessionView => {
    refuseInDemo("Kimi sign-in")
    const env = runtimeEnv()
    const state = detectKimiCliState(env)
    if (!state.binaryPath) throw new Error("Install Kimi Code CLI first.")
    return sessions.start({
      kind: "kimi-login",
      providerKey: "kimi",
      title: "Sign in to Kimi",
      command: state.binaryPath,
      args: ["login"],
      env,
      cwd: homedir(),
      timeoutMs: 15 * 60_000,
      onExit: (exitCode, { text }) => {
        if (exitCode === 0) return null
        if (/no such command|unknown command|unrecognized|invalid choice/i.test(text)) {
          return "This Kimi CLI is the legacy version without `kimi login`. Reinstall Kimi Code CLI, then try again."
        }
        return lastMeaningfulLine(text) ?? `Kimi sign-in ended (code ${exitCode}).`
      },
      onSuccess: notifyChanged,
    })
  }),

  /** Runs an agent's own terminal login (ACP terminal-auth) in-app. */
  startAgentTerminalLogin: publicProcedure
    .input(z.object({ agent: agentRefSchema, methodId: z.string().min(1).max(200) }))
    .mutation(async ({ input }): Promise<LoginSessionView> => {
      refuseInDemo("Agent sign-in")
      const launch = await resolveAgentLaunch(input.agent)
      const probe = await probeAcpAgent(launch, { checkSession: false })
      if (!probe.ok) throw new Error(probe.error ?? "The agent did not start.")
      const method = probe.authMethods.find((m) => m.id === input.methodId)
      if (!method?.terminal) throw new Error("This sign-in method does not use a terminal.")
      const command = findCommandPath(method.terminal.command, launch.env.PATH) ?? method.terminal.command
      return sessions.start({
        kind: "agent-terminal-login",
        providerKey: input.agent,
        title: method.name,
        command,
        args: method.terminal.args,
        env: { ...launch.env, ...method.terminal.env },
        cwd: homedir(),
        timeoutMs: 15 * 60_000,
        onSuccess: notifyChanged,
      })
    }),

  startInstall: publicProcedure
    .input(z.object({ target: z.string().max(80), recipeId: z.string().max(80) }))
    .mutation(({ input }): LoginSessionView => {
      refuseInDemo("Installing agents")
      const target = installTarget(input.target)
      const env = runtimeEnv()
      const recipe = getInstallRecipes(target, detectInstallTools(env.PATH)).find(
        (r) => r.id === input.recipeId,
      )
      if (!recipe) throw new Error("This install option is not available on this computer.")
      const { command, args } = shellCommandFor(recipe)
      return sessions.start({
        kind: "install",
        providerKey: `install:${target}`,
        title: `Installing with ${recipe.label}`,
        command,
        args,
        env,
        cwd: homedir(),
        timeoutMs: 20 * 60_000,
        onSuccess: () => {
          if (target === "cursor") clearCursorRuntimeProbeCache()
          notifyChanged()
        },
      })
    }),

  getSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ input }) => sessions.get(input.id)),

  latestSession: publicProcedure
    .input(z.object({ providerKey: z.string().max(120) }))
    .query(({ input }) => sessions.latestFor(input.providerKey)),

  onSession: publicProcedure.subscription(() =>
    observable<LoginSessionView>((emit) => sessions.subscribe((view) => emit.next(view))),
  ),

  sendInput: publicProcedure
    .input(z.object({ id: z.string(), text: z.string().max(4_000), submit: z.boolean().default(true) }))
    .mutation(({ input }) => ({ sent: sessions.sendInput(input.id, input.text, input.submit) })),

  cancelSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => ({ cancelled: sessions.cancel(input.id) })),

  /**
   * Local half. In server mode this is a split procedure: the desktop half
   * (src/main/server-connection/split/provider-login.ts) reads the session
   * from the server and opens the URL on the Mac.
   */
  openUrl: splitProcedure
    .input(z.object({ id: z.string(), index: z.number().int().min(0).max(7).default(0) }))
    .mutation(async ({ input }) => {
      // Only URLs the session itself printed can be opened through here.
      const url = sessions.get(input.id)?.urls[input.index]
      if (!url) throw new Error("No sign-in link yet.")
      await getRuntime().native.openExternal(url)
      return { opened: true }
    }),

  // ── ACP agents (Kimi, custom) ─────────────────────────────────────────

  probeAgent: publicProcedure
    .input(z.object({ agent: agentRefSchema }))
    .mutation(async ({ input }) => {
      refuseInDemo("Agent checks")
      const launch = await resolveAgentLaunch(input.agent)
      return probeAcpAgent(launch)
    }),

  authenticateAgent: publicProcedure
    .input(z.object({ agent: agentRefSchema, methodId: z.string().min(1).max(200) }))
    .mutation(async ({ input }) => {
      refuseInDemo("Agent sign-in")
      const launch = await resolveAgentLaunch(input.agent)
      const result = await authenticateAcpAgent(launch, input.methodId)
      if (result.ok) notifyChanged()
      return result
    }),

  // ── Kimi credentials ──────────────────────────────────────────────────

  setKimiApiKey: publicProcedure
    .input(
      z.object({
        apiKey: z.string().max(8_000).optional(),
        model: z.string().max(300).optional(),
        baseUrl: z.string().max(2_000).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      await getProviderCredentialService().setKimiApiKey(input)
      return { ok: true }
    }),

  clearKimiApiKey: publicProcedure.mutation(async () => {
    await getProviderCredentialService().clearKimiApiKey()
    return { ok: true }
  }),

  signOutKimi: publicProcedure.mutation(() => {
    refuseInDemo("Kimi sign-out")
    const result = signOutKimiCli(runtimeEnv())
    notifyChanged()
    return result
  }),

  /** Re-read CLI logins after the user signed in outside the app. */
  refresh: publicProcedure.mutation(() => {
    clearCursorRuntimeProbeCache()
    notifyChanged()
    return { ok: true }
  }),
})

/**
 * Runs a registry agent's own login (acp-agents/specs.ts, `loginArgs`) in the one login-session manager, so the
 * Settings card shows its terminal output and sign-in links like every other provider login. `env` carries the agent's
 * stored values; `onSuccess` runs after the process ended well (the caller re-checks the agent, then everything is refreshed).
 */
export function startAcpSpecLoginSession(input: {
  providerKey: string
  title: string
  command: string
  args: string[]
  env: Record<string, string>
  onSuccess: () => Promise<void> | void
}): LoginSessionView {
  refuseInDemo("Agent sign-in")
  return sessions.start({
    kind: "agent-terminal-login",
    providerKey: input.providerKey,
    title: input.title,
    command: input.command,
    args: input.args,
    env: runtimeEnv(input.env),
    cwd: homedir(),
    timeoutMs: 15 * 60_000,
    onSuccess: async () => {
      try { await input.onSuccess() } finally { notifyChanged() }
    },
  })
}

export function cancelProviderLoginSessions(): void {
  sessions.cancelAll()
}
