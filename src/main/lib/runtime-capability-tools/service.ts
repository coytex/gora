import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { privateDisclosureExecutionAdmitted } from '../runs/private-tool-results';
import { ExecutorDelegationSigner, macAccessInputSchema, type MacAccessInput } from '../../../server/mac-executor/delegation-signer';
import type { ExecutorEndpoint } from '../../../server/mac-executor/endpoint';
import { summarizeMacOperation } from '../../../server/mac-executor/activity-log';
import { requestMacAccess, runMacCommand } from '../../../server/mac-executor/tool';
import type { ExecutorCommandInput } from '../../../server/mac-executor/client';
import type { LedgerGrant } from '../../../server/mac-executor/ledger';
import type { VaultDisclosureService } from '../../../server/vault-disclosure/service';
import { disclosureIdSchema, disclosureReadSchema, disclosureRequestInputSchema, sameCapabilityRun, type TrustedCapabilityRun } from '../../../shared/vault-disclosure';
import { canonicalJson, fileRootsSchema, identifierSchema, isStandingGrant, macOperationSchema, scopeSchema, scopesForOperation, scopesSchema, uiTargetsSchema, type FileRoot, type Grant, type Scope } from '../../../shared/executor-protocol';
import type { AccessDecision, CommandResult } from '../../../shared/executor-protocol/wire';
import { executorScopeShort, executorStandingScopeShort } from '../../../shared/executor-protocol/local-api';
import { isOpenAICompatibleProviderId } from '../../../shared/openai-compatible';
import { isPreviewErrorCode, type PreviewExecArgs, type PreviewExecOutcome } from '../../../shared/executor-protocol/preview';
import { isIosErrorCode, type IosExecArgs, type IosExecOutcome } from '../../../shared/executor-protocol/ios';
import { MAC_OPERATIONS_GUIDE } from './mac-guide';
import { tm } from '../i18n';
export interface CapabilityToolContext {
    parent: {
        runId: string;
        subChatId: string;
        chatId: string;
    };
    provider: string;
    signal?: AbortSignal;
}
/** One image the tool adapters turn into a model image block (MCP/ACP/AI SDK). */
export interface CapabilityToolImage {
    type: 'image';
    data: string;
    mimeType: 'image/jpeg' | 'image/png';
}
export const CAPABILITY_IMAGES_KEY = 'images';
const MAC_ERROR_KEYS: Record<string, string> = {
    MAC_DISCONNECTED: 'macDisconnected', SELECT_CONNECTED_MAC: 'selectMac', GRANT_CONTEXT_MISMATCH: 'contextMismatch', GRANT_CONTEXT_CHANGED: 'contextChanged',
    DELEGATION_REQUIRED: 'delegationRequired', DELEGATION_CONTEXT_MISMATCH: 'delegationMismatch',
};
/** Codes the Mac answers a command with when its grant is gone: the result carries the same sentence as the thrown errors. */
const REJECTION_HINT_KEYS: Record<string, string> = { GRANT_REVOKED: 'revoked', GRANT_EXPIRED: 'expired', GRANT_COMPLETED: 'completed', GRANT_SUSPENDED: 'suspended', NO_GRANT: 'noGrant' };
/** The persistence rule the Mac reports with a refusal, in the key of its sentence. */
const PERSISTENCE_RULE_KEYS: Record<string, string> = {
    'launch-service': 'launchService', 'launch-directory': 'launchDirectory', cron: 'cron', 'login-item': 'loginItem', 'detached-job': 'detachedJob',
    'scheduled-job': 'scheduledJob', 'terminal-session': 'terminalSession', 'ssh-background': 'sshBackground', 'daemon-keepalive': 'daemonKeepalive', 'inspection-limit': 'inspectionLimit',
};
/** Why Gora stopped a command itself, in the key of its sentence. */
const STOP_REASON_KEYS: Record<string, string> = { 'time-limit': 'timeLimit', 'run-cancelled': 'runCancelled', 'access-ended': 'accessEnded' };
/** One sentence for the agent when the Mac refused a command by policy or Gora stopped it: never a bare code or a bare SIGTERM. */
function commandNotice(result: CommandResult): string | undefined {
    const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data as Record<string, unknown> : undefined;
    if (result.outcome !== 'success' && result.code === 'PERSISTENCE_REJECTED') {
        const rule = typeof data?.rule === 'string' ? PERSISTENCE_RULE_KEYS[data.rule] : undefined;
        return tm(`srvMisc.capabilityTools.errors.persistence.${rule ?? 'generic'}`);
    }
    const stop = typeof data?.stopReason === 'string' ? STOP_REASON_KEYS[data.stopReason] : undefined;
    if (!stop)
        return undefined;
    const limitMs = typeof data?.limitMs === 'number' ? data.limitMs : 0;
    return tm(`srvMisc.capabilityTools.errors.${stop}`, { minutes: String(Math.max(1, Math.round(limitMs / 60_000))) });
}
/** A Mac tool error: the stable code first (`CODE` or `CODE/REASON`, which the chat card and callers match on), then
 * one sentence in the owner's language that tells the agent what happened and what to do next. */
