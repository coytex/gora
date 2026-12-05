import { validatePageSpaceMove } from "./page-relations";
import { revisionConflict } from "./revision-conflict"
import { eq, asc, isNull, isNotNull, and, inArray } from "drizzle-orm";
import { getRunRegistry } from "../runs/registry";
import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { getRuntime } from "../../runtime";
import { getDatabase, getLocalDatabasePath } from "../db";
import { chats, contentSpaces, diaryEntries, diaryFolders, diaryHistory } from "../db/schema";
import { updateDiaryFolder } from "./diary";
import { broadcastLifeChanged } from "./broadcast";
import { tm } from "../i18n";
export const DEFAULT_DIARY_SPACE_ID = "diary-default";
/** The former notes vault, migrated into this space by migration 0053. */
export const NOTES_SPACE_ID = "notes-default";
/**
 * The «Заметки» space for quick captures (the lock-screen «new note» tool).
 * Migration 0053 creates it; this restores it if the owner deleted it since.
 */
export function ensureNotesSpace() {
    const db = getDatabase();
    const existing = db.select().from(contentSpaces).where(eq(contentSpaces.id, NOTES_SPACE_ID)).get();
    if (existing && !existing.deletedAt) return existing;
    if (existing) {
        const restored = db.update(contentSpaces).set({ deletedAt: null, updatedAt: new Date() }).where(eq(contentSpaces.id, NOTES_SPACE_ID)).returning().get()!;
        broadcastLifeChanged("diary", "space_update");
        return restored;
    }
    const row = db.insert(contentSpaces).values({ id: NOTES_SPACE_ID, name: tm("seededNames.notesSpace"), description: tm("seededNames.notesSpaceDescription") }).returning().get();
    broadcastLifeChanged("diary", "space_create");
    return row;
}
export function listDocumentSpaces() { return getDatabase().select().from(contentSpaces).where(isNull(contentSpaces.deletedAt)).orderBy(asc(contentSpaces.position), asc(contentSpaces.createdAt)).all(); }
export type SpaceIdentity = {
    icon?: string | null;
    color?: string | null;
    defaultAgentId?: string | null;
    defaultProvider?: string | null;
    defaultModel?: string | null;
};
export function createDocumentSpace(input: {
    name: string;
    description?: string;
    instructions?: string;
} & SpaceIdentity) {
    const max = getDatabase().select({ position: contentSpaces.position }).from(contentSpaces).orderBy(asc(contentSpaces.position)).all().at(-1)?.position ?? 0;
    const row = getDatabase().insert(contentSpaces).values({ ...input, position: max + 1 }).returning().get();
    broadcastLifeChanged("diary", "space_create");
    return row;
}
export function updateDocumentSpace(input: {
    id: string;
    name?: string;
    description?: string;
    instructions?: string;
    position?: number;
} & SpaceIdentity) {
    const { id, ...patch } = input;
    const row = getDatabase().update(contentSpaces).set({ ...patch, updatedAt: new Date() }).where(and(eq(contentSpaces.id, id), isNull(contentSpaces.deletedAt))).returning().get();
    if (!row)
        throw new Error("Space not found");
    broadcastLifeChanged("diary", "space_update");
    return row;
}
/**
 * Deleting a space. Its chats are archived with it and come back with it, never moved into another space.
 * `withContents`: pages and folders go to the trash together with the space (restoring the space brings them back);
 * otherwise they move to `moveToSpaceId` (default «Дневник»).
 */
