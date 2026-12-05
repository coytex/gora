// Procedures of the phone's API: settings and devices: who this phone is, sub-agent defaults, OpenAI-compatible endpoints, Mac access (area C: Настройки и расширения).
// Split out of api.ts (plan «Gora Mobile 2.0», stream 1): api.ts re-exports every part and composes `Procedures` and `MUTATIONS`.
import type { Model, ServerHealth, SubagentPolicy } from './types';
import type { MacActivity, MacStatus, StopResult } from '../mac';
import type { ModelCatalog, ModelsPatch, ModelsState } from '../models';

// ---------- MCP (areas C23–C25; S1 `mcp.overview`, S8 `mcp.tools`, the S1-less fallback reads claude/codex.getAllMcpConfig) ----------
export type McpEngine = 'claude' | 'codex';
/** `origin`: '__global__', a project path or 'plugin:<source>'. */
export interface McpServerRef { engine: McpEngine; origin: string; name: string }
export type McpStatus = 'connected' | 'pending' | 'disabled' | 'needs-auth' | 'failed' | 'unknown';
export interface McpServerInfo {
  ref: McpServerRef; source: 'global' | 'project' | 'plugin' | 'builtin'; projectName?: string | null; pluginName?: string | null;
  transport: 'stdio' | 'http'; command?: string | null; args?: string[]; url?: string | null; envNames?: string[]; authKind?: 'none' | 'oauth' | 'bearer';
  status: McpStatus; /** `session`: a live session says so, `probe`: a fresh check, `none`: nobody looked (shown as «Не проверен») */ statusSource?: 'session' | 'probe' | 'none';
  checkedAt?: number | string | null; statusDetail?: string | null; toolsCount?: number; /** only from the S1-less fallback, which already holds the tools */ tools?: McpToolInfo[]; readOnly?: boolean; awaitingApproval?: boolean;
  policy?: { scope: 'global' | 'projects'; projects: string[]; auth: 'shared' | 'per-project' };
  credentials?: Array<{ projectPath: string; oauth: boolean; expired?: boolean; keys: Record<string, string> }>;
}
export interface McpOverview { servers: McpServerInfo[]; pendingPluginApprovals?: Array<{ source: string; name: string }>; /** S1: the plugin servers the owner already allowed (C27 «Разрешены») */ approvedPluginServers?: Array<{ source: string; name: string }>; serverMeta?: { discoveredAt?: number | string | null } }
export interface McpToolInfo { name: string; description?: string | null }
/** The old servers' answer (claude.getAllMcpConfig / codex.getAllMcpConfig): groups of servers with live discovery; headers and env are masked, args are not. */
export interface LegacyMcpGroups { groups: Array<{ groupName: string; projectPath: string | null; mcpServers: Array<{ name: string; status: string; tools?: McpToolInfo[]; needsAuth?: boolean; error?: string; isApproved?: boolean; config?: Record<string, unknown> }> }>; error?: string }
export interface McpWriteInput {
  name: string; scope: 'global' | 'project'; projectPath?: string; transport: 'stdio' | 'http'; command?: string; args?: string[]; env?: Record<string, string>;
  url?: string; authType?: 'none' | 'oauth' | 'bearer'; bearerToken?: string;
}

// ---------- voice on the server (C38): keys never come back, only `keys{…: boolean}` ----------
export type VoiceKeyProvider = 'openai' | 'groq' | 'deepgram' | 'elevenlabs' | 'yandex' | 'yandexFolderId';
export type AsrEngineId = 'openai' | 'elevenlabs' | 'deepgram' | 'groq' | 'local';
export type TtsEngineId = 'elevenlabs' | 'yandex' | 'openai' | 'local' | 'emotive';
export interface VoiceServerSettings {
  asrEngine: 'auto' | AsrEngineId; ttsEngine: 'auto' | TtsEngineId; voice: string | null; speed: number; ttsInstructions: string | null;
  elevenLabsModel: 'eleven_flash_v2_5' | 'eleven_multilingual_v2' | 'eleven_turbo_v2_5';
  localUrl: string | null; localAsrModel: string | null; localTtsModel: string | null; emotiveUrl: string | null;
}
export interface VoiceServerView {
  settings: VoiceServerSettings; asr: Array<{ engine: AsrEngineId; configured: boolean }>; tts: Array<{ engine: TtsEngineId; configured: boolean }>;
  activeAsr: AsrEngineId | null; activeTts: TtsEngineId | null; keys: Record<VoiceKeyProvider, boolean>;
}
export interface VoiceCloneInfo { id: string; name: string; voice: string; createdAt?: number | string; durationSec?: number }
export interface VocabularyWire { id: string; term: string; aliases?: string[]; source: 'user' | 'dossier' | 'projects' | 'boards' | 'habits' }

