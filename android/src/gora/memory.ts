import type {MemoryItem} from './contracts';

/** D29 «Память»: the words and the order of the list. Kinds the server may send are named in Russian, an unknown one is shown as is. */
const KINDS: Record<string, string> = {
  fact: 'Факт', person: 'Человек', project: 'Проект', memory: 'Воспоминание', note: 'Сохранённое', concept: 'Понятие', task: 'Задача', entity: 'Сущность', source: 'Источник',
};
export const memoryKindWord = (kind: string | null | undefined): string => {
  const key = (kind ?? '').trim().toLowerCase();
  return KINDS[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : '');
};
/** The first non-empty line of the content, cut short: the second line of a row (never the raw id). */
export function memoryLine(item: Pick<MemoryItem, 'content'>): string | undefined {
  const line = (item.content ?? '').split('\n').map(part => part.trim()).find(Boolean);
  return line ? (line.length > 160 ? line.slice(0, 160) + '…' : line) : undefined;
}
/** Importance first (when the server sends it), then the newer node; without either the server's order stays. */
export function memorySorted<T extends MemoryItem>(items: readonly T[]): T[] {
  const at = (item: T) => typeof item.updatedAt === 'number' ? item.updatedAt : item.updatedAt ? Date.parse(item.updatedAt) || 0 : 0;
  return items.map((item, index) => ({item, index})).sort((a, b) => (b.item.importance ?? 0) - (a.item.importance ?? 0) || at(b.item) - at(a.item) || a.index - b.index).map(entry => entry.item);
}

/* ───────────── D29 «Память»: kinds, chips, filter, paging ───────────── */
/** The five chips after «Все»; «Ещё» opens the rest. A kind of the second group replaces the word «Ещё» while it is chosen. */
export const MEMORY_MAIN_KINDS = ['person', 'fact', 'project', 'memory'] as const;
export const MEMORY_MORE_KINDS = ['note', 'concept', 'task', 'entity', 'source'] as const;
/** The kinds a node may be written as (D29-N); people are the Досье's, not written here. */
export const MEMORY_WRITE_KINDS = ['fact', 'memory', 'concept', 'project', 'task', 'entity', 'note'] as const;
const PLURAL: Record<string, string> = {person: 'Люди', fact: 'Факты', project: 'Проекты', memory: 'Воспоминания', note: 'Сохранённое', concept: 'Понятия', task: 'Задачи', entity: 'Сущности', source: 'Источники'};
export const memoryKindPlural = (kind: string): string => PLURAL[kind] ?? memoryKindWord(kind);
export type MemoryFilter = 'all' | (typeof MEMORY_MAIN_KINDS)[number] | (typeof MEMORY_MORE_KINDS)[number];
export const MEMORY_PAGE = 100;

export const kindOf = (item: Pick<MemoryItem, 'kind'>) => (item.kind ?? '').trim().toLowerCase();
/** «Все» holds everything but the sources (pieces of loaded documents). */
export function memoryFiltered<T extends Pick<MemoryItem, 'kind'>>(items: readonly T[], filter: MemoryFilter): T[] {
  return items.filter(item => filter === 'all' ? kindOf(item) !== 'source' : kindOf(item) === filter);
}
export function memoryCounts(items: readonly Pick<MemoryItem, 'kind'>[]): Record<string, number> {
  const out: Record<string, number> = {all: 0};
  for (const item of items) {const kind = kindOf(item); out[kind] = (out[kind] ?? 0) + 1; if (kind !== 'source') out.all++;}
  return out;
}
/** The chip row: the four main kinds with their numbers and «Ещё» (or the chosen kind of the second group in its place). */
export function memoryChips(counts: Record<string, number>, filter: MemoryFilter): Array<{value: string; label: string; count?: number}> {
  const more = (MEMORY_MORE_KINDS as readonly string[]).includes(filter);
  return [
    {value: 'all', label: 'Все', count: counts.all ?? 0},
    ...MEMORY_MAIN_KINDS.map(kind => ({value: kind, label: memoryKindPlural(kind), count: counts[kind] ?? 0})),
    more ? {value: filter, label: memoryKindPlural(filter), count: counts[filter] ?? 0} : {value: 'more', label: 'Ещё'},
  ];
}
export const isPersonNode = (item: Pick<MemoryItem, 'kind'>) => kindOf(item) === 'person';

