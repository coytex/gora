import {isValidElement, type ComponentType, type ReactNode} from 'react';

/**
 * 2.0.0-beta.41: «вернуть туда, где был». The tab stacks hold React elements, which cannot be saved, so the screens that can be
 * reopened from an id (the chats) register a small serialisable descriptor; the stack reports descriptors, the snapshot below is kept
 * in memory (it survives the lock/PIN screens, which unmount the tabs) and, encrypted by the native vault, across a cold start.
 * Only ids and titles are saved; a task keeps its ids and short scalar fields (the screen refetches the rest), never nested data.
 */
export type ScreenDescriptor =
  | {kind: 'hub'}
  | {kind: 'chat'; chatId: string; subChatId?: string | null; title: string}
  | {kind: 'project'; projectId: string; name: string}
  | {kind: 'task'; task: Record<string, unknown>; project: string; fromProject?: boolean};
export type LiveRef = {key: string; subChatId: string};
export type NavSnapshot = {v: 1; at: number; tab: string; stacks: Record<string, ScreenDescriptor[]>; live: LiveRef[]};

/** A snapshot older than this is not restored: the owner left on purpose. */
export const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENCODED = 60000;
const MAX_TASK = 12000;
const MAX_FIELD = 200;
/** The scalar fields of a task, cut short: enough to open the screen at once; the screen loads the rest from the server. */
export function slimTask(task: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(task)) {
    if (typeof value === 'string') out[name] = value.length > MAX_FIELD ? value.slice(0, MAX_FIELD) : value;
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) out[name] = value;
  }
  return out;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 600;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Keeps a descriptor only when every field has the expected shape (a snapshot comes from disk, possibly from another build). */
export function cleanDescriptor(value: unknown): ScreenDescriptor | null {
  if (!isObject(value)) return null;
  switch (value.kind) {
    case 'hub': return {kind: 'hub'};
    case 'chat': return isText(value.chatId) && typeof value.title === 'string' && value.title.length <= 600 && (value.subChatId == null || isText(value.subChatId))
      ? {kind: 'chat', chatId: value.chatId, subChatId: (value.subChatId as string | null | undefined) ?? null, title: value.title} : null;
    case 'project': return isText(value.projectId) && typeof value.name === 'string' && value.name.length <= 600 ? {kind: 'project', projectId: value.projectId, name: value.name} : null;
    case 'task': return isObject(value.task) && isText(value.task.id) && isText(value.task.taskChatId) && isText(value.task.projectId) && typeof value.project === 'string' && value.project.length <= 600 && JSON.stringify(slimTask(value.task)).length <= MAX_TASK
      ? {kind: 'task', task: slimTask(value.task), project: value.project, fromProject: value.fromProject === true} : null;
    default: return null;
  }
}

export function encodeSnapshot(snapshot: NavSnapshot): string {
  const text = JSON.stringify(snapshot);
  if (text.length <= MAX_ENCODED) return text;
  // Too big (huge task objects): keep the tab and the chats that fit by dropping task screens.
  const slim: NavSnapshot = {...snapshot, stacks: Object.fromEntries(Object.entries(snapshot.stacks).map(([tab, screens]) => [tab, screens.filter(screen => screen.kind !== 'task')]))};
  return JSON.stringify(slim);
}

export function decodeSnapshot(text: string | null | undefined, tabs: readonly string[], now = Date.now()): NavSnapshot | null {
  if (!text || text.length > MAX_ENCODED * 2) return null;
  let raw: unknown;
  try {raw = JSON.parse(text);} catch {return null;}
  if (!isObject(raw) || raw.v !== 1 || typeof raw.at !== 'number' || now - raw.at > SNAPSHOT_TTL_MS || raw.at - now > 60000) return null;
  const tab = typeof raw.tab === 'string' && tabs.includes(raw.tab) ? raw.tab : 'home';
  const stacks: Record<string, ScreenDescriptor[]> = {};
  if (isObject(raw.stacks)) for (const id of tabs) {
    const list = raw.stacks[id];
    const screens = Array.isArray(list) ? list.slice(0, 6).map(cleanDescriptor).filter((item): item is ScreenDescriptor => !!item) : [];
    if (screens.length) stacks[id] = screens;
  }
  const live = Array.isArray(raw.live) ? raw.live.slice(0, 8).filter((item): item is LiveRef => isObject(item) && isText(item.key) && isText(item.subChatId)).map(item => ({key: item.key, subChatId: item.subChatId})) : [];
  return {v: 1, at: raw.at, tab, stacks, live};
}

// ---- registry: element <-> descriptor ------------------------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Describe = (props: any) => ScreenDescriptor | null;
type Build = (descriptor: never) => ReactNode;
const describers = new Map<unknown, Describe>();
const builders = new Map<ScreenDescriptor['kind'], Build>();
export function registerScreen<P>(component: ComponentType<P>, describe: (props: P) => ScreenDescriptor | null) {describers.set(component, describe as Describe);}
export function registerBuilder<K extends ScreenDescriptor['kind']>(kind: K, build: (descriptor: Extract<ScreenDescriptor, {kind: K}>) => ReactNode) {builders.set(kind, build as unknown as Build);}
/** The descriptor of a pushed screen, or null when that screen cannot be reopened from saved data. */
export function describeElement(element: ReactNode): ScreenDescriptor | null {
  if (!isValidElement(element)) return null;
  const describe = describers.get(element.type);
  if (!describe) return null;
  try {return cleanDescriptor(describe(element.props));} catch {return null;}
}
/** Chats whose screen was brought back by a restore: if one turns out to be gone, that screen closes instead of showing an error. */
const restoredChats = new Set<string>();
export const consumeRestored = (chatId: string | null | undefined): boolean => !!chatId && restoredChats.delete(chatId);
export function buildScreen(descriptor: ScreenDescriptor): ReactNode | null {
  if (descriptor.kind === 'chat') restoredChats.add(descriptor.chatId);
  else if (descriptor.kind === 'task' && typeof descriptor.task.taskChatId === 'string') restoredChats.add(descriptor.task.taskChatId);
  const build = builders.get(descriptor.kind);
  return build ? (build as unknown as (value: ScreenDescriptor) => ReactNode)(descriptor) : null;
}