// ---------- providers (C14/C15): without secrets ----------
export interface ProviderOverview {
  availability?: unknown;
  claude: { connected: boolean; via: 'subscription' | 'api-key' | 'custom-endpoint' | 'openrouter' | null; accountName: string | null; accountCount: number; hasSubscription?: boolean; customModel: { model: string; baseUrl: string } | null };
  cursor: { connected: boolean; cliInstalled: boolean; installRecipes?: InstallRecipe[]; manualInstall?: string | null };
  kimi: { installed: boolean; loggedIn: boolean; legacy?: boolean; available: boolean; apiKey: { model?: string | null; baseUrl?: string | null } | null; defaults?: { model?: string; baseUrl?: string }; installRecipes?: InstallRecipe[]; manualInstall?: string | null };
  openRouter: { connected: boolean; model: string | null };
  customAgents?: Array<{ id: string; name?: string; label?: string; template?: string | null; installRecipes?: InstallRecipe[]; manualInstall?: string | null }>;
  sharedCustomModelSlot?: 'openrouter' | 'anthropic-api-key' | 'custom-endpoint' | null;
}
export interface InstallRecipe { id: string; label: string; shell?: string; via?: string }
/** A sign-in / install session on the server (C16): the view never carries a credential; the phone opens the link itself. */
export type LoginSessionState = 'running' | 'success' | 'error' | 'cancelled';
export interface LoginSessionView { id: string; kind: string; providerKey: string; title: string; command?: string; state: LoginSessionState; output: string; urls: string[]; deviceCode: string | null; error: string | null; exitCode?: number | null; startedAt: number; finishedAt: number | null }
export interface AcpAuthMethod { id: string; name: string; description: string | null; terminal: unknown | null }
export interface AcpProbeResult { ok: boolean; authenticated: boolean | null; agentName: string | null; agentVersion: string | null; authMethods: AcpAuthMethod[]; models: Array<{ modelId: string; name: string }>; error: string | null; durationMs?: number }
/** `acpAgents.list`: environment variables come as NAMES only (`envKeys`), never as values. */
export interface AcpAgent { id: string; providerId: string; label: string; command: string; args: string[]; envKeys: string[]; model: string | null; template: string | null; enabled: boolean; installed: boolean; available: boolean; detail: string | null }
export interface AcpAgentInput { label: string; command: string; args: string[]; /** values replace the stored ones; omitted keeps them, null clears all */ env?: Record<string, string> | null; model?: string | null; template?: string | null; enabled: boolean }
export interface AcpTemplate { id: string; label: string; command: string; args: string[]; envKeys: string[]; install: string; note: string }
export type AcpToolVerdict = 'tools' | 'chat-only' | 'unknown';
export interface LimitWindow { id: string; label?: string; kind?: string; minutes?: number | null; usedPercent: number | null; resetsAt: number | null; scope?: string | null; exhausted?: boolean }
export interface ProviderLimits {
  key: string; family: string; label: string; account?: string | null; plan?: string | null; providerIds?: string[]; windows: LimitWindow[];
  credits?: { unit: 'usd' | 'cny' | 'credits'; remaining: number | null; limit: number | null; used: number | null; unlimited?: boolean } | null;
  updatedAt?: number | null; note?: 'no-data' | 'unsupported' | 'token-expired' | 'error' | 'local' | null; blockedUntil?: number | null;
  estimate?: { tokens5h: number; tokensDay: number; tokensWeek: number; costUsdWeek: number | null; runsWeek: number } | null;
}
export interface LimitsOverview { providers: ProviderLimits[]; at: number }
/** `system.status` (settings read): counts and sizes of the server process, never a name or a value. `mcp` and `servers` are null when this caller may not see them. */
export interface SystemStatus {
  at: number;
  memory: { heapUsed: number; heapLimit: number; rss: number };
  uptimeSec: number;
  runs: { active: number; subagents: number };
  terminals: number;
  mcp: { connected: string[]; total: number; checkedAt: number } | null;
  servers: { total: number; reachable: number; names: string[] } | null;
}
export type OpenAICompatibleEndpoint = { id: string; name: string; baseUrl?: string; models: string[]; defaultModel: string | null; enabled: boolean; hasApiKey: boolean };
export interface OpenAICompatibleSave { id?: string; name: string; baseUrl: string; apiKey?: string; models?: string[]; defaultModel?: string | null; enabled?: boolean }
export interface FileSkill { name: string; description: string; source: 'user' | 'project' | 'plugin'; pluginName?: string; path: string; content: string }
export interface FileCommand { name: string; description: string; argumentHint?: string; source: 'user' | 'project' | 'plugin'; pluginName?: string; path: string; content: string }
export type AgentModel = 'sonnet' | 'opus' | 'haiku' | 'inherit';
export interface FileAgent { name: string; description: string; prompt: string; tools?: string[]; disallowedTools?: string[]; model?: AgentModel; source: 'user' | 'project' | 'plugin'; pluginName?: string; path: string; builtin?: boolean }
export interface PluginInfo { name: string; version: string; description?: string; path?: string; source: string; marketplace: string; category?: string; homepage?: string; tags?: string[]; /** the values its MCP servers need: names and whether each is set, never a value (servers from 2026-11-27; absent on an older one) */ variables?: Array<{ name: string; set: boolean }>; isDisabled: boolean; components: { commands: Array<{ name: string; description?: string }>; skills: Array<{ name: string; description?: string }>; agents: Array<{ name: string; description?: string }>; mcpServers: string[] } }
/** One entry of the plugin catalog (`plugins.catalog`): the part of the desktop's `CatalogEntry` the phone reads. A recipe is never sent back: the server installs by id from its own allow-list. */
export type CatalogRecipe = { kind: 'claude-plugin'; marketplace: string; plugin: string } | { kind: 'skill'; repo: string; commit: string; path: string; name: string } | { kind: 'mcp'; name: string; transport: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; bearerTokenEnvVar?: string; env?: string[] };
export interface CatalogEntry {
  id: string; name: string; descriptionRu?: string; descriptionEn: string; repo: string; version?: string; commit: string; category: string; needsKey: boolean; homepage?: string; author?: string; license?: string;
  contents?: { skills: number; commands: number; agents: number; hooks: number; mcp: number; hooksUnsupported?: boolean; hooksSkipped?: number; mcpSkipped?: number; variables?: string[] };
  recipes: CatalogRecipe[];
}
export interface PluginCatalogItem { entry: CatalogEntry }
export interface PluginCatalogView { generatedAt: string; marketplaceCommit?: string; items: PluginCatalogItem[] }
export type CatalogState = 'absent' | 'installed' | 'outdated' | 'conflict' | 'installing' | 'removing' | 'error';
export interface CatalogStatusEntry { state: CatalogState; contents?: NonNullable<CatalogEntry['contents']>; missingVariables?: string[]; error?: { code: string; detail: string } }
/** Local models (`localModels.*`, settings area; start and stop are owner-only): the part of the server's `ModelView` the phone reads. */
export type LocalModelStatus = 'downloading' | 'verifying' | 'starting' | 'running' | 'stopped' | 'error';
export interface LocalProgress { phase: string; bytes: number; total: number; bytesPerSec: number; etaSec: number | null; file?: string }
export interface LocalModelView { id: string; name: string; repo: string; quant: string; sizeBytes: number; contextSize: number; status: LocalModelStatus; error: string | null; toolCalls: 'works' | 'fails' | 'unknown'; progress: LocalProgress | null }
export interface LocalInstalling { id: string; name: string; progress: LocalProgress | null }
export interface LocalResources { ramTotalBytes: number; ramAvailableBytes: number; diskFreeBytes: number; modelsDiskBytes: number }
export type InstallSkillResult = { status: 'installed'; name: string; description: string; path: string; files?: number } | { status: 'choose'; candidates: Array<{ name: string; description: string; path: string }> } | { status: 'exists'; name: string; path: string };
export type McpOAuthFlow = { status: 'pending' } | { status: 'success' } | { status: 'error'; error: string } | { status: 'unknown' };
export interface McpPolicyView { policy: { scope: 'global' | 'projects'; projects: string[]; auth: 'shared' | 'per-project' }; stored: boolean; credentials: Array<{ projectPath: string; oauth: boolean; expired?: boolean; keys: Record<string, string> }> }
export interface McpCredentialTarget { engine: McpEngine; origin: string; projectPath: string }
export interface ProviderStatus { providers: Record<string, { available: boolean; reason?: string | null }> }
export interface ClaudeAccount { id: string; email?: string | null; displayName?: string | null; connectedAt?: number | string | null; lastUsedAt?: number | string | null }
export type CodexIntegration = { state?: string; loggedIn?: boolean; account?: string | null } & Record<string, unknown>;