/* ───────────── importance, tags, links ───────────── */
export const clampImportance = (value: unknown): number => {const n = Math.round(Number(value)); return Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 0;};
export function tagsOf(item: Pick<MemoryItem, 'tags'>): string[] {
  const raw = item.tags;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return list.map(tag => String(tag).trim()).filter(Boolean);
}
/** «а, б ,, в» → ['а','б','в'] (no duplicates, in order). */
export const parseTags = (text: string): string[] => [...new Set(text.split(',').map(tag => tag.trim()).filter(Boolean))];
export const RELATIONS: ReadonlyArray<{id: string; label: string}> = [
  {id: 'related', label: 'связано с'}, {id: 'part_of', label: 'часть'}, {id: 'depends_on', label: 'зависит от'}, {id: 'supports', label: 'подтверждает'}, {id: 'contradicts', label: 'противоречит'},
  {id: 'mentions', label: 'упоминает'}, {id: 'derived_from', label: 'выведено из'}, {id: 'same_as', label: 'то же, что'}, {id: 'parent_of', label: 'родитель'}, {id: 'child_of', label: 'ребёнок'},
];
export const relationWord = (relation: string | null | undefined): string => {
  const key = (relation ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  // The older ids of this phone («parent», «child») read like the server's; any other id is shown humanised, never as «связано с».
  const known = RELATIONS.find(item => item.id === (key === 'parent' ? 'parent_of' : key === 'child' ? 'child_of' : key))?.label;
  if (known) return known;
  return key ? key.replace(/_/g, ' ') : RELATIONS[0].label;
};
export type MemoryLink = {edgeId: string; relation: string; node: MemoryItem; outgoing: boolean};
/** The links of one node from `memory.neighborhood`: the neighbour (never the node itself, never an edge whose neighbour is unknown), the word of the link. */
export function memoryLinks(nodeId: string, hood: {nodes: readonly MemoryItem[]; edges: ReadonlyArray<{id: string; fromNodeId: string; toNodeId: string; relation: string}>} | null | undefined): MemoryLink[] {
  if (!hood) return [];
  const byId = new Map(hood.nodes.map(node => [node.id, node] as const));
  const out: MemoryLink[] = [];
  for (const edge of hood.edges) {
    const outgoing = edge.fromNodeId === nodeId, other = outgoing ? edge.toNodeId : edge.fromNodeId, node = byId.get(other);
    if ((outgoing || edge.toNodeId === nodeId) && node && other !== nodeId) out.push({edgeId: edge.id, relation: edge.relation, node, outgoing});
  }
  return out;
}
/** «Факт · важность 3 · обновлено 12 ноя» (the parts the server did not send are left out). */
export function memorySubtitle(item: MemoryItem, shortDate: (value: string | number | null | undefined) => string): string {
  const parts = [memoryKindWord(item.kind)];
  if (item.importance !== undefined && item.importance !== null) parts.push(`важность ${clampImportance(item.importance)}`);
  if (item.updatedAt) parts.push(`обновлено ${shortDate(item.updatedAt)}`);
  return parts.filter(Boolean).join(' · ');
}
/** «связей 3» only when the server counts them (listNodes), otherwise nothing is invented. */
export const memoryLinkCount = (item: Pick<MemoryItem, 'edgeCount'>): string | undefined => typeof item.edgeCount === 'number' && item.edgeCount > 0 ? `связей ${item.edgeCount}` : undefined;
/** Where the knowledge came from, when the server says: a note of a space or a conversation. */
export function memorySource(item: Pick<MemoryItem, 'sourceKind' | 'sourceId'>): {kind: 'note' | 'chat'; id: string} | null {
  const kind = (item.sourceKind ?? '').toLowerCase(), id = item.sourceId ?? '';
  if (!id) return null;
  if (/entry|note|document|page/.test(kind)) return {kind: 'note', id};
  if (/chat|conversation|message/.test(kind)) return {kind: 'chat', id};
  return null;
}
export const memoryNodeError = (title: string): string | null => title.trim() ? null : 'Назовите узел';
