import { fileURLToPath, pathToFileURL } from "node:url";
import { getRuntime } from "../../runtime";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { dirname, basename, join, extname } from "node:path";
import { createDiaryEntry, getDiaryEntry, listDiaryFolders, listDiaryEntries } from "./diary";
import { assetUrl, DIARY_ATTACHMENT_KIND, getAssetStore, parseAssetUrl } from "../assets/service";
import { DIARY_IMPORT_OWNER } from "../assets/ids";
import { safeFileName } from "../assets/confine";
import {
    collectMarkdownAssetRefs,
    confinedAsset,
    insideCode,
    isExternalReference,
    literalCodeRanges,
    MARKDOWN_IMAGE_REF,
    rewriteMarkdownAssetRefs,
} from "./markdown-refs";
export { confinedAsset };
/** Bytes behind an attachment reference: a legacy `file://` URL or a `gora-asset://` id (S15). */
function attachmentSourcePath(url: string): string {
    const assetId = parseAssetUrl(url);
    if (!assetId) return fileURLToPath(url);
    const file = getAssetStore().resolveFile(assetId);
    if (!file) throw new Error(`Attachment asset ${assetId} is unavailable`);
    return file.path;
}
export function importMarkdownFile(path: string, input: {
    spaceId?: string;
    folderId?: string | null;
}) {
    if (extname(path).toLowerCase() !== ".md")
        throw new Error("Only Markdown files are supported");
    let content = readFileSync(path, "utf8");
    const { assets, warnings } = collectMarkdownAssetRefs(content, dirname(path));
    // Every accepted local asset is copied before creating a successful entry.
    const root = join(getRuntime().host.paths.userData, "diary-import-assets", crypto.randomUUID());
    mkdirSync(root, { recursive: true });
    let n = 0;
    const copied = new Map<string,string>();
    for (const [ref, source] of assets) {
        const dest = join(root, `${n++}-${basename(source)}`);
        copyFileSync(source, dest);
        copied.set(ref,pathToFileURL(dest).href);
    }
    content = rewriteMarkdownAssetRefs(content, ref => copied.get(ref) ?? null);
    return { entry: createDiaryEntry({ ...input, title: basename(path, ".md"), contentMarkdown: content }), warnings };
}
/**
 * Import a Markdown document by content (server half of `diary.markdownImport`,
 * S16): the desktop read the file next to its pictures and uploaded those as
 * assets; `assets` maps each relative reference to the URL that now serves
 * it (`gora-asset://<id>`). Absolute/`file:` references and relative ones
 * without an upload are reported like the on-disk importer does.
 */
export function importMarkdownContent(file: { name: string; content: string; assets?: ReadonlyMap<string, string> | Record<string, string> }, input: {
    spaceId?: string;
    folderId?: string | null;
}) {
    if (extname(file.name).toLowerCase() !== ".md")
        throw new Error("Only Markdown files are supported");
    const resolved = file.assets instanceof Map ? file.assets : new Map(Object.entries(file.assets ?? {}));
    const warnings: string[] = [];
    const code = literalCodeRanges(file.content);
    file.content.replace(MARKDOWN_IMAGE_REF, (full, _alt: string, ref: string, offset: number) => {
        if (insideCode(code, offset, full.length) || resolved.has(ref)) return full;
        if (isExternalReference(ref)) {
            if (ref.startsWith("/") || /^file:/i.test(ref)) warnings.push(`Unsupported absolute asset: ${ref}`);
        } else warnings.push(`Missing asset: ${ref}`);
        return full;
    });
    const content = rewriteMarkdownAssetRefs(file.content, ref => resolved.get(ref) ?? null);
    return { entry: createDiaryEntry({ ...input, title: basename(file.name, ".md"), contentMarkdown: content }), warnings };
}
/**
 * `diary.importMarkdownFiles`: every referenced upload must be a committed
 * import asset (kind diary-attachment, owner diary-import) before an entry
 * is created; the entry then references it as `gora-asset://<id>`.
 */