// ---------- Server and devices (areas C01–C09, C52–C54) ----------
export interface AccessDevice {
  id: string; label: string; platform?: string; createdAt?: number; lastSeenAt?: number | null; revokedAt?: number | null;
  role?: { preset: string; permissions?: { areas?: Record<string, 'none' | 'read' | 'full'>; fileScope?: string } };
  permissions?: { areas?: Record<string, 'none' | 'read' | 'full'>; fileScope?: string };
  current?: boolean; sessions?: Array<{ id: string; connectedAt?: number }>;
  /** older fields */ online?: boolean; connected?: boolean; revoked?: boolean; deviceId?: string;
}
export interface AuditEntry { id: string; at: number; actorDeviceId: string | null; action: string; targetKind: string; targetId: string; detail: Record<string, unknown> | null }
export interface AgentTokenRecord { id: string; name: string; scopes: string[]; createdBy?: string; createdAt: number; expiresAt: number | null; lastSeenAt: number | null; revokedAt: number | null }
export interface AccessOverview { devices?: AccessDevice[]; agentTokens?: AgentTokenRecord[]; audit?: AuditEntry[]; ownerCount?: number; sessionsAvailable?: boolean }
export interface ReleaseSummary { product: string; channel: string; version: string; build: number; size: number; publishedAt?: string | null; verified?: boolean; isLatest?: boolean; compatible?: boolean }
export interface ServerUpdates { channel: 'stable' | 'beta'; serverVersion?: string; hasKey?: boolean; releases: ReleaseSummary[] }

