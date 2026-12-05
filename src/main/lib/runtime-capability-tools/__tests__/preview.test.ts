import { describe, expect, it, vi } from 'vitest';
import { createRuntimeCapabilityService } from '../service';
import type { TrustedCapabilityRun } from '../../../../shared/vault-disclosure';
const run: TrustedCapabilityRun = { serverId: 'server', profileId: 'profile', ownerId: 'profile', taskId: 'root', runId: 'run', chatId: 'chat', subChatId: 'sub', providerId: 'codex', agentLineage: ['root', 'run'], agentName: 'coder', ownerEpoch: 1 };
const context = { parent: { runId: 'run', chatId: 'chat', subChatId: 'sub' }, provider: 'codex' };
const args = { action: 'snapshot' as const, chatId: 'chat' };
function fixture(options: { devices?: any[]; withGrant?: boolean; grantChat?: string; stopPending?: boolean } = {}) {
    const grants = new Map<string, any>();
    const requests = new Map<string, any>();
    const record = (grantId: string, chatId = 'chat') => {
        const grant = { grantId, requestId: `req-${grantId}`, serverId: 'srv-executor', profileId: 'profile', ownerId: 'profile', taskId: 'root', runId: 'run', chatId, deviceId: 'mac', lineageRoot: ['root', 'run'], scopes: ['ui.preview'], deadlineAt: 1_000_000, endsWithTask: true, approvalKind: 'in-app' };
        grants.set(grantId, { grant, state: 'active' });
        requests.set(grant.requestId, { ...grant, agent: { engine: 'codex' } });
        return grant;
    };
    if (options.withGrant)
        record('grt-existing', options.grantChat);
    let issued = 0;
    const client = {
        connected: true,
        requestAccess: vi.fn(async () => { const grant = record(`grt-new-${++issued}`); return { decision: 'approved', grant }; }),
        runCommand: vi.fn().mockResolvedValue({ outcome: 'success', data: { url: 'http://localhost:5300/', nodes: 2 } }),
        cancelCommand: vi.fn(),
        taskCompleted: vi.fn(),
    };
    const devices = options.devices ?? [{ deviceId: 'mac', apiDeviceId: 'owner', connected: true, mode: { mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/o', receivedAt: 1, previewProtocol: 1 } }];
    const endpoint = { identity: { serverId: 'srv-executor' }, listDevices: () => devices, stopPending: () => options.stopPending === true, clientFor: () => client, activity: { record: vi.fn() }, ledger: { getGrant: (id: string) => grants.get(id), getRequest: (id: string) => requests.get(id), listGrants: () => [...grants.values()], markEnded: vi.fn() } };
    const signer = { signAccessRequest: vi.fn((trusted, input) => ({ ...trusted, ...input, requestId: `req-grt-new-${issued + 1}`, serverId: 'srv-executor' })), signDelegation: vi.fn() };
    const service = createRuntimeCapabilityService({ resolveRun: async (id) => id === run.runId ? run : null, getExecutorEndpoint: () => endpoint as any, createSigner: () => signer as any, now: () => 1000 });
    return { service, client, signer, endpoint, grants, record };
}
describe('preview transport (ui.preview)', () => {
    it('answers its own honest code when the Mac cannot be reached', async () => {
        const none = createRuntimeCapabilityService({ resolveRun: () => run, getExecutorEndpoint: () => undefined });
        expect(await none.preview(context, args)).toEqual({ ok: false, code: 'PREVIEW_OFFLINE' });
        expect(none.previewAvailable()).toBe(false);
        const away = fixture({ devices: [{ deviceId: 'mac', apiDeviceId: 'owner', connected: false }] });
        expect(await away.service.preview(context, args)).toEqual({ ok: false, code: 'PREVIEW_OFFLINE' });
        const old = fixture({ devices: [{ deviceId: 'mac', apiDeviceId: 'owner', connected: true, mode: { mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: '/h', receivedAt: 1 } }] });
        expect(await old.service.preview(context, args)).toEqual({ ok: false, code: 'PREVIEW_UNSUPPORTED' });
        expect(old.service.previewAvailable()).toBe(false);
        expect(old.client.requestAccess).not.toHaveBeenCalled();
        const stopped = fixture({ stopPending: true });
        expect(await stopped.service.preview(context, args)).toMatchObject({ ok: false, code: 'PREVIEW_OFFLINE' });
        expect(stopped.client.runCommand).not.toHaveBeenCalled();
    });
    it('knows a supporting Mac is there', () => {
        expect(fixture().service.previewAvailable()).toBe(true);
    });
    it('uses the run\'s live ui.preview grant: typed op, trusted agent path, scope ui.preview, no new access request', async () => {
        const f = fixture({ withGrant: true });
        const result = await f.service.preview(context, args);
        expect(result).toEqual({ ok: true, data: { url: 'http://localhost:5300/', nodes: 2 } });
        expect(f.client.requestAccess).not.toHaveBeenCalled();
        expect(f.client.runCommand.mock.calls[0][0]).toMatchObject({ grantId: 'grt-existing', scope: 'ui.preview', op: 'preview.exec', args, agentPath: ['root', 'run'], taskId: 'root', runId: 'run' });
        expect(f.endpoint.activity.record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'command', scope: 'ui.preview', op: 'preview.exec', result: 'success' }));
    });
    it('asks the Mac for ui.preview alone when the run has no grant (no files, no apps)', async () => {
        const f = fixture();
        expect(await f.service.preview(context, args)).toMatchObject({ ok: true });
        expect(f.signer.signAccessRequest).toHaveBeenCalledTimes(1);
        const [, model] = f.signer.signAccessRequest.mock.calls[0];
        expect(model).toEqual({ scopes: ['ui.preview'], intent: expect.any(String) });
        expect(f.client.runCommand.mock.calls[0][0]).toMatchObject({ grantId: 'grt-new-1', scope: 'ui.preview' });
    });
    it('does not reuse a grant that belongs to another chat', async () => {
        const f = fixture({ withGrant: true, grantChat: 'other-chat' });
        await f.service.preview(context, args);
        expect(f.client.requestAccess).toHaveBeenCalledTimes(1);
        expect(f.client.runCommand.mock.calls[0][0].grantId).toBe('grt-new-1');
    });
    it('reports a refused or unanswered access request instead of commanding', async () => {
        const f = fixture();
        f.client.requestAccess.mockResolvedValueOnce({ decision: 'denied', reasonCode: 'INVALID_REQUEST' } as never);
        expect(await f.service.preview(context, args)).toMatchObject({ ok: false, code: 'PREVIEW_FAILED', message: expect.stringContaining('INVALID_REQUEST') });
        expect(f.client.runCommand).not.toHaveBeenCalled();
    });
    it('maps what the Mac answers: its own codes pass through, refusals say what happened', async () => {
        const f = fixture({ withGrant: true });
        f.client.runCommand.mockResolvedValueOnce({ outcome: 'error', code: 'PREVIEW_NOT_OPEN', data: { ok: false, code: 'PREVIEW_NOT_OPEN' } });
        expect(await f.service.preview(context, args)).toEqual({ ok: false, code: 'PREVIEW_NOT_OPEN' });
        f.client.runCommand.mockResolvedValueOnce({ outcome: 'error', data: { ok: false, code: 'PREVIEW_STALE_REF', message: 'Unknown ref ref_9' } });
        expect(await f.service.preview(context, args)).toEqual({ ok: false, code: 'PREVIEW_STALE_REF', message: 'Unknown ref ref_9' });
        f.client.runCommand.mockResolvedValueOnce({ outcome: 'rejected', code: 'SCOPE_DENIED' });
        expect(await f.service.preview(context, args)).toMatchObject({ ok: false, code: 'PREVIEW_FAILED', message: expect.stringContaining('SCOPE_DENIED') });
        f.client.runCommand.mockResolvedValueOnce({ outcome: 'rejected', code: 'OWNER_HANDOFF' });
        expect(await f.service.preview(context, args)).toMatchObject({ ok: false, message: expect.stringContaining('paused') });
    });
    it('renews an ended grant once and repeats the command', async () => {
        const f = fixture({ withGrant: true });
        f.client.runCommand.mockResolvedValueOnce({ outcome: 'rejected', code: 'GRANT_EXPIRED' });
        expect(await f.service.preview(context, args)).toMatchObject({ ok: true });
        expect(f.client.runCommand).toHaveBeenCalledTimes(2);
        f.client.runCommand.mockResolvedValue({ outcome: 'rejected', code: 'GRANT_EXPIRED' });
        expect(await f.service.preview(context, args)).toMatchObject({ ok: false, code: 'PREVIEW_FAILED' });
    });
    it('cancels the command on the Mac when the run stops', async () => {
        const f = fixture({ withGrant: true });
        const controller = new AbortController();
        f.client.runCommand.mockImplementationOnce(async (_input: unknown, hooks: { onCommandId?(id: string): void }) => { hooks.onCommandId?.('cmd-1'); controller.abort(); return { outcome: 'UNKNOWN_OUTCOME', code: 'CANCEL_REQUESTED' }; });
        const result = await f.service.preview({ ...context, signal: controller.signal }, args);
        expect(f.client.cancelCommand).toHaveBeenCalledWith('cmd-1');
        expect(result).toMatchObject({ ok: false });
    });
    it('a run that is no longer the live one gets nothing', async () => {
        const f = fixture({ withGrant: true });
        expect(await f.service.preview({ ...context, parent: { ...context.parent, runId: 'ghost' } }, args)).toMatchObject({ ok: false, code: 'PREVIEW_FAILED' });
        expect(f.client.runCommand).not.toHaveBeenCalled();
    });
});