export function importMarkdownUploads(files: Array<{ name: string; content: string; assets?: Array<{ ref: string; uploadId: string }> }>, input: {
    spaceId?: string;
    folderId?: string | null;
}) {
    const store = getAssetStore();
    const entries: ReturnType<typeof importMarkdownContent>[] = [];
    for (const file of files) {
        const assets = new Map<string, string>();
        for (const { ref, uploadId } of file.assets ?? []) {
            const record = store.get(uploadId);
            if (!record || record.deletedAt !== null) throw new Error(`Uploaded asset ${uploadId} for "${file.name}" not found`);
            if (record.kind !== DIARY_ATTACHMENT_KIND || record.ownerType !== DIARY_IMPORT_OWNER) throw new Error(`Uploaded asset ${uploadId} is not a Markdown import asset`);
            assets.set(ref, assetUrl(record.id));
        }
        entries.push(importMarkdownContent({ name: file.name, content: file.content, assets }, input));
    }
    return { canceled: false as const, entries };
}
export async function pickImportMarkdown(input: {
    spaceId?: string;
    folderId?: string | null;
}) {
    const picked = await getRuntime().native.pickFiles({ multiple: true, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (!picked)
        return { canceled: true, entries: [] };
    return { canceled: false, entries: picked.map(path => importMarkdownFile(path, input)) };
}
export function exportMarkdownFile(entryId: string, path: string) {
    const entry = getDiaryEntry(entryId);
    if (!entry || entry.deletedAt)
        throw new Error("Entry not found");
    let content = entry.contentMarkdown ?? entry.content;
    let n = 0;
    const code=literalCodeRanges(content);
    content = content.replace(/!\[([^\]]*)\]\(((?:file|gora-asset):\/\/[^)]+)\)/g, (_full, alt, url, offset) => { if(insideCode(code,offset,_full.length))return _full; const source = attachmentSourcePath(url); const name = `${n++}-${basename(source)}`; const assets = join(dirname(path), "assets", basename(path, ".md")); mkdirSync(assets, { recursive: true }); copyFileSync(source, join(assets, name)); return `![${alt}](assets/${basename(path, ".md")}/${name})`; });
    const attachments = JSON.parse(entry.attachments ?? "[]") as Array<{
        name?: string;
        url?: string;
        type?: string;
    }>;
    for (const attachment of attachments) {
        if (!attachment.url || !/^(?:file|gora-asset):\/\//i.test(attachment.url) || content.includes(attachment.url))
            continue;
        const source = attachmentSourcePath(attachment.url);
        const name = `${n++}-${basename(source)}`;
        const assets = join(dirname(path), "assets", basename(path, ".md"));
        mkdirSync(assets, { recursive: true });
        copyFileSync(source, join(assets, name));
        content += `\n\n[${attachment.name ?? basename(source)}](assets/${basename(path, ".md")}/${name})`;
    }
    // Do not report success until all referenced attachments were copied.
    writeFileSync(path, content, "utf8");
    return { success: true, path };
}
/** File-system safe name for an exported entry or folder (never empty). */
function safeName(name: string) { return name.replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+$/, "_") || "Untitled"; }
export type PortableMarkdownFile = { path: string; content: string; assets: Array<{ path: string; assetId: string }> };
/**
 * Portable rendering of one entry (server half of `diary.markdownExport`):
 * the Markdown with `gora-asset://` pictures/attachments rewritten to
 * `assets/<base>/<n>-<name>` and the list of asset ids the desktop downloads
 * into those paths. Legacy `file://` references (bytes on the original Mac)
 * are not portable and are reported, not rewritten.
 */
