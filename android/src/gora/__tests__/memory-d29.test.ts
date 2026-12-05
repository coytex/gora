import {clampImportance, isPersonNode, memoryChips, memoryCounts, memoryFiltered, memoryKindPlural, memoryLinkCount, memoryLinks, memoryNodeError, memorySorted, memorySource, memorySubtitle, parseTags, relationWord, tagsOf, MEMORY_PAGE} from '../memory';
import type {MemoryItem} from '../contracts';
import {MUTATIONS} from '../contracts';

const item = (id: string, kind: string, extra: Partial<MemoryItem> = {}): MemoryItem => ({id, kind, title: id, content: '', ...extra});
const nodes = [item('a', 'fact'), item('b', 'person'), item('c', 'fact'), item('d', 'source'), item('e', 'concept'), item('f', 'Project')];

describe('D29 Память: kinds, chips, filter', () => {
  it('counts every kind and keeps the sources out of «Все»', () => {
    const counts = memoryCounts(nodes);
    expect(counts).toMatchObject({all: 5, fact: 2, person: 1, source: 1, concept: 1, project: 1});
    expect(memoryFiltered(nodes, 'all').map(node => node.id)).toEqual(['a', 'b', 'c', 'e', 'f']);
    expect(memoryFiltered(nodes, 'fact').map(node => node.id)).toEqual(['a', 'c']);
    expect(memoryFiltered(nodes, 'source').map(node => node.id)).toEqual(['d']);
  });
  it('shows «Все · Люди · Факты · Проекты · Воспоминания · Ещё» and puts a chosen kind of the second group in place of «Ещё»', () => {
    const counts = memoryCounts(nodes);
    expect(memoryChips(counts, 'all').map(chip => chip.label)).toEqual(['Все', 'Люди', 'Факты', 'Проекты', 'Воспоминания', 'Ещё']);
    expect(memoryChips(counts, 'all')[0].count).toBe(5);
    const concept = memoryChips(counts, 'concept');
    expect(concept[concept.length - 1]).toEqual({value: 'concept', label: 'Понятия', count: 1});
    expect(memoryKindPlural('note')).toBe('Сохранённое');
  });
  it('orders by importance, then the newer node, then the server order; pages by one hundred', () => {
    const sorted = memorySorted([item('x', 'fact', {importance: 1, updatedAt: 5}), item('y', 'fact', {importance: 4, updatedAt: 1}), item('z', 'fact', {importance: 1, updatedAt: 9}), item('w', 'fact')]);
    expect(sorted.map(node => node.id)).toEqual(['y', 'z', 'x', 'w']);
    expect(MEMORY_PAGE).toBe(100);
  });
  it('people are the Досье’s: they are not edited here', () => {expect(isPersonNode(item('p', 'Person'))).toBe(true); expect(isPersonNode(item('f', 'fact'))).toBe(false);});
});

describe('D29-N / D30: importance, tags, links, words', () => {
  it('importance is 0-5 whatever comes in, tags are split on commas without duplicates', () => {
    expect([clampImportance(9), clampImportance(-2), clampImportance('3'), clampImportance('x')]).toEqual([5, 0, 3, 0]);
    expect(parseTags('кофе, утро ,, кофе')).toEqual(['кофе', 'утро']);
    expect(tagsOf(item('t', 'fact', {tags: 'a, b'}))).toEqual(['a', 'b']);
    expect(tagsOf(item('t', 'fact', {tags: ['x', ' ', 'y']}))).toEqual(['x', 'y']);
    expect(tagsOf(item('t', 'fact'))).toEqual([]);
    expect(memoryNodeError('  ')).toBe('Назовите узел');
    expect(memoryNodeError('Кофе')).toBeNull();
  });
  it('names the ten relations in Russian and falls back to «связано с» for an unknown one', () => {
    expect(['related', 'part_of', 'depends_on', 'supports', 'contradicts', 'mentions', 'derived_from', 'same_as', 'parent_of', 'child_of', 'parent', 'child'].map(relationWord)).toEqual(['связано с', 'часть', 'зависит от', 'подтверждает', 'противоречит', 'упоминает', 'выведено из', 'то же, что', 'родитель', 'ребёнок', 'родитель', 'ребёнок']);
    expect(relationWord('weird_kind')).toBe('weird kind');
    expect(relationWord('')).toBe('связано с');
    expect(relationWord('Part-Of')).toBe('часть');
  });
  it('reads the links of one node from the neighbourhood, from either end, never to itself or to an unknown node', () => {
    const hood = {nodes: [item('n', 'fact'), item('m', 'person', {title: 'Анна'}), item('k', 'fact')], edges: [
      {id: 'e1', fromNodeId: 'n', toNodeId: 'm', relation: 'mentions'}, {id: 'e2', fromNodeId: 'k', toNodeId: 'n', relation: 'supports'},
      {id: 'e3', fromNodeId: 'n', toNodeId: 'ghost', relation: 'related'}, {id: 'e4', fromNodeId: 'k', toNodeId: 'm', relation: 'related'}, {id: 'e5', fromNodeId: 'n', toNodeId: 'n', relation: 'related'}]};
    const links = memoryLinks('n', hood);
    expect(links.map(link => [link.edgeId, link.node.id, link.outgoing])).toEqual([['e1', 'm', true], ['e2', 'k', false]]);
    expect(memoryLinks('n', null)).toEqual([]);
  });
  it('builds «Факт · важность 3 · обновлено 12 ноя» from what the server sent and «связей 3» only when it counts', () => {
    const date = (value: unknown) => value ? '12 ноя' : '';
    expect(memorySubtitle(item('a', 'fact', {importance: 3, updatedAt: 1}), date as never)).toBe('Факт · важность 3 · обновлено 12 ноя');
    expect(memorySubtitle(item('a', 'fact'), date as never)).toBe('Факт');
    expect(memoryLinkCount(item('a', 'fact', {edgeCount: 3}))).toBe('связей 3');
    expect(memoryLinkCount(item('a', 'fact'))).toBeUndefined();
    expect(memoryLinkCount(item('a', 'fact', {edgeCount: 0}))).toBeUndefined();
  });
  it('knows where a node came from only when the server says', () => {
    expect(memorySource(item('a', 'fact', {sourceKind: 'diary_entry', sourceId: 'e1'}))).toEqual({kind: 'note', id: 'e1'});
    expect(memorySource(item('a', 'fact', {sourceKind: 'chat', sourceId: 'c1'}))).toEqual({kind: 'chat', id: 'c1'});
    expect(memorySource(item('a', 'fact'))).toBeNull();
  });
  it('has the procedures D29/D30 write with in the mutation set', () => {
    for (const path of ['memory.upsert', 'memory.delete', 'memory.link', 'memory.deleteEdge', 'spaceLibrary.commentAdd', 'spaceLibrary.childCreate', 'diary.entriesRestore', 'diary.spaceHistoryRestore', 'diary.folderHistoryRestore', 'fileManager.compress', 'fileManager.extract', 'fileManager.cancelJob', 'documentChat.rename', 'documentChat.archive'] as const) expect(MUTATIONS.has(path)).toBe(true);
    for (const path of ['memory.list', 'memory.get', 'diary.onThisDay', 'diary.organizationTrash', 'fileManager.jobs', 'spaceLibrary.commentsList'] as const) expect(MUTATIONS.has(path)).toBe(false);
  });
});
