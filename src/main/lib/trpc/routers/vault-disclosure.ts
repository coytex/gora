import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, publicProcedure, type Context } from '..';
import type { VaultDisclosureService } from '../../../../server/vault-disclosure/service';
import { disclosureBeginSchema, disclosureChunkSchema, disclosureCommitSchema, disclosureIdSchema, disclosureRequestIdSchema } from '../../../../shared/vault-disclosure';
/** The device API can only approve/upload to an immutable live task request.
 * No agent/internal/local renderer identity can use owner disclosure routes. */
export function createVaultDisclosureRouter(getService: () => VaultDisclosureService | undefined) {
    function device(ctx: Context) {
        if (ctx.identity.kind !== 'device')
            throw new TRPCError({ code: 'FORBIDDEN', message: 'Disclosure approval requires an authenticated owner device' });
        return ctx.identity.deviceId;
    }
    function service() {
        const result = getService();
        if (!result)
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Vault disclosure is unavailable' });
        return result;
    }
    return router({
        request: publicProcedure.input(z.object({ requestId: disclosureRequestIdSchema }).strict()).query(({ ctx, input }) => service().lookup(device(ctx), input.requestId)),
        begin: publicProcedure.input(disclosureBeginSchema).mutation(({ ctx, input }) => service().begin(device(ctx), input)),
        chunk: publicProcedure.input(disclosureChunkSchema).mutation(({ ctx, input }) => service().uploadChunk(device(ctx), input)),
        commit: publicProcedure.input(disclosureCommitSchema).mutation(({ ctx, input }) => service().commit(device(ctx), input)),
        revoke: publicProcedure.input(z.object({ receiptId: disclosureIdSchema, reason: z.enum(['expired', 'revoked', 'locked', 'shutdown', 'failed']) }).strict()).mutation(({ ctx, input }) => service().revoke(device(ctx), input.receiptId, input.reason)),
    });
}
let configured: (() => VaultDisclosureService | undefined) | undefined;
export function configureVaultDisclosure(service: () => VaultDisclosureService | undefined) {
    configured = service;
}
export const vaultDisclosureRouter = createVaultDisclosureRouter(() => configured?.());