export function renderPortableMarkdown(entryId: string, base: string) {
    const entry = getDiaryEntry(entryId);
    if (!entry || entry.deletedAt)
        throw new Error("Entry not found");
    const store = getAssetStore();
    const assets: Array<{ path: string; assetId: string }> = [];
    const warnings: string[] = [];
    let n = 0;
    const place = (url: string): string | null => {
        const assetId = parseAssetUrl(url);
        const record = assetId ? store.get(assetId) : null;
        if (!record || record.deletedAt !== null || record.relativePath === null) {
            warnings.push(`Attachment is not available on this runtime: ${url}`);
            return null;
        }
        const name = `${n++}-${safeFileName(record.name)}`;
        const path = `assets/${base}/${name}`;
        assets.push({ path, assetId: record.id });
        return path;
    };
    let content = entry.contentMarkdown ?? entry.content;
    const code = literalCodeRanges(content);
    content = content.replace(/!\[([^\]]*)\]\(((?:file|gora-asset):\/\/[^)]+)\)/g, (full, alt, url, offset) => {
        if (insideCode(code, offset, full.length)) return full;
        const path = place(url);
        return path === null ? full : `![${alt}](${path})`;
    });
    const attachments = JSON.parse(entry.attachments ?? "[]") as Array<{ name?: string; url?: string }>;
    for (const attachment of attachments) {
        if (!attachment.url || !/^(?:file|gora-asset):\/\//i.test(attachment.url) || content.includes(attachment.url))
            continue;
        const path = place(attachment.url);
        if (path !== null) content += `\n\n[${attachment.name ?? basename(path)}](${path})`;
    }
    return { content, assets, warnings };
}
/** Entries of a space (or of one folder subtree) with their export directory, as `pickExportMarkdown` lays them out. */
function* iterateExportEntries(input: { spaceId?: string; folderId?: string }) {
    const folders = listDiaryFolders({ spaceId: input.spaceId });
    const byId = new Map<string, typeof folders[number]>(folders.map(f => [f.id, f]));
    function folderPath(id: string | null): string[] { if (!id)
        return []; const seen = new Set<string>(); const names: string[] = []; let cursor = id; while (cursor) {
        if (seen.has(cursor))
            throw new Error("Folder cycle");
        seen.add(cursor);
        const folder = byId.get(cursor);
        if (!folder)
            break;
        names.unshift(safeName(folder.name) + "-" + folder.id.slice(0, 8));
        if (cursor === input.folderId)
            break;
        cursor = folder.parentId ?? "";
    } return names; }
    let offset = 0;
    for (;;) {
        const entries = listDiaryEntries({ spaceId: input.spaceId, offset, limit: 1000, includeHidden: true });
        if (!entries.length)
            break;
        for (const entry of entries) {
            if (input.folderId) {
                let cursor = entry.folderId;
                const seen = new Set<string>();
                while (cursor && cursor !== input.folderId && !seen.has(cursor)) {
                    seen.add(cursor);
                    cursor = byId.get(cursor)?.parentId ?? null;
                }
                if (cursor !== input.folderId)
                    continue;
            }
            yield { entry, dir: folderPath(entry.folderId) };
        }
        offset += entries.length;
    }
}
/**
 * `diary.exportMarkdownBundle`: the files `pickExportMarkdown` would write,
 * as content plus asset ids, relative to the destination the desktop picks.
 * `baseName` (single entry) is the file name the owner chose in the save
 * dialog, so the asset folder matches it like the local export.
 */
export function exportMarkdownBundle(input: { entryId?: string; spaceId?: string; folderId?: string; baseName?: string }): { files: PortableMarkdownFile[]; warnings: string[] } {
    if (input.entryId) {
        const entry = getDiaryEntry(input.entryId);
        if (!entry || entry.deletedAt)
            throw new Error("Entry not found");
        const base = safeName(basename(input.baseName ?? entry.title, ".md"));
        const rendered = renderPortableMarkdown(entry.id, base);
        return { files: [{ path: `${base}.md`, content: rendered.content, assets: rendered.assets }], warnings: rendered.warnings };
    }
    if (!input.spaceId && !input.folderId)
        throw new Error("Select entry, folder or space");
    const files: PortableMarkdownFile[] = [];
    const warnings: string[] = [];
    for (const { entry, dir } of iterateExportEntries(input)) {
        const base = safeName(entry.title) + "-" + entry.id;
        const rendered = renderPortableMarkdown(entry.id, base);
        files.push({
            path: [...dir, `${base}.md`].join("/"),
            content: rendered.content,
            assets: rendered.assets.map(asset => ({ path: [...dir, asset.path].join("/"), assetId: asset.assetId })),
        });
        warnings.push(...rendered.warnings);
    }
    return { files, warnings };
}
export async function pickExportMarkdownEntry(entryId: string) { const entry = getDiaryEntry(entryId); if (!entry)
    throw new Error("Entry not found"); const picked = await getRuntime().native.saveFile({ defaultPath: entry.title.replace(/[\\/:*?"<>|]/g, "_") + ".md", filters: [{ name: "Markdown", extensions: ["md"] }] }); if (!picked)
    return { canceled: true }; return { canceled: false, ...exportMarkdownFile(entryId, picked) }; }
export async function pickExportMarkdown(input: {
    entryId?: string;
    spaceId?: string;
    folderId?: string;
}) {
    if (input.entryId)
        return pickExportMarkdownEntry(input.entryId);
    if (!input.spaceId && !input.folderId)
        throw new Error("Select entry, folder or space");
    const root = await getRuntime().native.pickDirectory({ createDirectory: true });
    if (!root)
        return { canceled: true };
    let count = 0;
    for (const { entry, dir: names } of iterateExportEntries(input)) {
        const dir = join(root, ...names);
        mkdirSync(dir, { recursive: true });
        exportMarkdownFile(entry.id, join(dir, safeName(entry.title) + "-" + entry.id + ".md"));
        count++;
    }
    return { canceled: false, success: true, count, path: root };
}