// ---------- secrets (the server vault): names, last four characters, scope and use; a value never comes back ----------
export type SecretScope = 'project' | 'global';
export interface SecretMeta { id: string; scope: SecretScope; projectId: string | null; name: string; last4: string; createdAt: number | string; updatedAt: number | string; lastUsedAt: number | string | null }
export interface SecretUsageRow { at: number | string; secretId: string; name: string; action: string; tool: string | null; chatId: string | null }

export interface SettingsProcedures {
  /** The secrets of a project plus the global ones; `includeAllProjects` lists every project's. Names and tails only. */
  'secrets.list': [{ projectId?: string; includeAllProjects?: boolean }, SecretMeta[]];
  /** Write-only: creates or replaces (same scope, project and name). The value is sent once and never returned. */
  'secrets.set': [{ name: string; value: string; scope: SecretScope; projectId?: string }, SecretMeta];
  'secrets.delete': [{ id: string }, { ok: true }];
  'secrets.usage': [{ id?: string; limit?: number }, SecretUsageRow[]];                                                                        // path → [input, output]
  /** `role` is SD1: the preset and the level of every area. A server without it leaves the phone assuming an owner until something is refused. */
  'runtime.whoami': [Record<string, never>, { identity: { kind: 'device'; deviceId: string }; role?: { preset: string; areas?: Record<string, 'none' | 'read' | 'full'> } } & ServerHealth];
  /** Devices with role, live sessions, tokens, the audit list (devices read). Older fields (`online`, `connected`) stay readable. */
  'runtime.access.overview': [{ auditLimit?: number }, AccessOverview];
  /** Every device ever paired, revoked ones included: the fallback when `runtime.access.overview` is missing. */
  'runtime.listDevices': [Record<string, never>, AccessDevice[]];
  'runtime.access.audit': [{ limit?: number }, AuditEntry[]];
  'runtime.access.rename': [{ deviceId: string; label: string }, unknown];
  'runtime.access.setRole': [{ deviceId: string; role: { preset: string; permissions?: { areas: Record<string, 'none' | 'read' | 'full'>; fileScope: string } } }, unknown];
  'runtime.access.disconnect': [{ deviceId: string }, { deviceId: string; closed: number; self: boolean }];
  'runtime.access.revokeDevice': [{ deviceId: string }, { deviceId: string; revoked: boolean; alreadyRevoked: boolean; self: boolean }];
  'runtime.agentTokens.list': [Record<string, never>, AgentTokenRecord[]];
  'runtime.agentTokens.scopes': [Record<string, never>, string[]];
  /** The token itself is in the answer once; the server keeps only its hash (owner only). */
  'runtime.agentTokens.create': [{ name: string; scopes?: string[]; ttlDays?: number }, { token: string } & AgentTokenRecord];
  'runtime.agentTokens.revoke': [{ tokenId: string }, unknown];
  'debug.getSystemInfo': [Record<string, never>, { version: string } & Record<string, unknown>];
  'updates.list': [Record<string, never>, ServerUpdates];
  'updates.channel': [Record<string, never>, { channel: 'stable' | 'beta'; channels?: string[] }];
  'updates.setChannel': [{ channel: 'stable' | 'beta' }, { channel: 'stable' | 'beta' }];
  'runtime.lockedAssistant.status': [Record<string, never>, { enabled?: boolean; issued?: boolean; active?: boolean } & Record<string, unknown>];
  'runtime.lockedAssistant.revoke': [Record<string, never>, { revoked: number }];
  'mcp.overview': [{ projectId?: string }, McpOverview];
  'mcp.tools': [{ ref: McpServerRef }, { tools: McpToolInfo[]; status?: McpStatus; checkedAt?: number | string | null; statusDetail?: string | null }];
  'claude.getAllMcpConfig': [Record<string, never>, LegacyMcpGroups];
  'codex.getAllMcpConfig': [Record<string, never>, LegacyMcpGroups];
  'claude.refreshMcpConfig': [Record<string, never>, unknown];
  'claude.addMcpServer': [McpWriteInput, unknown];
  'claude.updateMcpServer': [{ name: string; scope: 'global' | 'project'; projectPath?: string; newName?: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; authType?: 'none' | 'oauth' | 'bearer'; bearerToken?: string; disabled?: boolean }, unknown];
  'claude.removeMcpServer': [{ name: string; scope: 'global' | 'project'; projectPath?: string }, unknown];
  'codex.addMcpServer': [{ name: string; scope: 'global' | 'project'; transport: 'stdio' | 'http'; command?: string; args?: string[]; url?: string }, unknown];
  'codex.removeMcpServer': [{ name: string }, unknown];
  'codex.logoutMcpServer': [{ serverName: string; projectPath?: string }, unknown];
  'models.config': [Record<string, never>, ModelsState];
  'models.catalog': [{ refresh?: boolean }, ModelCatalog];
  'models.setConfig': [ModelsPatch & { baseRevision: number }, ModelsState];
  'providers.status': [Record<string, never>, ProviderStatus];
  'providers.setCodexApiKey': [{ apiKey: string }, ProviderStatus];
  'providers.clearCodexApiKey': [Record<string, never>, ProviderStatus];
  'providers.setCursorApiKey': [{ apiKey: string }, ProviderStatus];
  'providers.clearCursorApiKey': [Record<string, never>, ProviderStatus];
  'providers.setCustomModel': [{ model: string; baseUrl: string; token?: string }, ProviderStatus];
  'providers.clearCustomModel': [Record<string, never>, ProviderStatus];
  'providerConnect.overview': [Record<string, never>, ProviderOverview];
  'providerConnect.listClaudeAccounts': [Record<string, never>, ClaudeAccount[]];
  'providerConnect.activeClaudeAccount': [Record<string, never>, ClaudeAccount | null];
  'providerConnect.setActiveClaudeAccount': [{ accountId: string }, unknown];
  'providerConnect.renameClaudeAccount': [{ accountId: string; displayName: string }, unknown];
  'providerConnect.removeClaudeAccount': [{ accountId: string }, unknown];
  'providerConnect.disconnectClaude': [Record<string, never>, unknown];
  'providerConnect.codexIntegration': [Record<string, never>, CodexIntegration];
  'providerConnect.signOutCodex': [Record<string, never>, unknown];
  'providerConnect.signOutKimi': [Record<string, never>, unknown];
  'providerConnect.setKimiApiKey': [{ apiKey?: string; model?: string; baseUrl?: string }, unknown];
  'providerConnect.clearKimiApiKey': [Record<string, never>, unknown];
  'providerConnect.refresh': [Record<string, never>, unknown];
  'projectOrchestrator.concurrency': [Record<string, never>, { limit: number; default: number; min: number; max: number }];
  'projectOrchestrator.setConcurrency': [{ limit: number }, { limit: number }];
  'runs.askUserWait': [Record<string, never>, { mode: 'stop-6h' | 'stop-24h' | 'unlimited' | 'continue-6h' }];
  'runs.setAskUserWait': [{ mode: 'stop-6h' | 'stop-24h' | 'unlimited' | 'continue-6h' }, { mode: string }];
  'claudeSettings.getIncludeCoAuthoredBy': [Record<string, never>, boolean];
  'claudeSettings.setIncludeCoAuthoredBy': [{ enabled: boolean }, unknown];
  'skills.list': [{ cwd?: string }, FileSkill[]];
  'skills.create': [{ name: string; description: string; content: string; source: 'user' | 'project'; cwd?: string }, { name: string; path: string; source: string }];
  'skills.update': [{ path: string; name: string; description: string; content: string; cwd?: string }, { success: boolean }];
  'skills.delete': [{ path: string; cwd?: string }, { success: boolean }];
  'skills.installFromUrl': [{ url: string; name?: string; replace?: boolean }, InstallSkillResult];
  'superpowers.status': [Record<string, never>, { installed: boolean; path?: string; updatedAt: string | null }];
  'superpowers.update': [Record<string, never>, { success: boolean; action: 'cloned' | 'updated' | 'failed' | 'busy'; message: string }];
  'commands.list': [{ projectPath?: string }, FileCommand[]];
  'commands.getContent': [{ path: string; projectPath?: string }, string | { content: string }];
  'commands.create': [{ name: string; description: string; content: string; argumentHint?: string; source: 'user' | 'project'; projectPath?: string }, unknown];
  'commands.update': [{ path: string; name: string; description: string; content: string; argumentHint?: string; projectPath?: string }, unknown];
  'commands.delete': [{ path: string; projectPath?: string }, unknown];
  'agents.list': [{ cwd?: string }, FileAgent[]];
  'agents.get': [{ name: string; cwd?: string }, FileAgent | null];
  'agents.create': [{ name: string; description: string; prompt: string; tools?: string[]; disallowedTools?: string[]; model?: AgentModel; source: 'user' | 'project'; cwd?: string }, unknown];
  'agents.update': [{ originalName: string; name: string; description: string; prompt: string; tools?: string[]; disallowedTools?: string[]; model?: AgentModel; source: 'user' | 'project'; cwd?: string }, unknown];
  'agents.delete': [{ name: string; source: 'user' | 'project'; cwd?: string }, unknown];
  'plugins.list': [Record<string, never>, PluginInfo[]];
  'plugins.catalog': [Record<string, never>, PluginCatalogView];
  'plugins.catalogStatus': [Record<string, never>, Record<string, CatalogStatusEntry>];
  'plugins.catalogInstall': [{ id: string }, { started: boolean }];
  'plugins.catalogRemove': [{ id: string }, { started: boolean }];
  'plugins.setVariable': [{ source: string; name: string; value: string }, { ok: boolean }];
  'plugins.clearVariable': [{ source: string; name: string }, { ok: boolean }];
  'localModels.list': [{ target: 'server' | 'mac' }, { models: LocalModelView[]; manual?: unknown[] }];
  'localModels.installing': [Record<string, never>, LocalInstalling[]];
  'localModels.resources': [{ target: 'server' | 'mac' }, LocalResources];
  'localModels.start': [{ id: string }, { ok: true }];
  'localModels.stop': [{ id: string }, { ok: true }];
  'claudeSettings.getEnabledPlugins': [Record<string, never>, string[]];
  'claudeSettings.setPluginEnabled': [{ pluginSource: string; enabled: boolean }, unknown];
  'claudeSettings.approvePluginMcpServer': [{ identifier: string }, unknown];
  'claudeSettings.revokePluginMcpServer': [{ identifier: string }, unknown];
  'claudeSettings.revokeAllPluginMcpServers': [{ pluginSource: string }, unknown];
  'claude.beginMcpOAuth': [{ serverName: string; projectPath: string; credential?: McpCredentialTarget }, { success: true; authUrl: string; state: string } | { success: false; error: string }];
  'claude.completeMcpOAuth': [{ code: string; state: string }, { accepted: boolean }];
  'claude.getMcpOAuthFlow': [{ state: string }, McpOAuthFlow];
  'mcpPolicy.get': [{ ref: McpServerRef }, McpPolicyView];
  'mcpPolicy.setPolicy': [{ ref: McpServerRef; policy: McpPolicyView['policy'] }, McpPolicyView];
  'mcpPolicy.setProjectKeys': [{ ref: McpServerRef; projectPath: string; kind: 'headers' | 'env'; values: Record<string, string> }, McpPolicyView];
  'mcpPolicy.clearProjectCredential': [{ ref: McpServerRef; projectPath: string }, McpPolicyView];
  'providerConnect.startClaudeLogin': [Record<string, never>, LoginSessionView];
  'providerConnect.startCodexDeviceLogin': [Record<string, never>, LoginSessionView];
  'providerConnect.startKimiLogin': [Record<string, never>, LoginSessionView];
  'providerConnect.startAgentTerminalLogin': [{ agent: string; methodId: string }, LoginSessionView];
  'providerConnect.startInstall': [{ target: string; recipeId: string }, LoginSessionView];
  'providerConnect.getSession': [{ id: string }, LoginSessionView | null];
  'providerConnect.latestSession': [{ providerKey: string }, LoginSessionView | null];
  'providerConnect.sendInput': [{ id: string; text: string; submit?: boolean }, { sent: boolean }];
  'providerConnect.cancelSession': [{ id: string }, { cancelled: boolean }];
  'providerConnect.probeAgent': [{ agent: string }, AcpProbeResult];
  'providerConnect.authenticateAgent': [{ agent: string; methodId: string }, { ok: boolean; error?: string | null }];
  'acpAgents.list': [Record<string, never>, AcpAgent[]];
  'acpAgents.templates': [Record<string, never>, AcpTemplate[]];
  'acpAgents.capabilities': [Record<string, never>, Array<{ id: string; toolCalling: AcpToolVerdict }>];
  'acpAgents.create': [AcpAgentInput, AcpAgent];
  'acpAgents.update': [{ id: string; agent: AcpAgentInput }, AcpAgent];
  'acpAgents.delete': [{ id: string }, { deleted: boolean }];
  'limits.overview': [Record<string, never>, LimitsOverview];
  'limits.refresh': [Record<string, never>, LimitsOverview];
  'system.status': [Record<string, never>, SystemStatus];
  'openaiCompatible.save': [OpenAICompatibleSave, OpenAICompatibleEndpoint];
  'openaiCompatible.remove': [{ id: string }, { success: true }];
  // ---------- voice (C38, C39, C41; settings area) ----------
  'voice.settings': [Record<string, never>, VoiceServerView];
  'voice.updateSettings': [Partial<VoiceServerSettings>, VoiceServerView];
  'voice.setKey': [{ provider: VoiceKeyProvider; /** empty clears the key */ value: string }, VoiceServerView];
  'voice.clones.list': [Record<string, never>, VoiceCloneInfo[]];
  'voice.clones.rename': [{ id: string; name: string }, unknown];
  'voice.clones.delete': [{ id: string }, unknown];
  'voice.vocabulary.list': [Record<string, never>, VocabularyWire[] | null];
  'voice.vocabulary.add': [{ term: string; aliases?: string[] }, VocabularyWire];
  'voice.vocabulary.remove': [{ id: string }, unknown];
  'i18n.getLocale': [Record<string, never>, { locale: 'ru' | 'en' }];
  'i18n.setLocale': [{ locale: 'ru' | 'en' }, { locale: 'ru' | 'en' }];
  'subagents.catalog': [Record<string, never>, { providers: Array<{ id: string; label: string; available: boolean; stale: boolean; modelSource: string; models: Model[]; supportsProviderDefault?: boolean }> }];
  /** The helpers (sub-agents and background shells) that run now, for the number on the floating pill. Role: chats read. */
  'subagents.activeRuns': [Record<string, never>, Array<{ id: string; projectId?: string | null; taskId?: string | null; subChatId?: string | null; status?: string }>];
  'subagents.defaults': [Record<string, never>, SubagentPolicy | null];
  'subagents.saveDefaults': [{ expectedRevision: number; provider: string; model: string | null }, { ok: boolean; reason?: string; policy: SubagentPolicy }];
  'openaiCompatible.list': [Record<string, never>, OpenAICompatibleEndpoint[]];
  'openaiCompatible.models': [{ id: string }, { models: Model[]; source: string; warning?: string; unreachable?: boolean }];
  'runtime.revokeDevice': [{ deviceId: string }, unknown];
  // 2.0.0-beta.38 «Mac» (server mac-access, owner devices only). Turning access on stays on the Mac: nothing here grants it.
  'macExecutor.status': [{ deviceId?: string }, MacStatus];
  'macExecutor.activity': [{ limit?: number; before?: number; deviceId?: string }, { available: boolean; entries: MacActivity[] }];
  'macExecutor.stopAll': [{ deviceId?: string; source?: 'phone' | 'desktop' }, StopResult];
}
/** The mutations among settings procedures (queries are everything else). */
export const SETTINGS_MUTATIONS = [
  'plugins.catalogInstall','plugins.catalogRemove','plugins.setVariable','plugins.clearVariable','localModels.start','localModels.stop',
  'subagents.saveDefaults','runtime.revokeDevice','macExecutor.stopAll','runtime.access.rename','runtime.access.setRole','runtime.access.disconnect','runtime.access.revokeDevice','runtime.agentTokens.create','runtime.agentTokens.revoke','runtime.lockedAssistant.revoke','updates.setChannel',
  'claude.refreshMcpConfig','claude.addMcpServer','claude.updateMcpServer','claude.removeMcpServer','codex.addMcpServer','codex.removeMcpServer','codex.logoutMcpServer',
  'models.setConfig','providers.setCodexApiKey','providers.clearCodexApiKey','providers.setCursorApiKey','providers.clearCursorApiKey','providers.setCustomModel','providers.clearCustomModel',
  'providerConnect.setActiveClaudeAccount','providerConnect.renameClaudeAccount','providerConnect.removeClaudeAccount','providerConnect.disconnectClaude','providerConnect.signOutCodex','providerConnect.signOutKimi',
  'providerConnect.setKimiApiKey','providerConnect.clearKimiApiKey','providerConnect.refresh',
  'skills.create','skills.update','skills.delete','skills.installFromUrl','superpowers.update','commands.create','commands.update','commands.delete','agents.create','agents.update','agents.delete',
  'claudeSettings.setPluginEnabled','claudeSettings.approvePluginMcpServer','claudeSettings.revokePluginMcpServer','claudeSettings.revokeAllPluginMcpServers',
  'claude.beginMcpOAuth','claude.completeMcpOAuth','mcpPolicy.setPolicy','mcpPolicy.setProjectKeys','mcpPolicy.clearProjectCredential',
  'providerConnect.startClaudeLogin','providerConnect.startCodexDeviceLogin','providerConnect.startKimiLogin','providerConnect.startAgentTerminalLogin','providerConnect.startInstall','providerConnect.sendInput','providerConnect.cancelSession','providerConnect.probeAgent','providerConnect.authenticateAgent',
  'acpAgents.create','acpAgents.update','acpAgents.delete','limits.refresh','openaiCompatible.save','openaiCompatible.remove','projectOrchestrator.setConcurrency','runs.setAskUserWait','claudeSettings.setIncludeCoAuthoredBy','i18n.setLocale',
  'secrets.set','secrets.delete','voice.updateSettings','voice.setKey','voice.clones.rename','voice.clones.delete','voice.vocabulary.add','voice.vocabulary.remove',
] as const satisfies ReadonlyArray<keyof SettingsProcedures>;
