import type { VaultDisclosureTransfer } from '../vault-owner/controller';
import { MAX_DISCLOSURE_BYTES, MAX_DISCLOSURE_CHUNK_BYTES, createDisclosureHasher, disclosureBeginSchema, disclosureRecipientSchema, disclosureUploadAuthSchema, type DisclosureUploadAuth } from '../../../shared/vault-disclosure';
/** Root supplies a connection closure which refuses changed/offline profiles.
 * Each network operation resolves it again, so profile switching never carries
 * an approved plaintext stream into a different server. */
export function createClientDisclosureTransfer(options: {
    serverId: string;
    profileId: string;
    client(): {
        query(path: string, input: unknown): Promise<unknown>;
        mutation(path: string, input: unknown): Promise<unknown>;
    };
    vaultId(): string | null;
}): VaultDisclosureTransfer {
    return {
        async resolveRequest(requestId) {
            const request = disclosureRecipientSchema.parse(await options.client().query('vaultDisclosure.request', { requestId }));
            if (!request.supportsPrivateRun)
                throw new Error('PRIVATE_DISCLOSURE_UNSUPPORTED');
            if (request.serverId !== options.serverId || request.profileId !== options.profileId)
                throw new Error('Disclosure server/profile changed');
            return request;
        },
        async stage(input) {
            const vaultId = options.vaultId();
            if (!vaultId)
                throw new Error('Choose a vault before disclosure');
            const request = disclosureBeginSchema.parse({ grant: input.grant, vaultId, files: input.files.map(({ readChunks: _read, ...metadata }) => metadata) });
            if (!request.grant.supportsPrivateRun)
                throw new Error('PRIVATE_DISCLOSURE_UNSUPPORTED');
            if (request.grant.serverId !== options.serverId || request.grant.profileId !== options.profileId || request.files.reduce((total, f) => total + f.size, 0) > MAX_DISCLOSURE_BYTES)
                throw new Error('Invalid disclosure selection');
            let upload: DisclosureUploadAuth | undefined;
            try {
                upload = disclosureUploadAuthSchema.parse(await options.client().mutation('vaultDisclosure.begin', request));
                const hashes = [];
                for (const file of input.files) {
                    const hash = await createDisclosureHasher();
                    let offset = 0;
                    try {
                        for await (const chunk of file.readChunks()) {
                            try {
                                for (let at = 0; at < chunk.length; at += MAX_DISCLOSURE_CHUNK_BYTES) {
                                    const bytes = chunk.subarray(at, Math.min(chunk.length, at + MAX_DISCLOSURE_CHUNK_BYTES));
                                    if (offset + bytes.length > file.size)
                                        throw new Error('Disclosure length changed');
                                    hash.update(bytes);
                                    await options.client().mutation('vaultDisclosure.chunk', { ...upload, versionId: file.versionId, offset, bytes });
                                    offset += bytes.length;
                                }
                            }
                            finally {
                                chunk.fill(0);
                            }
                        }
                        if (offset !== file.size)
                            throw new Error('Incomplete disclosure stream');
                        hashes.push({ versionId: file.versionId, hash: hash.final() });
                    }
                    finally {
                        hash.dispose();
                    }
                }
                return await options.client().mutation('vaultDisclosure.commit', { ...upload, hashes }) as {
                    receiptId: string;
                };
            }
            catch (error) {
                if (upload) {
                    try {
                        await options.client().mutation('vaultDisclosure.revoke', { receiptId: upload.receiptId, reason: 'failed' });
                    }
                    catch {
                    }
                }
                throw error;
            }
        },
        async revoke(receiptId, reason) {
            await options.client().mutation('vaultDisclosure.revoke', { receiptId, reason });
        },
    };
}