export function deleteDocumentSpace(input: {
    id: string;
    moveToSpaceId?: string;
    withContents?: boolean;
}) {
    if (input.id === DEFAULT_DIARY_SPACE_ID)
        throw new Error("Default space cannot be deleted");
    const db = getDatabase();
    const withContents = !!input.withContents;
    const target = input.moveToSpaceId ?? DEFAULT_DIARY_SPACE_ID;
    if (!withContents) {
        if (target === input.id || !db.select().from(contentSpaces).where(eq(contentSpaces.id, target)).get())
            throw new Error("Invalid destination space");
        validateDiaryLocation(target);
    }
    // A turn still answering in one of the space's chats ends before the chat is archived.
    const spaceChats = db.select().from(chats).where(and(eq(chats.documentSpaceId, input.id), eq(chats.kind, "document"))).all();
    try {
        const registry = getRunRegistry();
        const ids = new Set(spaceChats.map(chat => chat.id));
        for (const run of registry.listActive())
            if (run.chatId && ids.has(run.chatId)) registry.cancel(run.id, "Space deleted");
    } catch { /* no registry here: nothing is running */ }
    const now = new Date();
    db.transaction(tx => {
        const entries = tx.select().from(diaryEntries).where(eq(diaryEntries.spaceId, input.id)).all();
        const folders = tx.select().from(diaryFolders).where(eq(diaryFolders.spaceId, input.id)).all();
        if (!withContents)
            validatePageSpaceMove(entries.map(entry => entry.id), target);
        const archivedChats = spaceChats.filter(chat => !chat.archivedAt && !chat.deletedAt).map(chat => ({ id: chat.id }));
        tx.insert(diaryHistory).values({ entryId: "space:" + input.id, revision: Date.now(), snapshot: JSON.stringify({ mode: withContents ? "trash" : "move", entries, folders, chats: archivedChats }) }).run();
        for (const entry of entries) {
            tx.insert(diaryHistory).values({ entryId: entry.id, revision: entry.revision, snapshot: JSON.stringify(entry) }).run();
            if (withContents) tx.update(diaryEntries).set({ deletedAt: entry.deletedAt ?? now, revision: entry.revision + 1 }).where(eq(diaryEntries.id, entry.id)).run();
            else tx.update(diaryEntries).set({ spaceId: target, revision: entry.revision + 1 }).where(eq(diaryEntries.id, entry.id)).run();
        }
        if (archivedChats.length)
            tx.update(chats).set({ archivedAt: now, updatedAt: now }).where(inArray(chats.id, archivedChats.map(chat => chat.id))).run();
        for (const folder of folders) {
            if (withContents) tx.update(diaryFolders).set({ deletedAt: folder.deletedAt ?? now, revision: folder.revision + 1 }).where(eq(diaryFolders.id, folder.id)).run();
            else tx.update(diaryFolders).set({ spaceId: target, revision: folder.revision + 1 }).where(eq(diaryFolders.id, folder.id)).run();
        }
        tx.update(contentSpaces).set({ deletedAt: now }).where(eq(contentSpaces.id, input.id)).run();
    });
    broadcastLifeChanged("diary", "space_delete");
    return { success: true };
}
export function validateDiaryLocation(spaceId: string, folderId?: string | null) {
    const db = getDatabase();
    const space = db.select().from(contentSpaces).where(eq(contentSpaces.id, spaceId)).get();
    if (!space || space.deletedAt)
        throw new Error("Space not found");
    if (folderId) {
        const folder = db.select().from(diaryFolders).where(eq(diaryFolders.id, folderId)).get();
        if (!folder || folder.deletedAt) throw new Error("Folder not found");
        if (folder.spaceId !== spaceId)
            throw new Error("Folder belongs to another space");
    }
}
export type DiaryDraft = {
    entryId: string;
    contentMarkdown: string;
    baseRevision: number;
    version: number;
    title?: string;
    updatedAt?: number;
};
export function diaryDraftScope() {
    // The digest keeps the shape of the days when a server database could be selected
    // (always mode "local", no url now), so existing recovery drafts and space sources stay reachable.
    return createHash("sha256").update(JSON.stringify({ path: getLocalDatabasePath(), mode: "local", url: null })).digest("hex").slice(0, 16);
}
function draftPath(entryId: string) {
    const scope = diaryDraftScope();
    const root = join(getRuntime().host.paths.userData, "diary-recovery", scope);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    return join(root, createHash("sha256").update(entryId).digest("hex") + ".json");
}
export function getDiaryDraft(entryId: string): DiaryDraft | null { try {
    return JSON.parse(readFileSync(draftPath(entryId), "utf8"));
}
catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return null;
    throw e;
} }
export function saveDiaryDraft(input: DiaryDraft) { const old = getDiaryDraft(input.entryId); if (old && old.version > input.version)
    return old; const path = draftPath(input.entryId); const draft = { ...input, updatedAt: Date.now() }; writeFileSync(path + ".tmp", JSON.stringify(draft), { mode: 0o600 }); renameSync(path + ".tmp", path); return draft; }
