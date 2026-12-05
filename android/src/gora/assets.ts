import {bridge} from '../native';
import type {FileEntry} from './files';
import type {IconName} from '../icons';

/**
 * 2.0.0-beta.40 files an agent sent to the chat (contract C2): `[name](gora-asset://<id>)` in its reply is a chat file in the server's
 * asset store (`GET /assets/<id>`, any type). The phone reads its card data with `getAssetInfo` and opens it by type; the native
 * file layer takes `asset:<id>` wherever it takes a drive path (open, share, save, in-app PDF), so one cache and one set of intents serve both.
 */
export type AssetInfo = {id: string; name: string; mime: string; size: number; kind?: string | null};
export type ResolvedPath = {assetId: string; name: string; mime: string; size: number} | {error: 'not_found' | 'outside' | 'too_large'};

export const ASSET_LINK = /\[([^\]\n]+)\]\(gora-asset:\/\/([A-Za-z0-9_-]+)\)/u;
export const assetPath = (id: string) => `asset:${id}`;
/** A drive-like entry for the native viewers (PdfScreen takes a FileEntry). */
export const entryOf = (info: AssetInfo): FileEntry => ({name: info.name, path: assetPath(info.id), kind: 'file', size: info.size, mtimeMs: 0, mime: info.mime});

const infos = new Map<string, Promise<AssetInfo>>();
/** Card data by asset id (kept for the session; a failed lookup is not cached, so Повторить asks again). */
export function assetInfo(id: string): Promise<AssetInfo> {
  const hit = infos.get(id); if (hit) return hit;
  const task = bridge.getAssetInfo(id).catch(failure => {infos.delete(id); throw failure;});
  infos.set(id, task); return task;
}
export const forgetAssetInfos = () => infos.clear();

const TEXT_NAME = /\.(md|markdown|txt|json|csv|tsv|log|ya?ml|toml|ini|xml|html?|css|sql|sh|diff|patch)$/iu;
export type OpenKind = 'text' | 'pdf' | 'image' | 'external';
/** How a card opens: text/markdown/json in the viewer sheet (small ones), PDF in the in-app viewer, the rest in another app. */
export function openKindOf(info: Pick<AssetInfo, 'name' | 'mime' | 'size'>, canPdf = true): OpenKind {
  const mime = info.mime.toLowerCase();
  if ((mime.startsWith('image/') && !mime.includes('svg') || (!mime.startsWith('image/') && /\.(png|jpe?g|gif|webp|bmp|heic)$/iu.test(info.name))) && info.size <= 16 * 1024 * 1024) return 'image';
  if ((mime === 'application/pdf' || /\.pdf$/iu.test(info.name)) && canPdf) return 'pdf';
  const text = mime.startsWith('text/') || mime === 'application/json' || mime.endsWith('+json') || (mime === 'application/octet-stream' && TEXT_NAME.test(info.name));
  return text && info.size <= 2 * 1024 * 1024 ? 'text' : 'external';
}
export const isMarkdown = (info: Pick<AssetInfo, 'name' | 'mime'>) => /markdown/iu.test(info.mime) || /\.(md|markdown)$/iu.test(info.name);
export function iconOf(info: Pick<AssetInfo, 'name' | 'mime'>): IconName {
  const mime = info.mime.toLowerCase(), name = info.name.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'volume';
  if (/\.(zip|tar|gz|tgz|7z|rar|apk)$/u.test(name)) return 'archive';
  return 'file';
}
/** «PDF», «Markdown», «ZIP»… the short type label shown under the file name. */
export function typeLabel(info: Pick<AssetInfo, 'name' | 'mime'>): string {
  const ext = /\.([A-Za-z0-9]{1,8})$/u.exec(info.name)?.[1];
  if (ext) return ext.toLowerCase() === 'md' ? 'Markdown' : ext.toUpperCase();
  return info.mime.split('/').pop()?.toUpperCase() || 'Файл';
}

/** An absolute path on the server the agent wrote into its text: `/srv/…/report.pdf`, a file name with an extension at the end. */
export const SERVER_PATH = /(?<![\w/.:~-])\/(?:srv|home|root|opt|tmp|var|mnt|data|Users)\/[^\s`'"<>()[\]|]*[^\s`'"<>()[\]|.,;:!?]\.[A-Za-z0-9]{1,8}(?![\w/-])/gu;
export const isServerPath = (value: string) => /^\/(?:srv|home|root|opt|tmp|var|mnt|data|Users)\/[^\s`'"<>|]*\.[A-Za-z0-9]{1,8}$/u.test(value);
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export const RESOLVE_ERRORS: Record<string, string> = {
  not_found: 'Файл не найден на сервере: возможно, его уже удалили.',
  outside: 'Этот файл лежит вне папок беседы, Gora его не откроет.',
  too_large: 'Файл слишком большой, чтобы открыть его с телефона.',
};

/**
 * A bare name in `code` (no folder) is a file only when it is one of the well-known project files; `console.log`, `res.json`, `os.sh`
 * are code, and a chip that answers «не найден» would make the answer worse to read.
 */
const KNOWN_FILES = /^(?:(?:readme|changelog|contributing|license|todo|agents|claude)\.(?:md|txt)|(?:package|package-lock|tsconfig|composer)\.json)$/iu;
/** `wiki.org/page.html`, `github.com/u/r.git`: the first segment is a host, not a folder. */
const HOST_FIRST = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|org|net|io|dev|app|ai|co|me|info|edu|gov|xyz|ru|su|de|uk|us|рф)\//iu;
const SEGMENT = String.raw`[A-Za-z0-9Ѐ-ӿ_][A-Za-z0-9Ѐ-ӿ_.-]*`;
/** A path relative to the project in the agent's text: `docs/plan.md`, `./out/report.pdf`, `Входящие/чат/фото.png` (at least one folder, a letter-led extension). */
export const RELATIVE_PATH = new RegExp(String.raw`(?<![A-Za-z0-9Ѐ-ӿ_/.:~@#%-])(?:\.{1,2}\/)?${SEGMENT}(?:\/${SEGMENT})+\.[A-Za-z][A-Za-z0-9]{0,7}(?![A-Za-z0-9Ѐ-ӿ_/-])`, 'gu');
const RELATIVE_ONLY = new RegExp(String.raw`^(?:\.{1,2}\/)?${SEGMENT}(?:\/${SEGMENT})*\.[A-Za-z][A-Za-z0-9]{0,7}$`, 'u');
export function isRelativePath(value: string): boolean {
  if (!RELATIVE_ONLY.test(value) || /^[a-z][a-z0-9+.-]*:/iu.test(value)) return false;
  if (HOST_FIRST.test(value)) return false;
  return value.includes('/') || KNOWN_FILES.test(value);
}
/** `<project>/<relative>` with `.` and `..` folded; null when it climbs out of the project. */
export function joinProjectPath(project: string, relative: string): string | null {
  const parts = project.replace(/\/+$/u, '').split('/');
  const base = parts.length;
  for (const part of relative.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {if (parts.length <= base) return null; parts.pop(); continue;}
    parts.push(part);
  }
  return parts.join('/');
}
