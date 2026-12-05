import { describe, expect, it, vi } from 'vitest';
import { createRuntimeCapabilityService } from '../service';
import { createTrustedCapabilityRunResolver } from '../trusted-run';
import type { TrustedCapabilityRun } from '../../../../shared/vault-disclosure';
const run: TrustedCapabilityRun = { serverId: 'server', profileId: 'profile', ownerId: 'profile', taskId: 'root', runId: 'run', chatId: 'chat', subChatId: 'sub', providerId: 'codex', agentLineage: ['root', 'run'], agentName: 'coder', ownerEpoch: 1 };
const context = { parent: { runId: 'run', chatId: 'chat', subChatId: 'sub' }, provider: 'codex' };
function fixture() {
    let current = structuredClone(run);
    const children = new Map<string, TrustedCapabilityRun>();
    const grants = new Map<string, any>();
    const requests = new Map<string, any>();
    const client = { connected: true, requestAccess: vi.fn(), runCommand: vi.fn().mockResolvedValue({ outcome: 'success' }), sendDelegation: vi.fn().mockResolvedValue({ ok: true }), taskCompleted: vi.fn() };
    const endpoint = { identity: { serverId: 'srv-executor' }, listDevices: () => [{ deviceId: 'mac', apiDeviceId: 'owner', connected: true }], clientFor: () => client, ledger: { getGrant: (id: string) => grants.get(id), getRequest: (id: string) => requests.get(id), listGrants: () => [...grants.values()], markEnded: vi.fn() } };
    const signer = { signAccessRequest: vi.fn((trusted, input) => ({ ...trusted, ...input, requestId: 'req', serverId: 'srv-executor' })), signDelegation: vi.fn((grantId, input) => ({ ...input, grantId, delegationId: 'dlg' })) };
    const service = createRuntimeCapabilityService({ resolveRun: async (id) => id === current.runId ? current : children.get(id) ?? null, getExecutorEndpoint: () => endpoint as any, createSigner: () => signer as any });
    function grant() {
        const record = { grantId: 'grt', requestId: 'req', serverId: 'srv-executor', profileId: 'profile', ownerId: 'profile', taskId: 'root', runId: 'run', chatId: 'chat', deviceId: 'mac', lineageRoot: ['root', 'run'], scopes: ['terminal'], deadlineAt: 10000, endsWithTask: true, approvalKind: 'in-app+native' };
        grants.set('grt', { grant: record, state: 'active' });
        requests.set('req', { ...record, agent: { engine: 'codex' } });
        return record;
    }
    return { service, client, signer, endpoint, grant, children, setRun: (r: TrustedCapabilityRun) => current = r };
}
describe('trusted runtime tools', () => {
    it('rejects forged context/provider/task grants and model ancestry before command dispatch', async () => {
        const f = fixture();
        f.grant();
        await expect(f.service.execute('mac_command', { grantId: 'grt', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } }, agentPath: ['fake'] }, context)).rejects.toThrow();
        await expect(f.service.execute('mac_command', { grantId: 'grt', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } } }, { ...context, provider: 'claude' })).rejects.toThrow();
        f.setRun({ ...run, taskId: 'other' });
        await expect(f.service.execute('mac_command', { grantId: 'grt', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } } }, context)).rejects.toThrow();
        expect(f.client.runCommand).not.toHaveBeenCalled();
    });
    it('binds the request identity, rejects late approval after provider changes and ends the grant', async () => {
        const f = fixture();
        f.grant();
        f.client.requestAccess.mockImplementation(async () => {
            f.setRun({ ...run, providerId: 'claude' });
            return { decision: 'approved', grant: { grantId: 'grt' } };
        });
        await expect(f.service.execute('mac_request_access', { scopes: ['terminal'], intent: 'build' }, context)).rejects.toThrow();
        expect(f.signer.signAccessRequest.mock.calls[0][0]).toMatchObject({ taskId: 'root', runId: 'run', lineageRoot: ['root', 'run'], agent: { engine: 'codex' } });
        expect(f.client.taskCompleted).toHaveBeenCalledWith('grt');
        expect(f.endpoint.ledger.markEnded).toHaveBeenCalled();
    });
    it('never reuses a sibling grant; exact owner grant commands get trusted agent path', async () => {
        const f = fixture();
        f.grant();
        await f.service.execute('mac_command', { grantId: 'grt', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } } }, context);
        expect(f.client.runCommand.mock.calls[0][0]).toMatchObject({ agentPath: ['root', 'run'] });
        f.setRun({ ...run, agentLineage: ['root', 'sibling', 'run'] });
        await expect(f.service.execute('mac_command', { grantId: 'grt', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } } }, context)).rejects.toThrow();
    });
    it('derives only live registry ancestry and rejects orphan/fenced/ancestor provider changes', async () => {
        const root = { id: 'root', chatId: 'chat', subChatId: 'top', parentRunId: null, provider: 'codex', status: 'running', ownerEpoch: 3, target: 'hub' };
        const child = { ...root, id: 'child', subChatId: 'childchat', parentRunId: 'root', target: 'subagent' };
        let rows = [root, child];
        let fenced = false;
        const resolver = createTrustedCapabilityRunResolver({ registry: () => ({ listActive: () => rows, isFenced: () => fenced }), identity: () => ({ serverId: 'server', profileId: 'profile', ownerId: 'profile' }) });
        expect(await resolver('child')).toMatchObject({ taskId: 'root', agentLineage: ['root', 'child'], ownerEpoch: 3 });
        rows = [child];
        expect(await resolver('child')).toBeNull();
        fenced = true;
        expect(await resolver('child')).toBeNull();
    });
});
it('delegation target must be an actual direct child and cannot be used by a sibling', async () => {
    const f = fixture();
    f.grant();
    const child = { ...run, runId: 'child', subChatId: 'childsub', agentLineage: ['root', 'run', 'child'] };
    f.children.set('child', child);
    await expect(f.service.execute('mac_delegate', { grantId: 'grt', childRunId: 'missing', scopes: ['terminal'] }, context)).rejects.toThrow();
    const result = await f.service.execute('mac_delegate', { grantId: 'grt', childRunId: 'child', scopes: ['terminal'] }, context);
    expect(result).toMatchObject({ ok: true, delegationId: 'dlg' });
    const childContext = { ...context, parent: { ...context.parent, runId: 'child', subChatId: 'childsub' } };
    await f.service.execute('mac_command', { grantId: 'grt', delegationId: 'dlg', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } } }, childContext);
    expect(f.client.runCommand.mock.calls.at(-1)?.[0]).toMatchObject({ agentPath: ['root', 'run', 'child'] });
    const sibling = { ...child, runId: 'sibling', subChatId: 'siblingsub', agentLineage: ['root', 'run', 'sibling'] };
    f.children.set('sibling', sibling);
    await expect(f.service.execute('mac_command', { grantId: 'grt', delegationId: 'dlg', command: { op: 'terminal.spawn', args: { argv: ['/usr/bin/true'] } } }, { ...context, parent: { runId: 'sibling', subChatId: 'siblingsub', chatId: 'chat' } })).rejects.toThrow();
});

it('refuses private requests and reads before an ephemeral provider is attested, without touching disclosed bytes',async()=>{const request=vi.fn(),read=vi.fn();const service=createRuntimeCapabilityService({resolveRun:()=>run,getExecutorEndpoint:()=>undefined,getDisclosure:()=>({request,read}) as any});expect(await service.execute('vault_disclosure_request',{intent:'Need private file'},context)).toMatchObject({supportsPrivateRun:false,reason:'PRIVATE_DISCLOSURE_UNSUPPORTED'});expect(await service.execute('vault_disclosed_read',{receiptId:'dis-'+'a'.repeat(22),versionId:'b'.repeat(32)},context)).toMatchObject({reason:'PRIVATE_DISCLOSURE_UNSUPPORTED'});expect(request).not.toHaveBeenCalled();expect(read).not.toHaveBeenCalled();service.close()})