export function deleteDiaryDraft(entryId: string, version?: number) { const draft = getDiaryDraft(entryId); if (version !== undefined && draft?.version !== version)
    return { success: false }; try {
    unlinkSync(draftPath(entryId));
}
catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        throw e;
} ; return { success: true }; }
export function listDiaryHistory(entryId: string) { return getDatabase().select().from(diaryHistory).where(eq(diaryHistory.entryId, entryId)).orderBy(asc(diaryHistory.revision)).all(); }
export function listDiaryFolderHistory(folderId: string) { return listDiaryHistory("folder:" + folderId); }
export function restoreDiaryFolder(input: {
    id: string;
    historyId: string;
    expectedRevision: number;
}) {
    const db = getDatabase();
    const history = db.select().from(diaryHistory).where(eq(diaryHistory.id, input.historyId)).get();
    if (!history || history.entryId !== "folder:" + input.id)
        throw new Error("Folder history not found");
    const snapshot = JSON.parse(history.snapshot);
    return updateDiaryFolder({ id: input.id, deletedAt: null, expectedRevision: input.expectedRevision, name: snapshot.name, spaceId: snapshot.spaceId, parentId: snapshot.parentId, icon: snapshot.icon, position: snapshot.position, hiddenFromList: !!snapshot.hiddenFromList });
}
export function restoreDocumentSpace(input: {
    id: string;
    historyId: string;
}) {
    const db = getDatabase();
    const history = db.select().from(diaryHistory).where(eq(diaryHistory.id, input.historyId)).get();
    if (!history || history.entryId !== "space:" + input.id)
        throw new Error("Space history not found");
    const snapshot = JSON.parse(history.snapshot) as {
        mode?: "trash" | "move";
        entries: Array<{
            id: string;
            revision: number;
            deletedAt?: unknown;
        }>;
        folders: Array<{
            id: string;
            revision: number;
            deletedAt?: unknown;
        }>;
        chats: Array<{
            id: string;
        }>;
    };
    const trashed = snapshot.mode === "trash";
    db.transaction(tx => {
        for (const entry of snapshot.entries) {
            const current = tx.select().from(diaryEntries).where(eq(diaryEntries.id, entry.id)).get();
            if (!current || current.revision !== entry.revision + 1)
                throw revisionConflict();
        }
        for (const folder of snapshot.folders) {
            const current = tx.select().from(diaryFolders).where(eq(diaryFolders.id, folder.id)).get();
            if (!current || current.revision !== folder.revision + 1)
                throw revisionConflict();
        }
        tx.update(contentSpaces).set({ deletedAt: null }).where(eq(contentSpaces.id, input.id)).run();
        // Pages and folders the owner had already trashed stay trashed; the rest of a trashed space comes back.
        for (const entry of snapshot.entries)
            tx.update(diaryEntries).set({ spaceId: input.id, revision: entry.revision + 2, ...(trashed && !entry.deletedAt ? { deletedAt: null } : {}) }).where(eq(diaryEntries.id, entry.id)).run();
        for (const folder of snapshot.folders)
            tx.update(diaryFolders).set({ spaceId: input.id, revision: folder.revision + 2, ...(trashed && !folder.deletedAt ? { deletedAt: null } : {}) }).where(eq(diaryFolders.id, folder.id)).run();
        // Chats were archived with the space (and stayed in it): they come back as active chats.
        for (const chat of snapshot.chats ?? [])
            tx.update(chats).set({ archivedAt: null, documentSpaceId: input.id }).where(and(eq(chats.id, chat.id), isNull(chats.deletedAt))).run();
    });
    broadcastLifeChanged("diary", "space_restore");
    return { success: true };
}

export function diaryOrganizationTrash() { const db = getDatabase(); return { spaces: db.select().from(contentSpaces).where(isNotNull(contentSpaces.deletedAt)).all(), folders: db.select().from(diaryFolders).where(isNotNull(diaryFolders.deletedAt)).all() } }
