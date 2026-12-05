import type { TrustedCapabilityRun } from '../../../shared/vault-disclosure';
interface LiveRun {
    id: string;
    chatId: string;
    subChatId: string;
    parentRunId: string | null;
    provider: string;
    ownerEpoch: number;
    status: string;
    target: string;
}
/** The registry supplies actual active in-process rows, never model-supplied
 * identities or stale durable history. This resolver never opens a database. */
export function createTrustedCapabilityRunResolver(options: {
    registry(): {
        isFenced(): boolean;
        listActive(): LiveRun[];
    };
    identity(): {
        serverId: string;
        profileId: string;
        ownerId: string;
    };
}) {
    return async (runId: string): Promise<TrustedCapabilityRun | null> => {
        const registry = options.registry();
        if (registry.isFenced())
            return null;
        const live = new Map(registry.listActive().map(row => [row.id, row])), row = live.get(runId);
        if (!row)
            return null;
        const ancestry: LiveRun[] = [], seen = new Set<string>();
        let cursor: LiveRun | undefined = row;
        while (cursor) {
            if (seen.has(cursor.id) || ancestry.length >= 8 || !['accepted', 'running'].includes(cursor.status) || cursor.ownerEpoch !== row.ownerEpoch || cursor.chatId !== row.chatId)
                return null;
            ancestry.unshift(cursor);
            seen.add(cursor.id);
            if (!cursor.parentRunId)
                break;
            cursor = live.get(cursor.parentRunId);
            if (!cursor)
                return null;
        }
        if (!ancestry.length || registry.isFenced())
            return null;
        return { ...options.identity(), taskId: ancestry[0].id, runId: row.id, chatId: row.chatId, subChatId: row.subChatId, providerId: row.provider, agentLineage: ancestry.map(r => r.id), agentName: row.target === 'subagent' ? `Subagent ${row.provider}` : row.provider, ownerEpoch: row.ownerEpoch };
    };
}
