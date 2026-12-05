import { z } from 'zod';
import { blake2b } from '@noble/hashes/blake2.js';
export const MAX_DISCLOSURE_BYTES = 256 * 1024 * 1024;
export const MAX_DISCLOSURE_CHUNK_BYTES = 256 * 1024;
export const MAX_DISCLOSURE_DURATION_MS = 24 * 60 * 60 * 1000;
const textId = z.string().min(1).max(256);
export const disclosureIdSchema = z.string().regex(/^dis-[A-Za-z0-9_-]{22}$/);
export const disclosureRequestIdSchema = z.string().regex(/^vreq-[A-Za-z0-9_-]{22}$/);
export const vaultOpaqueIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
export const disclosureRecipientSchema = z.object({
    requestId: disclosureRequestIdSchema, serverId: textId, profileId: textId,
    taskId: textId, runId: textId, providerId: textId,
    agentLineage: z.array(textId).min(1).max(8), recipient: textId,
    expiresAt: z.number().int().safe().positive(),
    supportsPrivateRun: z.boolean().default(false),
}).strict();
/** Produced only by the installed server resolver, never from tool arguments. */
export interface TrustedCapabilityRun {
    serverId: string;
    profileId: string;
    ownerId: string;
    taskId: string;
    runId: string;
    chatId: string;
    subChatId: string;
    providerId: string;
    agentLineage: string[];
    agentName: string;
    ownerEpoch: number;
}
export type DisclosureRecipient = z.infer<typeof disclosureRecipientSchema>;
export const disclosureFileSchema = z.object({
    fileId: vaultOpaqueIdSchema, versionId: vaultOpaqueIdSchema,
    name: z.string().min(1).max(255).refine(s => !/[\x00-\x1f/\\]/.test(s) && s !== '.' && s !== '..'),
    size: z.number().int().safe().min(0).max(MAX_DISCLOSURE_BYTES),
}).strict();
export type DisclosureFile = z.infer<typeof disclosureFileSchema>;
export const disclosureRequestInputSchema = z.object({
    intent: z.string().min(1).max(400), durationMs: z.number().int().min(1000).max(MAX_DISCLOSURE_DURATION_MS).default(30 * 60 * 1000),
}).strict();
export const disclosureBeginSchema = z.object({
    grant: disclosureRecipientSchema, vaultId: vaultOpaqueIdSchema,
    files: z.array(disclosureFileSchema).min(1).max(64),
}).strict();
export const disclosureUploadAuthSchema = z.object({ receiptId: disclosureIdSchema, uploadToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export const disclosureChunkSchema = disclosureUploadAuthSchema.extend({
    versionId: vaultOpaqueIdSchema, offset: z.number().int().safe().nonnegative(),
    bytes: z.instanceof(Uint8Array).refine(b => b.byteLength > 0 && b.byteLength <= MAX_DISCLOSURE_CHUNK_BYTES),
}).strict();
export const disclosureCommitSchema = disclosureUploadAuthSchema.extend({
    hashes: z.array(z.object({ versionId: vaultOpaqueIdSchema, hash: z.string().regex(/^[0-9a-f]{64}$/) }).strict()).min(1).max(64),
}).strict();
export const disclosureReadSchema = z.object({
    receiptId: disclosureIdSchema, versionId: vaultOpaqueIdSchema,
    offset: z.number().int().safe().nonnegative().default(0),
    length: z.number().int().min(1).max(MAX_DISCLOSURE_CHUNK_BYTES).default(64 * 1024),
}).strict();
export type DisclosureBegin = z.infer<typeof disclosureBeginSchema>;
export type DisclosureUploadAuth = z.infer<typeof disclosureUploadAuthSchema>;
export type DisclosureChunk = z.infer<typeof disclosureChunkSchema>;
export type DisclosureCommit = z.infer<typeof disclosureCommitSchema>;
export type DisclosureRead = z.infer<typeof disclosureReadSchema>;
/** Independent BLAKE2b-256 streaming hash. Contains no vault cryptographic keys. */
export async function createDisclosureHasher() {
    const state = blake2b.create({ dkLen: 32 });
    let done = false;
    return {
        update(bytes: Uint8Array) {
            if (done)
                throw new Error('Disclosure hash finalized');
            state.update(bytes);
        },
        final() {
            if (done)
                throw new Error('Disclosure hash finalized');
            done = true;
            try {
                return Buffer.from(state.digest()).toString('hex');
            }
            finally {
                state.destroy();
            }
        },
        dispose() {
            if (!done) {
                state.destroy();
                done = true;
            }
        },
    };
}
export function sameCapabilityRun(a: TrustedCapabilityRun, b: TrustedCapabilityRun): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}