export function macToolError(code: string, reason?: string, key = MAC_ERROR_KEYS[code]): Error {
    return new Error(`${code}${reason ? `/${reason}` : ''}${key ? `: ${tm(`srvMisc.capabilityTools.errors.${key}`)}` : ''}`);
}
/** NO_ACTIVE_GRANT with the reason the ledger knows: the owner's «Стоп», the deadline, the end of the task, a lost Mac. */
export function noActiveGrant(entry?: Pick<LedgerGrant, 'state' | 'endReason'>): Error {
    if (entry?.state === 'suspended')
        return macToolError('NO_ACTIVE_GRANT', 'SUSPENDED', 'suspended');
    const reason = entry?.state === 'ended' ? entry.endReason : undefined;
    if (!reason)
        return macToolError('NO_ACTIVE_GRANT', undefined, 'noGrant');
    return macToolError('NO_ACTIVE_GRANT', reason, reason === 'REVOKED' ? 'revoked' : reason === 'EXPIRED' ? 'expired' : reason === 'COMPLETED' ? 'completed' : 'disconnected');
}
const requestSchema = macAccessInputSchema.extend({ deviceId: identifierSchema.optional() }).strict();
const commandSchema = z.object({
    grantId: identifierSchema.describe('grantId from mac_status or mac_request_access.'),
    delegationId: identifierSchema.optional().describe('Only for a child run that received mac_delegate.'),
    scope: scopeSchema.optional().describe('Usually omit: the narrowest granted scope for the operation is used.'),
    command: macOperationSchema.describe('One typed operation: {op, args}. See the operations guide in this tool description.'),
}).strict();
const resultSchema = z.object({ id: z.string().min(1).max(128).describe('The id returned with pending:true by mac_request_access or mac_command.') }).strict();
const delegateSchema = z.object({ grantId: identifierSchema, childRunId: identifierSchema, scopes: scopesSchema, fileRoots: fileRootsSchema.optional(), uiTargets: uiTargetsSchema.optional(), deadlineAt: z.number().int().safe().positive().optional() }).strict();
export const runtimeCapabilityToolDefinitions = {
    mac_status: { description: 'Connected Macs, their access mode (on-request or standing), the Mac home directory, and grants this run can use now. Call first: with standing access a live grant is listed and mac_request_access is unnecessary.', schema: z.object({}).strict() },
    mac_request_access: { description: `Ask for access to the owner's Mac. In standing mode it is approved at once; otherwise the owner confirms on the Mac (may take minutes). If it returns {pending:true,id}, poll mac_result(id). Request only the scopes the job needs; files.rw needs fileRoots under the Mac home (from mac_status); ui.app needs uiTargets (bundle ids). The server cannot approve on the owner's behalf.`, schema: requestSchema },
    mac_command: { description: `Run one typed operation on the Mac under a grant: {grantId, command:{op,args}}. Long commands return {pending:true,id}; poll mac_result(id) — output so far is included.\n\n${MAC_OPERATIONS_GUIDE}`, schema: commandSchema },
    mac_result: { description: 'Result of a pending mac_request_access or mac_command started from this chat. Waits up to ~20 s; returns {pending:true} with output so far if still running.', schema: resultSchema },
    mac_delegate: { description: 'Narrow an approved Mac grant to one existing direct durable child run (one level: a delegated child cannot delegate further). Cannot add capabilities, extend time, or grant access to a sibling. Standing grants need no delegation: any run of the owner may use them.', schema: delegateSchema },
    vault_disclosure_request: { description: 'Request owner disclosure of selected exact private file versions to this live task/provider. Returns a request ID for trusted owner UI; unlock and disclosure require the owner.', schema: disclosureRequestInputSchema },
    vault_disclosed_list: { description: 'List exact file versions in an owner-approved disclosure receipt for this live run/provider only.', schema: z.object({ receiptId: disclosureIdSchema }).strict() },
    vault_disclosed_read: { description: 'Read a bounded range of one exact approved private version. Returns base64 bytes. Do not copy disclosed content into transcripts, memory, logs, or unrelated outputs; revocation cannot erase copies received by a provider.', schema: disclosureReadSchema },
} as const;
export type RuntimeCapabilityToolName = keyof typeof runtimeCapabilityToolDefinitions;
export interface RuntimeCapabilityOptions {
    resolveRun(runId: string): Promise<TrustedCapabilityRun | null> | TrustedCapabilityRun | null;
    getExecutorEndpoint(): ExecutorEndpoint | undefined;
    getDisclosure?(): VaultDisclosureService | undefined;
    createSigner?(endpoint: ExecutorEndpoint): Pick<ExecutorDelegationSigner, 'signAccessRequest' | 'signDelegation'>;
    /** How long an ACP tool call may wait before returning {pending,id} (the ACP proxy cuts calls at 30 s). */
    acpWaitMs?: number;
    now?(): number;
}
/** Only the ACP ToolProxy cuts tool calls (30 s); Claude and OpenAI-compatible calls may wait. */
function waitsWithoutLimit(provider: string): boolean {
    return provider === 'claude-code' || isOpenAICompatibleProviderId(provider);
}
const OUTPUT_LIMIT = 100_000;
function tail(text: unknown): string | undefined {
    if (typeof text !== 'string' || !text)
        return undefined;
    // i18n-ignore: tool output read by the model
    return text.length > OUTPUT_LIMIT ? `…(обрезано, показаны последние ${OUTPUT_LIMIT} символов)\n${text.slice(-OUTPUT_LIMIT)}` : text;
}
function grantView(entry: LedgerGrant) {
    const grant = entry.grant;
    return { grantId: grant.grantId, deviceId: grant.deviceId, state: entry.state, scopes: [...grant.scopes], deadlineAt: grant.deadlineAt, standing: isStandingGrant(grant), ...(grant.fileRoots ? { fileRoots: grant.fileRoots } : {}), ...(grant.uiTargets ? { uiTargets: grant.uiTargets } : {}), ...(grant.install ? { install: { displayName: grant.install.displayName, kind: grant.install.kind, identifier: grant.install.identifier } } : {}) };
}
function within(path: string, root: string): boolean {
    const prefix = root.replace(/\/+$/, '');
    return path === prefix || path.startsWith(`${prefix}/`);
}
/** Does a live grant already cover what the model asks for? */
function grantCovers(grant: Grant, input: MacAccessInput): boolean {
    if (!input.scopes.every(scope => grant.scopes.includes(scope)))
        return false;
    if (input.fileRoots && !input.fileRoots.every(root => grant.fileRoots?.some(allowed => within(root.path, allowed.path) && (allowed.mode === 'rw' || root.mode === 'ro'))))
        return false;
    if (input.uiTargets && !input.uiTargets.every(target => grant.uiTargets?.some(allowed => allowed.bundleId === target.bundleId)))
        return false;
    if (input.install && (!grant.install || canonicalJson(grant.install) !== canonicalJson(input.install)))
        return false;
    return true;
}
interface Job {
    id: string;
    kind: 'access' | 'command';
    ownerId: string;
    profileId: string;
    chatId: string;
    deviceId: string;
    commandId?: string;
    promise: Promise<unknown>;
    settled?: { ok: true; value: unknown } | { ok: false; error: string };
    settledAt?: number;
}
export function createRuntimeCapabilityService(options: RuntimeCapabilityOptions) {
    const now = options.now ?? Date.now;
    const acpWaitMs = options.acpWaitMs ?? 20_000;
    const signers = new WeakMap<ExecutorEndpoint, Pick<ExecutorDelegationSigner, 'signAccessRequest' | 'signDelegation'>>();
    const delegationRuns = new Map<string, {
        grantId: string;
        run: TrustedCapabilityRun;
    }>();
    const requestRuns = new Map<string, TrustedCapabilityRun>();
    const jobs = new Map<string, Job>();
    /** Commands running under a standing grant, by commandId. A standing grant
     * outlives the run, so ending or cancelling the run must cancel its own
     * commands explicitly (per-run grants end with the task instead). */
    const standingCommands = new Map<string, { deviceId: string; run: TrustedCapabilityRun }>();
    function cancelStandingCommand(endpoint: ExecutorEndpoint | undefined, commandId: string) {
        const entry = standingCommands.get(commandId);
        if (!entry)
            return;
        standingCommands.delete(commandId);
        try {
            endpoint?.clientFor(entry.deviceId).cancelCommand(commandId);
        }
        catch {
        }
    }
    const stopPending = (endpoint: ExecutorEndpoint, deviceId: string) => endpoint.stopPending?.(deviceId) === true;
    async function trusted(context: CapabilityToolContext) {
        if (context.signal?.aborted)
            throw new Error('TASK_ENDED');
        const row = await options.resolveRun(context.parent.runId);
        if (!row || row.runId !== context.parent.runId || row.subChatId !== context.parent.subChatId || row.chatId !== context.parent.chatId || row.providerId !== context.provider)
            throw new Error('TASK_CONTEXT_MISMATCH');
        return structuredClone(row);
    }
    function signer(endpoint: ExecutorEndpoint) {
        let value = signers.get(endpoint);
        if (!value) {
            value = options.createSigner?.(endpoint) ?? new ExecutorDelegationSigner({ identity: endpoint.identity, ledger: endpoint.ledger });
            signers.set(endpoint, value);
        }
        return value;
    }
    function endGrant(endpoint: ExecutorEndpoint, grantId: string) {
        const record = endpoint.ledger.getGrant(grantId);
        if (!record)
            return;
        try {
            endpoint.clientFor(record.grant.deviceId).taskCompleted(grantId);
        }
        catch {
        }
        endpoint.ledger.markEnded(grantId, 'COMPLETED');
    }
    function connected(endpoint: ExecutorEndpoint, deviceId: string) {
        return endpoint.listDevices().some(device => device.deviceId === deviceId && device.connected);
    }
    /** A standing grant belongs to the paired owner and profile, not one run:
     * any live run of that owner may use it until its Mac-signed deadline. */
    function standingGrantFor(endpoint: ExecutorEndpoint, entry: LedgerGrant, run: TrustedCapabilityRun, delegationId?: string) {
        const grant = entry.grant;
        if (entry.state !== 'active' || !endpoint.ledger.getRequest(grant.requestId))
            throw noActiveGrant(entry);
        if (grant.serverId !== endpoint.identity.serverId || run.profileId !== grant.profileId || run.ownerId !== grant.ownerId)
            throw macToolError('GRANT_CONTEXT_MISMATCH');
        if (delegationId) {
            const delegation = delegationRuns.get(delegationId);
            if (!delegation || delegation.grantId !== grant.grantId || !sameCapabilityRun(delegation.run, run))
                throw macToolError('DELEGATION_CONTEXT_MISMATCH');
        }
        if (!connected(endpoint, grant.deviceId))
            throw macToolError('MAC_DISCONNECTED');
        return grant;
    }
    async function grantFor(endpoint: ExecutorEndpoint, id: string, run: TrustedCapabilityRun, delegationId?: string) {
        const entry = endpoint.ledger.getGrant(id), grant = entry?.grant, request = grant ? endpoint.ledger.getRequest(grant.requestId) : undefined;
        if (!entry || !grant)
            throw noActiveGrant();
        if (isStandingGrant(grant))
            return standingGrantFor(endpoint, entry, run, delegationId);
        if (entry.state !== 'active' || !request)
            throw noActiveGrant(entry);
        const original = await options.resolveRun(grant.runId), saved = requestRuns.get(grant.requestId);
        if (!original || saved && !sameCapabilityRun(saved, original) || original.providerId !== request.agent.engine || original.profileId !== grant.profileId || original.ownerId !== grant.ownerId || original.taskId !== grant.taskId || original.runId !== grant.runId || original.chatId !== grant.chatId || JSON.stringify(original.agentLineage) !== JSON.stringify(grant.lineageRoot)) {
            endGrant(endpoint, id);
            throw macToolError('GRANT_CONTEXT_CHANGED');
        }
        const prefix = grant.lineageRoot;
        if (grant.serverId !== endpoint.identity.serverId || run.profileId !== grant.profileId || run.ownerId !== grant.ownerId || run.taskId !== grant.taskId || run.chatId !== grant.chatId || run.agentLineage.length < prefix.length || !prefix.every((p, i) => run.agentLineage[i] === p))
            throw macToolError('GRANT_CONTEXT_MISMATCH');
        if (run.runId !== grant.runId) {
            const delegation = delegationId ? delegationRuns.get(delegationId) : undefined;
            if (!delegation || delegation.grantId !== id || !sameCapabilityRun(delegation.run, run))
                throw macToolError('DELEGATION_REQUIRED');
        }
        else if (delegationId)
            throw macToolError('DELEGATION_CONTEXT_MISMATCH');
        if (!connected(endpoint, grant.deviceId))
            throw macToolError('MAC_DISCONNECTED');
        return grant;
    }
    /** Live grants this run may use: its own, and any standing grant of its owner. */
    function usableGrants(endpoint: ExecutorEndpoint, run: TrustedCapabilityRun) {
        return endpoint.ledger.listGrants().filter(entry => entry.state !== 'ended' && (entry.grant.runId === run.runId || isStandingGrant(entry.grant) && entry.grant.profileId === run.profileId && entry.grant.ownerId === run.ownerId && entry.grant.serverId === endpoint.identity.serverId));
    }
    function deviceMode(endpoint: ExecutorEndpoint, deviceId: string) {
        return endpoint.listDevices().find(device => device.deviceId === deviceId)?.mode;
    }
    function trustedContext(run: TrustedCapabilityRun, deviceId: string) {
        return { profileId: run.profileId, ownerId: run.ownerId, deviceId, taskId: run.taskId, runId: run.runId, chatId: run.chatId, agent: { agentId: run.runId, engine: run.providerId, name: run.agentName }, lineageRoot: run.agentLineage };
    }
    function decisionView(endpoint: ExecutorEndpoint, decision: AccessDecision) {
        if (decision.decision !== 'approved' || !decision.grant)
            return { decision: 'denied', ...(decision.reasonCode ? { reasonCode: decision.reasonCode } : {}) };
        const entry = endpoint.ledger.getGrant(decision.grant.grantId);
        return { decision: 'approved', ...(entry ? grantView(entry) : { grantId: decision.grant.grantId, scopes: decision.grant.scopes, deadlineAt: decision.grant.deadlineAt, standing: isStandingGrant(decision.grant) }) };
    }
    /** Signs and sends one access request; resolves after the trusted re-check. */
    async function askForAccess(endpoint: ExecutorEndpoint, run: TrustedCapabilityRun, deviceId: string, model: MacAccessInput, context: CapabilityToolContext | null) {
        const client = endpoint.clientFor(deviceId);
        const signed = signer(endpoint).signAccessRequest(trustedContext(run, deviceId), model);
        requestRuns.set(signed.requestId, run);
        const started = now();
        // The common reviewed helper accepts this already-bound signed record.
        const pending = requestMacAccess(client, { signAccessRequest: () => signed } as Pick<ExecutorDelegationSigner, 'signAccessRequest'>, trustedContext(run, deviceId), model);
        const settle = pending.then(async (result) => {
            try {
                if (context) {
                    const current = await trusted(context);
                    if (!sameCapabilityRun(current, run))
                        throw new Error('TASK_CONTEXT_CHANGED');
                    if (result.grant)
                        await grantFor(endpoint, result.grant.grantId, current);
                }
            }
            catch (error) {
                if (result.grant)
                    endGrant(endpoint, result.grant.grantId);
                throw error;
            }
            const standing = result.grant ? isStandingGrant(result.grant) : false;
            const scopes = model.scopes.map(scope => standing ? executorStandingScopeShort(scope, tm) : executorScopeShort(scope, tm)).join(', ');
            endpoint.activity?.record({ kind: 'access', deviceId, runId: run.runId, chatId: run.chatId, ...(result.grant ? { grantId: result.grant.grantId } : {}), summary: tm('srvMisc.capabilityTools.access', { state: standing ? tm('srvMisc.capabilityTools.standing') : result.decision === 'approved' ? tm('srvMisc.capabilityTools.granted') : tm('srvMisc.capabilityTools.notGranted'), scopes }), result: result.decision === 'approved' ? 'approved' : 'denied', ...(result.reasonCode ? { code: result.reasonCode } : {}), standing, durationMs: Math.max(0, now() - started) });
            return result;
        });
        return { requestId: signed.requestId, settle };
    }
    function startJob(kind: Job['kind'], id: string, run: TrustedCapabilityRun, deviceId: string, promise: Promise<unknown>): Job {
        for (const [key, job] of jobs)
            if (job.settledAt && now() - job.settledAt > 30 * 60_000)
                jobs.delete(key);
        while (jobs.size >= 256) {
            const oldest = [...jobs.values()].find(job => job.settled) ?? [...jobs.values()][0];
            jobs.delete(oldest!.id);
        }
        const job: Job = { id, kind, ownerId: run.ownerId, profileId: run.profileId, chatId: run.chatId, deviceId, promise };
        job.promise = promise.then(value => { job.settled = { ok: true, value }; job.settledAt = now(); return value; }, error => { job.settled = { ok: false, error: error instanceof Error ? error.message : String(error) }; job.settledAt = now(); throw error; });
        job.promise.catch(() => { });
        jobs.set(id, job);
        return job;
    }
    async function waitForJob(endpoint: ExecutorEndpoint, job: Job, waitMs: number | null) {
        if (!job.settled) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([job.promise.catch(() => { }), ...(waitMs === null ? [] : [new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); timer.unref?.(); })])]);
            if (timer)
                clearTimeout(timer);
        }
        if (job.settled) {
            if (!job.settled.ok)
                throw new Error(job.settled.error);
            return job.settled.value;
        }
        const output = job.commandId ? endpoint.clientFor(job.deviceId).output(job.commandId) : undefined;
        return job.kind === 'access'
            ? { pending: true, id: job.id, note: 'The owner has not answered on the Mac yet. Call mac_result with this id; do not ask again.' }
            : { pending: true, id: job.id, note: 'Still running on the Mac. Call mac_result with this id.', ...(output?.stdout ? { stdoutSoFar: tail(output.stdout) } : {}), ...(output?.stderr ? { stderrSoFar: tail(output.stderr) } : {}) };
    }
    /** Model-facing command result: terminal output as text, screenshots as images. */
    function commandView(endpoint: ExecutorEndpoint, grant: Grant, op: string, commandId: string | undefined, result: CommandResult, renewedGrantId?: string) {
        const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? { ...result.data as Record<string, unknown> } : result.data;
        const images: CapabilityToolImage[] = [];
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            const record = data as Record<string, unknown>;
            if (typeof record.stdout === 'string' || typeof record.stderr === 'string')
                delete record.events;
            if (typeof record.stdout === 'string')
                record.stdout = tail(record.stdout) ?? '';
            if (typeof record.stderr === 'string')
                record.stderr = tail(record.stderr) ?? '';
            if (op === 'service.logs' && typeof record.output === 'string')
                record.output = tail(record.output) ?? '';
            if (op === 'browser.screenshot' && typeof record.pngBase64Url === 'string') {
                images.push({ type: 'image', data: Buffer.from(record.pngBase64Url, 'base64url').toString('base64'), mimeType: 'image/png' });
                delete record.pngBase64Url;
            }
        }
        if (op === 'ui.screenshot' && result.outcome === 'success' && commandId) {
            const frame = endpoint.screenFrame?.(grant.grantId, commandId);
            if (frame)
                images.push({ type: 'image', data: frame.toString('base64'), mimeType: 'image/jpeg' });
        }
        const hint = result.outcome !== 'success' && result.code ? REJECTION_HINT_KEYS[result.code] : undefined;
        // An older Gora on the Mac does not know service.*: its schema check answers SCOPE_DENIED. The grant's scope was verified here first, so tell the agent what is most likely true.
        const base = hint ? tm(`srvMisc.capabilityTools.errors.${hint}`) : commandNotice(result);
        // SCOPE_DENIED is also what an up-to-date Mac answers to a program it cannot find or to arguments that fail the schema,
        // so an out-of-date Gora is only a possibility, said after the plain refusal and never in its place.
        const message = op.startsWith('service.') && result.outcome !== 'success' && result.code === 'SCOPE_DENIED' ? [base, tm('srvMisc.capabilityTools.errors.serviceDesktopOld')].filter(Boolean).join(' ') : base;
        return { outcome: result.outcome, ...(result.code ? { code: result.code } : {}), ...(message ? { message } : {}), ...(data !== undefined ? { data } : {}), ...(renewedGrantId ? { grantId: renewedGrantId, note: 'The previous standing grant had ended; a new one was issued automatically. Use this grantId from now on.' } : {}), ...(images.length ? { [CAPABILITY_IMAGES_KEY]: images } : {}) };
    }
    /** Standing grants end on Mac sleep, restart or their daily limit. When the
     * Mac is still in standing mode, ask again with the same scopes: the Mac
     * approves at once, so the agent's command simply continues. */
    async function renewStanding(endpoint: ExecutorEndpoint, id: string, run: TrustedCapabilityRun, context: CapabilityToolContext) {
        const entry = endpoint.ledger.getGrant(id);
        if (!entry || !isStandingGrant(entry.grant) || entry.state === 'active' || entry.grant.profileId !== run.profileId || entry.grant.ownerId !== run.ownerId)
            return undefined;
        // An unconfirmed «Стоп» blocks renewal: the Mac's standing report is stale.
        if (stopPending(endpoint, entry.grant.deviceId))
            return undefined;
        const mode = deviceMode(endpoint, entry.grant.deviceId);
        if (mode?.mode !== 'standing' || !connected(endpoint, entry.grant.deviceId) || !entry.grant.scopes.every(scope => mode.scopes.includes(scope)))
            return undefined;
        const previous = entry.grant;
        const model: MacAccessInput = { scopes: [...previous.scopes], intent: 'Renew standing access', ...(previous.fileRoots ? { fileRoots: previous.fileRoots.map(root => ({ ...root })) } : {}), ...(previous.uiTargets ? { uiTargets: previous.uiTargets.map(target => ({ ...target })) } : {}), ...(previous.install ? { install: { ...previous.install } } : {}) };
        const { settle } = await askForAccess(endpoint, run, previous.deviceId, model, context);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([settle, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 15_000); timer.unref?.(); })]);
        if (timer)
            clearTimeout(timer);
        return result?.decision === 'approved' && result.grant && isStandingGrant(result.grant) ? result.grant.grantId : undefined;
    }
    function pickScope(grant: Grant, op: z.infer<typeof macOperationSchema>['op'], requested?: Scope): Scope {
        const candidates = scopesForOperation(op).filter(scope => grant.scopes.includes(scope));
        if (requested) {
            if (!candidates.includes(requested))
                throw new Error(`SCOPE_NOT_GRANTED: ${op} needs one of ${scopesForOperation(op).join(', ')}; this grant has ${grant.scopes.join(', ')}`);
            return requested;
        }
        if (!candidates.length)
            throw new Error(`SCOPE_NOT_GRANTED: ${op} needs one of ${scopesForOperation(op).join(', ')}; this grant has ${grant.scopes.join(', ')}. Request that scope with mac_request_access.`);
        return candidates[0]!;
    }
    /** A live `ui.preview` grant for this run on this Mac, or a fresh one (the Mac issues it without a dialog; it only drives the Preview panel). */
    async function previewGrant(endpoint: ExecutorEndpoint, run: TrustedCapabilityRun, deviceId: string, context: CapabilityToolContext): Promise<Grant | PreviewExecOutcome> {
        for (const entry of usableGrants(endpoint, run)) {
            if (entry.state !== 'active' || entry.grant.deviceId !== deviceId || !entry.grant.scopes.includes('ui.preview') || entry.grant.deadlineAt - now() < 20_000)
                continue;
            if (!isStandingGrant(entry.grant) && entry.grant.chatId !== run.chatId)
                continue;
            try {
                return await grantFor(endpoint, entry.grant.grantId, run);
            }
            catch {
            }
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const { settle } = await askForAccess(endpoint, run, deviceId, { scopes: ['ui.preview'], intent: 'Look at and check the project preview' }, context);
            const result = await Promise.race([settle, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 15_000); timer.unref?.(); })]);
            if (!result)
                return { ok: false, code: 'PREVIEW_FAILED', message: 'The Mac did not answer the access request.' };
            if (result.decision !== 'approved' || !result.grant)
                return { ok: false, code: 'PREVIEW_FAILED', message: `The Mac refused preview access${result.reasonCode ? ` (${result.reasonCode})` : ''}.` };
            return await grantFor(endpoint, result.grant.grantId, run);
        }
        catch (error) {
            return { ok: false, code: 'PREVIEW_FAILED', message: error instanceof Error ? error.message.slice(0, 120) : 'access failed' };
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    /** One owner approval card per run for the iOS Simulator: a second call while the card is open waits on the same answer. */
    const iosAsks = new Map<string, Promise<{ decision: string; grant?: Grant; reasonCode?: string } | undefined>>();
    /** A live `ios.simulator` grant for this run on this Mac, or the owner's answer to a fresh card (it needs the owner: never auto-issued). */
    async function iosGrant(endpoint: ExecutorEndpoint, run: TrustedCapabilityRun, deviceId: string, context: CapabilityToolContext): Promise<Grant | IosExecOutcome> {
        for (const entry of usableGrants(endpoint, run)) {
            if (entry.state !== 'active' || entry.grant.deviceId !== deviceId || !entry.grant.scopes.includes('ios.simulator') || entry.grant.deadlineAt - now() < 20_000)
                continue;
            if (!isStandingGrant(entry.grant) && entry.grant.chatId !== run.chatId)
                continue;
            try {
                return await grantFor(endpoint, entry.grant.grantId, run);
            }
            catch {
            }
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            let asking = iosAsks.get(run.runId);
            if (!asking) {
                const { settle } = await askForAccess(endpoint, run, deviceId, { scopes: ['ios.simulator'], intent: 'Run and check the project app in the iOS Simulator' }, context);
                asking = settle;
                iosAsks.set(run.runId, asking);
                void asking.finally(() => { if (iosAsks.get(run.runId) === asking) iosAsks.delete(run.runId); }).catch(() => { });
            }
            // The owner has to press Allow on the Mac: wait for them, but never past the run being stopped.
            const result = await Promise.race([asking, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 110_000); timer.unref?.(); context.signal?.addEventListener('abort', () => resolve(undefined), { once: true }); })]);
            if (!result)
                // i18n-ignore: text read by the model
                return { ok: false, code: 'NOT_GRANTED', message: 'The owner has not answered the «iOS-симулятор» card on the Mac yet. Call the tool again to keep waiting.' };
            if (result.decision !== 'approved' || !result.grant)
                return { ok: false, code: 'NOT_GRANTED', message: `The owner did not allow the iOS Simulator${result.reasonCode ? ` (${result.reasonCode})` : ''}.` };
            return await grantFor(endpoint, result.grant.grantId, run);
        }
        catch (error) {
            return { ok: false, code: 'NOT_GRANTED', message: error instanceof Error ? error.message.slice(0, 120) : 'access failed' };
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    const GRANT_GONE = new Set(['NO_GRANT', 'GRANT_EXPIRED', 'GRANT_REVOKED', 'GRANT_COMPLETED', 'GRANT_SUSPENDED', 'STALE_SESSION']);
    let closed = false;
    const service = {
        /** A connected Mac that implements ui.preview (it reports `previewProtocol` in its mode). */
        previewAvailable(): boolean {
            const endpoint = options.getExecutorEndpoint();
            return !!endpoint && endpoint.listDevices().some(device => device.connected && !!device.mode?.previewProtocol && !stopPending(endpoint, device.deviceId));
        },
        /** One typed action on the owner's Preview panel; the chat is the run's own, never the model's. */
        async preview(context: CapabilityToolContext, args: PreviewExecArgs): Promise<PreviewExecOutcome> {
            if (closed)
                return { ok: false, code: 'PREVIEW_OFFLINE' };
            let run: TrustedCapabilityRun;
            try {
                run = await trusted(context);
            }
            catch {
                return { ok: false, code: 'PREVIEW_FAILED', message: 'The run is no longer active.' };
            }
            const endpoint = options.getExecutorEndpoint();
            const connectedDevices = endpoint ? endpoint.listDevices().filter(device => device.connected) : [];
            if (!endpoint || !connectedDevices.length)
                return { ok: false, code: 'PREVIEW_OFFLINE' };
            const device = connectedDevices.filter(entry => entry.mode?.previewProtocol).sort((a, b) => a.deviceId.localeCompare(b.deviceId))[0];
            if (!device)
                return { ok: false, code: 'PREVIEW_UNSUPPORTED' };
            // An unconfirmed «Стоп»: nothing may drive the Mac until it reports again.
            if (stopPending(endpoint, device.deviceId))
                return { ok: false, code: 'PREVIEW_OFFLINE', message: 'The owner pressed Stop on the Mac.' };
            for (let attempt = 0; attempt < 2; attempt++) {
                const granted = await previewGrant(endpoint, run, device.deviceId, context);
                if ('ok' in granted)
                    return granted;
                const client = endpoint.clientFor(device.deviceId);
                let commandId: string | undefined;
                const started = now();
                const onAbort = () => { if (commandId) { try { client.cancelCommand(commandId); } catch { } } };
                context.signal?.addEventListener('abort', onAbort, { once: true });
                let result: CommandResult;
                try {
                    result = await runMacCommand({ runCommand: (value: ExecutorCommandInput) => client.runCommand(value, { onCommandId: id => { commandId = id; if (context.signal?.aborted) onAbort(); } }) }, { grantId: granted.grantId, scope: 'ui.preview', op: 'preview.exec', args, agentPath: run.agentLineage, taskId: run.taskId, runId: run.runId } as ExecutorCommandInput);
                }
                catch (error) {
                    return { ok: false, code: 'PREVIEW_FAILED', message: error instanceof Error ? error.message.slice(0, 120) : 'The Mac connection failed.' };
                }
                finally {
                    context.signal?.removeEventListener('abort', onAbort);
                }
                endpoint.activity?.record({ kind: 'command', deviceId: granted.deviceId, runId: run.runId, chatId: run.chatId, grantId: granted.grantId, scope: 'ui.preview', op: 'preview.exec', summary: summarizeMacOperation('preview.exec', args), result: result.outcome === 'success' ? 'success' : result.outcome === 'rejected' ? 'rejected' : result.outcome === 'error' ? 'error' : 'unknown', ...(result.code ? { code: result.code } : {}), standing: isStandingGrant(granted), durationMs: Math.max(0, now() - started) });
                if (result.outcome === 'success') {
                    const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data as Record<string, unknown> : {};
                    return { ok: true, data };
                }
                const detail = (result.data && typeof result.data === 'object' ? result.data : {}) as { code?: unknown; message?: unknown };
                const code = typeof result.code === 'string' ? result.code : typeof detail.code === 'string' ? detail.code : result.outcome;
                if (attempt === 0 && GRANT_GONE.has(code))
                    continue;
                if (isPreviewErrorCode(code))
                    return { ok: false, code, ...(typeof detail.message === 'string' ? { message: detail.message.slice(0, 200) } : {}) };
                const why = code === 'OWNER_HANDOFF' ? 'The owner paused access on the Mac.' : code === 'ABORTED' || code === 'UNKNOWN_OUTCOME' ? 'The call was interrupted.' : `The Mac refused this (${code}).`;
                return { ok: false, code: 'PREVIEW_FAILED', message: why };
            }
            return { ok: false, code: 'PREVIEW_FAILED', message: 'The preview grant could not be renewed.' };
        },
        /** A connected Mac that runs macOS and implements ios.exec (it reports `iosProtocol` in its mode). Xcode is checked per call. */
        iosAvailable(): boolean {
            const endpoint = options.getExecutorEndpoint();
            return !!endpoint && endpoint.listDevices().some(device => device.connected && !!device.mode?.iosProtocol && !stopPending(endpoint, device.deviceId));
        },
        /** One typed action on the owner's iOS Simulator; the run is the trusted one, the grant needs the owner's card. */
        async ios(context: CapabilityToolContext, args: IosExecArgs): Promise<IosExecOutcome> {
            if (closed)
                return { ok: false, code: 'NO_MAC' };
            let run: TrustedCapabilityRun;
            try {
                run = await trusted(context);
            }
            catch {
                return { ok: false, code: 'IOS_FAILED', message: 'The run is no longer active.' };
            }
            const endpoint = options.getExecutorEndpoint();
            const connectedDevices = endpoint ? endpoint.listDevices().filter(device => device.connected) : [];
            if (!endpoint || !connectedDevices.length)
                return { ok: false, code: 'NO_MAC' };
            const device = connectedDevices.filter(entry => entry.mode?.iosProtocol).sort((a, b) => a.deviceId.localeCompare(b.deviceId))[0];
            if (!device)
                return { ok: false, code: connectedDevices.some(entry => entry.mode) ? 'IOS_UNSUPPORTED' : 'NO_MAC' };
            if (stopPending(endpoint, device.deviceId))
                return { ok: false, code: 'NO_MAC', message: 'The owner pressed Stop on the Mac.' };
            for (let attempt = 0; attempt < 2; attempt++) {
                const granted = await iosGrant(endpoint, run, device.deviceId, context);
                if ('ok' in granted)
                    return granted;
                const client = endpoint.clientFor(device.deviceId);
                let commandId: string | undefined;
                const onAbort = () => { if (commandId) { try { client.cancelCommand(commandId); } catch { } } };
                context.signal?.addEventListener('abort', onAbort, { once: true });
                let result: CommandResult;
                try {
                    result = await runMacCommand({ runCommand: (value: ExecutorCommandInput) => client.runCommand(value, { onCommandId: id => { commandId = id; if (context.signal?.aborted) onAbort(); } }) }, { grantId: granted.grantId, scope: 'ios.simulator', op: 'ios.exec', args, agentPath: run.agentLineage, taskId: run.taskId, runId: run.runId } as ExecutorCommandInput);
                }
                catch (error) {
                    return { ok: false, code: 'IOS_FAILED', message: error instanceof Error ? error.message.slice(0, 120) : 'The Mac connection failed.' };
                }
                finally {
                    context.signal?.removeEventListener('abort', onAbort);
                }
                endpoint.activity?.record({ kind: 'command', deviceId: granted.deviceId, runId: run.runId, chatId: run.chatId, grantId: granted.grantId, scope: 'ios.simulator', op: 'ios.exec', summary: summarizeMacOperation('ios.exec', args), result: result.outcome === 'success' ? 'success' : result.outcome === 'rejected' ? 'rejected' : result.outcome === 'error' ? 'error' : 'unknown', ...(result.code ? { code: result.code } : {}) } as never);
                if (result.outcome === 'success') {
                    const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data as Record<string, unknown> : {};
                    return { ok: true, data };
                }
                const detail = (result.data && typeof result.data === 'object' ? result.data : {}) as { code?: unknown; message?: unknown };
                const code = typeof result.code === 'string' ? result.code : typeof detail.code === 'string' ? detail.code : result.outcome;
                if (attempt === 0 && GRANT_GONE.has(code))
                    continue;
                if (isIosErrorCode(code))
                    return { ok: false, code, ...(typeof detail.message === 'string' ? { message: detail.message.slice(0, 200) } : {}) };
                if (GRANT_GONE.has(code) || code === 'SCOPE_DENIED')
                    return { ok: false, code: 'NOT_GRANTED' };
                const why = code === 'OWNER_HANDOFF' ? 'The owner paused access on the Mac.' : code === 'ABORTED' || code === 'UNKNOWN_OUTCOME' ? 'The call was interrupted.' : `The Mac refused this (${code}).`;
                return { ok: false, code: 'IOS_FAILED', message: why };
            }
            return { ok: false, code: 'NOT_GRANTED', message: 'The iOS Simulator grant could not be renewed.' };
        },
        async execute(name: RuntimeCapabilityToolName, raw: unknown, context: CapabilityToolContext): Promise<unknown> {
            if (closed)
                throw new Error('SERVER_CAPABILITY_TOOLS_DISABLED');
            const input = runtimeCapabilityToolDefinitions[name].schema.parse(raw), run = await trusted(context);
            if (name.startsWith('vault_')) {
                const disclosure = options.getDisclosure?.();
                if (!disclosure)
                    return { available: false, reason: 'VAULT_DISCLOSURE_DISABLED' };
                if (name === 'vault_disclosure_request') {
                    if (!privateDisclosureExecutionAdmitted(run.runId, run.providerId))
                        return { available: false, supportsPrivateRun: false, reason: 'PRIVATE_DISCLOSURE_UNSUPPORTED', notice: 'Start a proved ephemeral private task before requesting owner approval.' };
                    return disclosure.request(run, input);
                }
                if (name === 'vault_disclosed_list')
                    return disclosure.list(run, (input as {
                        receiptId: string;
                    }).receiptId);
                if (!privateDisclosureExecutionAdmitted(run.runId, run.providerId))
                    return { available: false, reason: 'PRIVATE_DISCLOSURE_UNSUPPORTED', notice: 'This provider turn has no proved ephemeral private delivery channel. Start an explicitly admitted private task.' };
                const result = await disclosure.read(run, input);
                try {
                    return { encoding: 'base64', bytes: Buffer.from(result.bytes).toString('base64'), eof: result.eof };
                }
                finally {
                    result.bytes.fill(0);
                }
            }
            const endpoint = options.getExecutorEndpoint();
            if (!endpoint)
                return { available: false, reason: 'SERVER_MAC_EXECUTOR_DISABLED' };
            const waitMs = waitsWithoutLimit(context.provider) ? null : acpWaitMs;
            if (name === 'mac_status') {
                const grants = [];
                for (const entry of usableGrants(endpoint, run)) {
                    try {
                        if (entry.state === 'active')
                            await grantFor(endpoint, entry.grant.grantId, run);
                        grants.push(grantView(entry));
                    }
                    catch {
                    }
                }
                const devices = endpoint.listDevices().filter(d => d.connected).map(({ deviceId, connected, mode }) => ({
                    deviceId, connected,
                    mode: mode?.mode ?? 'on-request',
                    ...(mode?.mode === 'standing' ? { standingScopes: mode.scopes, standingUntil: mode.deadlineAt ?? 'until switched off', ...(mode.vaultPaused ? { vaultPaused: true, note: 'Terminal and app control are paused while the owner uses the private vault; files and the Gora browser still work.' } : {}) } : {}),
                    ...(mode?.homeDirectory ? { homeDirectory: mode.homeDirectory } : {}),
                }));
                // i18n-ignore: tool result read by the model
                return { available: true, devices, grants, ...(devices.length ? {} : { note: 'No Mac is connected: Gora must be open on the Mac with «Доступ ИИ к Mac» switched on.' }) };
            }
            if (name === 'mac_result') {
                const { id } = resultSchema.parse(input), job = jobs.get(id);
                if (!job || job.ownerId !== run.ownerId || job.profileId !== run.profileId || job.chatId !== run.chatId)
                    throw new Error('UNKNOWN_RESULT_ID');
                return waitForJob(endpoint, job, waitMs ?? acpWaitMs);
            }
            if (name === 'mac_request_access') {
                const { deviceId, ...requested } = requestSchema.parse(input), devices = endpoint.listDevices().filter(d => d.connected), selected = deviceId ? devices.find(d => d.deviceId === deviceId) : devices.length === 1 ? devices[0] : undefined;
                if (!selected)
                    throw macToolError(devices.length ? 'SELECT_CONNECTED_MAC' : 'MAC_DISCONNECTED');
                const model: MacAccessInput = { ...requested };
                // Convenience: files.rw without roots means the Mac home (known from its mode report).
                if (model.scopes.includes('files.rw') && !model.fileRoots && selected.mode?.homeDirectory)
                    model.fileRoots = [{ path: selected.mode.homeDirectory, mode: 'rw' }] as FileRoot[];
                // Reuse a live standing grant instead of asking again (never while a «Стоп» is unconfirmed).
                for (const entry of stopPending(endpoint, selected.deviceId) ? [] : usableGrants(endpoint, run)) {
                    if (entry.state !== 'active' || entry.grant.deviceId !== selected.deviceId || !isStandingGrant(entry.grant) || entry.grant.deadlineAt - now() < 60_000 || !grantCovers(entry.grant, model))
                        continue;
                    try {
                        await grantFor(endpoint, entry.grant.grantId, run);
                        return { decision: 'approved', reused: true, ...grantView(entry) };
                    }
                    catch {
                    }
                }
                const { requestId, settle } = await askForAccess(endpoint, run, selected.deviceId, model, context);
                const job = startJob('access', requestId, run, selected.deviceId, settle.then(result => decisionView(endpoint, result)));
                return waitForJob(endpoint, job, waitMs);
            }
            if (name === 'mac_command') {
                const command = commandSchema.parse(input);
                let grantId = command.grantId, renewed: string | undefined, grant: Grant;
                try {
                    grant = await grantFor(endpoint, grantId, run, command.delegationId);
                }
                catch (error) {
                    renewed = command.delegationId ? undefined : await renewStanding(endpoint, grantId, run, context);
                    if (!renewed)
                        throw error;
                    grantId = renewed;
                    grant = await grantFor(endpoint, grantId, run);
                }
                const scope = pickScope(grant, command.command.op, command.scope);
                const client = endpoint.clientFor(grant.deviceId);
                let commandId: string | undefined;
                const started = now();
                const standingGrant = isStandingGrant(grant);
                const promise = runMacCommand({ runCommand: (value: ExecutorCommandInput) => client.runCommand(value, { onCommandId: id => { commandId = id; if (standingGrant) standingCommands.set(id, { deviceId: grant.deviceId, run }); } }) }, { grantId, scope, op: command.command.op, args: command.command.args, agentPath: run.agentLineage, ...(isStandingGrant(grant) ? { taskId: run.taskId, runId: run.runId } : {}), ...(command.delegationId ? { delegationId: command.delegationId } : {}) } as ExecutorCommandInput).then(result => {
                    endpoint.activity?.record({ kind: 'command', deviceId: grant.deviceId, runId: run.runId, chatId: run.chatId, grantId, scope, op: command.command.op, summary: summarizeMacOperation(command.command.op, command.command.args, grant.install), result: result.outcome === 'success' ? 'success' : result.outcome === 'rejected' ? 'rejected' : result.outcome === 'error' ? 'error' : 'unknown', ...(result.code ? { code: result.code } : {}), standing: isStandingGrant(grant), durationMs: Math.max(0, now() - started) });
                    return commandView(endpoint, grant, command.command.op, commandId ?? result.commandId, result, renewed);
                });
                // The run's own signal (turn stopped or chat cancelled) cancels its standing command.
                const signal = context.signal, onAbort = () => { if (commandId) cancelStandingCommand(endpoint, commandId); };
                if (standingGrant && commandId) {
                    if (signal?.aborted)
                        onAbort();
                    else
                        signal?.addEventListener('abort', onAbort, { once: true });
                }
                void promise.finally(() => { signal?.removeEventListener('abort', onAbort); if (commandId) standingCommands.delete(commandId); }).catch(() => { });
                const job = startJob('command', `job-${randomBytes(12).toString('base64url')}`, run, grant.deviceId, promise);
                job.commandId = commandId;
                return waitForJob(endpoint, job, waitMs);
            }
            const narrow = delegateSchema.parse(input), grant = await grantFor(endpoint, narrow.grantId, run), child = await options.resolveRun(narrow.childRunId);
            if (!child || child.taskId !== run.taskId || child.profileId !== run.profileId || child.ownerId !== run.ownerId || child.chatId !== run.chatId || child.agentLineage.length !== run.agentLineage.length + 1 || !run.agentLineage.every((part, index) => child.agentLineage[index] === part))
                throw new Error('NOT_DIRECT_TASK_CHILD');
            const { childRunId: _childId, grantId, ...fields } = narrow, delegation = signer(endpoint).signDelegation(grantId, { ...fields, agentPath: child.agentLineage });
            const result = await endpoint.clientFor(grant.deviceId).sendDelegation(delegation);
            if (result.ok) {
                const current = await options.resolveRun(child.runId);
                if (!current || !sameCapabilityRun(current, child)) {
                    if (!isStandingGrant(grant))
                        endGrant(endpoint, grantId);
                    throw new Error('CHILD_CONTEXT_CHANGED');
                }
                ;
                delegationRuns.set(delegation.delegationId, { grantId, run: structuredClone(child) });
            }
            return { ...result, delegationId: delegation.delegationId };
        },
        async sweep() {
            for (const [requestId, run] of requestRuns) {
                const current = await options.resolveRun(run.runId);
                if (!current || !sameCapabilityRun(run, current)) {
                    const endpoint = options.getExecutorEndpoint();
                    // Standing grants outlive the run that asked for them.
                    if (endpoint)
                        for (const entry of endpoint.ledger.listGrants())
                            if (entry.grant.requestId === requestId && entry.state !== 'ended' && !isStandingGrant(entry.grant))
                                endGrant(endpoint, entry.grant.grantId);
                    requestRuns.delete(requestId);
                }
            }
            // Standing grants survive the run, its commands do not.
            const checked = new Map<string, boolean>();
            for (const [commandId, entry] of [...standingCommands]) {
                let alive = checked.get(entry.run.runId);
                if (alive === undefined) {
                    const current = await options.resolveRun(entry.run.runId);
                    alive = !!current && sameCapabilityRun(entry.run, current);
                    checked.set(entry.run.runId, alive);
                }
                if (!alive)
                    cancelStandingCommand(options.getExecutorEndpoint(), commandId);
            }
            for (const [id, delegation] of delegationRuns) {
                const current = await options.resolveRun(delegation.run.runId);
                if (!current || !sameCapabilityRun(current, delegation.run))
                    delegationRuns.delete(id);
            }
        },
        close() {
            closed = true;
            clearInterval(timer);
            for (const commandId of [...standingCommands.keys()])
                cancelStandingCommand(options.getExecutorEndpoint(), commandId);
            for (const [requestId] of requestRuns) {
                const endpoint = options.getExecutorEndpoint();
                if (endpoint)
                    for (const entry of endpoint.ledger.listGrants())
                        if (entry.grant.requestId === requestId && entry.state !== 'ended' && !isStandingGrant(entry.grant))
                            endGrant(endpoint, entry.grant.grantId);
            }
            ;
            requestRuns.clear();
            delegationRuns.clear();
            jobs.clear();
        },
    };
    const timer = setInterval(() => {
        void service.sweep().catch(() => {
        });
    }, 1000);
    timer.unref?.();
    return service;
}
export type RuntimeCapabilityService = ReturnType<typeof createRuntimeCapabilityService>;
let configured: RuntimeCapabilityService | undefined;
export function configureRuntimeCapabilityTools(service: RuntimeCapabilityService | undefined) {
    configured = service;
}
export async function executeRuntimeCapabilityTool(name: RuntimeCapabilityToolName, input: unknown, context: CapabilityToolContext) {
    if (!configured)
        return { available: false, reason: 'SERVER_CAPABILITY_TOOLS_DISABLED' };
    return configured.execute(name, input, context);
}
