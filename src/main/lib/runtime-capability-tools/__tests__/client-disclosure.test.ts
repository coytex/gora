import { describe, expect, it, vi } from 'vitest';
import { createClientDisclosureTransfer } from '../client-disclosure';
const grant = { requestId: 'vreq-' + 'r'.repeat(22), serverId: 'server', profileId: 'profile', taskId: 'task', runId: 'run', providerId: 'codex', agentLineage: ['run'], recipient: 'Codex', expiresAt: 10000, supportsPrivateRun: true };
const metadata = { fileId: 'a'.repeat(32), versionId: 'b'.repeat(32), name: 'private.txt', size: 6 };
const upload = { receiptId: 'dis-' + 'u'.repeat(22), uploadToken: 't'.repeat(43) };
describe('trusted main disclosure transport', () => {
    it('consumes the complete bounded stream before receipt publication and erases yielded buffers', async () => {
        let done = false;
        const chunks = [Buffer.from('sec'), Buffer.from('ret')];
        const mutation = vi.fn(async (name: string) => {
            if (name.endsWith('begin'))
                return upload;
            if (name.endsWith('commit')) {
                expect(done).toBe(true);
                return { receiptId: upload.receiptId };
            }
        });
        const transfer = createClientDisclosureTransfer({ serverId: 'server', profileId: 'profile', vaultId: () => 'c'.repeat(32), client: () => ({ query: async () => grant, mutation }) });
        expect(await transfer.resolveRequest(grant.requestId)).toEqual(grant);
        await transfer.stage({ grant, files: [{ ...metadata, readChunks: async function* () {
                        for (const c of chunks)
                            yield c;
                        done = true;
                    } }] });
        expect(chunks.every(c => c.every(byte => byte === 0))).toBe(true);
        expect(mutation.mock.calls.filter(([name]) => name.endsWith('chunk'))).toHaveLength(2);
    });
    it('revokes a partial stream and never commits after verification/length failure', async () => {
        const mutation = vi.fn(async (name: string) => name.endsWith('begin') ? upload : undefined);
        const transfer = createClientDisclosureTransfer({ serverId: 'server', profileId: 'profile', vaultId: () => 'c'.repeat(32), client: () => ({ query: async () => grant, mutation }) });
        await expect(transfer.stage({ grant, files: [{ ...metadata, readChunks: async function* () {
                        yield Buffer.from('sec');
                        throw new Error('head/version changed');
                    } }] })).rejects.toThrow('head/version changed');
        expect(mutation.mock.calls.map(([name]) => name)).toEqual(['vaultDisclosure.begin', 'vaultDisclosure.chunk', 'vaultDisclosure.revoke']);
    });
});
