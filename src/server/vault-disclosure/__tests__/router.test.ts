import { describe, expect, it, vi } from 'vitest';
import { createVaultDisclosureRouter } from '../../../main/lib/trpc/routers/vault-disclosure';
const requestId = 'vreq-' + 'r'.repeat(22);
describe('owner-only disclosure router', () => {
    it.each([{ kind: 'local-renderer', windowId: 1 }, { kind: 'internal', source: 'agent-tool' }])('refuses $kind before request lookup', async (identity) => {
        const lookup = vi.fn();
        const router = createVaultDisclosureRouter(() => ({ lookup }) as any);
        const caller = router.createCaller({ identity: identity as any, getWindow: () => null });
        await expect(caller.request({ requestId })).rejects.toThrow(/authenticated owner/);
        expect(lookup).not.toHaveBeenCalled();
    });
    it('takes the device ID from authenticated context and has no model request/grant mint endpoint', async () => {
        const lookup = vi.fn().mockResolvedValue({ requestId });
        const router = createVaultDisclosureRouter(() => ({ lookup }) as any), caller = router.createCaller({ identity: { kind: 'device', deviceId: 'real-device' }, getWindow: () => null });
        expect(await caller.request({ requestId })).toEqual({ requestId });
        expect(lookup).toHaveBeenCalledWith('real-device', requestId);
        expect(Object.keys(router._def.procedures).sort()).toEqual(['begin', 'chunk', 'commit', 'request', 'revoke']);
    });
});
