import {archiveRows, archivedSince, conversationLine, filterShown, freezeOrder, groupChats, projectRows, rowSignature} from '../chat-list';
import {createPinStore, parsePins, pinKey, MAX_PINS} from '../pins';
import {archiveChats, archivedText, deleteChats, deleteTitle, failureLine, restoreChats, restoredText} from '../chat-actions';
import {BRANCH_CHIPS, branchChoices, createConversation, isGitList, visibleBranches} from '../chat-create';
import {freshEmptyIds, isFreshEmpty, leaveConversation, markChatUsed, markFreshEmpty, resetFreshChats} from '../fresh-chats';
import {barForced, setBarLift} from '../bar-hide';
import {PROCEDURE_MISSING, resetCapabilities} from '../capabilities';
import {DEFAULT_CHAT_NAME, autoNameChat, resetAutoNames} from '../auto-name';
import type {ProjectOverview} from '../projects';

jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: jest.fn(), useInvalidation: jest.fn()}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const overview: ProjectOverview[] = [
  {id: 'p1', name: 'Сайт студии', path: '/p1', projectChatId: 'pc1', tasks: []},
  {id: 'p2', name: 'Бюджет', path: '/p2', projectChatId: 'pc2', tasks: []},
];
const chat = (id: string, name: string | null, projectId: string, minutesAgo: number, kind = 'workspace') => ({id, name, projectId, kind, updatedAt: NOW - minutesAgo * 60000});
const chats = [chat('hub', 'Gora', 'p1', 1, 'hub'), chat('pc1', 'Сайт студии', 'p1', 5, 'project'), chat('c1', 'Идеи для релиза', 'p1', 30), chat('c2', 'Разбор недели', 'p2', 10), chat('c3', 'Пустая', 'p2', 2), chat('c4', null, 'p1', 90)];
const ids = (rows: {chat: {id: string}}[]) => rows.map(row => row.chat.id);

describe('the list of conversations: pins, filter, empty ones', () => {
  it('newest first; a pinned conversation rises inside the group and a pinned project inside its own', () => {
    expect(ids(groupChats({chats, overview, now: NOW}).conversations)).toEqual(['c3', 'c2', 'c1', 'c4']);
    const pinned = groupChats({chats, overview, pins: new Set([pinKey.chat('c4')]), now: NOW});
    expect(ids(pinned.conversations)).toEqual(['c4', 'c3', 'c2', 'c1']);
    expect(pinned.conversations[0].pinned).toBe(true);
    const rows = projectRows(overview, new Set(), NOW, new Set([pinKey.project('p2')]));
    expect(rows.map(row => row.project.id)).toEqual(['p2', 'p1']);
    expect(rows[0].pinned).toBe(true);
  });
  it('the project filter narrows the conversations to one project, the search still applies', () => {
    expect(ids(groupChats({chats, overview, projectId: 'p2'}).conversations)).toEqual(['c3', 'c2']);
    expect(ids(groupChats({chats, overview, projectId: 'p2', query: 'недел'}).conversations)).toEqual(['c2']);
    expect(groupChats({chats, overview, projectId: 'p2'}).projects).toHaveLength(2);
  });
  it('a conversation without a message (hidden) is not shown; the main chat and the projects\' own chats never are', () => {
    expect(ids(groupChats({chats, overview, hidden: new Set(['c3'])}).conversations)).toEqual(['c2', 'c1', 'c4']);
    expect(ids(groupChats({chats, overview}).conversations)).not.toContain('hub');
    expect(ids(groupChats({chats, overview}).conversations)).not.toContain('pc1');
  });
  it('the filter shows with two projects or more', () => {expect(filterShown(1)).toBe(false); expect(filterShown(2)).toBe(true);});
  it('the line of a conversation: «Идёт ответ» or «Проект · 3 ч назад»', () => {
    expect(conversationLine({answering: true, projectName: 'Бюджет', at: NOW - 1000, now: NOW})).toBe('Идёт ответ');
    expect(conversationLine({answering: false, projectName: 'Бюджет', at: NOW - 3 * 3600000, now: NOW})).toBe('Бюджет · 3 ч назад');
    expect(conversationLine({answering: false, projectName: null, at: null, now: NOW})).toBe('');
  });
});

describe('the frozen order', () => {
  it('keeps rows in place while the tab is open: a new row on top, a gone row leaves, the rest do not move', () => {
    expect(freezeOrder(['a', 'b', 'c'], ['c', 'a', 'b'], false)).toEqual(['a', 'b', 'c']);
    expect(freezeOrder(['a', 'b', 'c'], ['n', 'c', 'a'], false)).toEqual(['n', 'a', 'c']);
    expect(freezeOrder([], ['c', 'a'], false)).toEqual(['c', 'a']);
  });
  it('sorts again on opening the tab, on pull-to-refresh and on a pin', () => {
    expect(freezeOrder(['a', 'b', 'c'], ['c', 'a', 'b'], true)).toEqual(['c', 'a', 'b']);
  });
  it('a row\'s signature changes with what the owner reads', () => {
    const [row] = projectRows(overview, new Set(), NOW);
    expect(rowSignature(row)).toBe(rowSignature({...row}));
    expect(rowSignature({...row, running: 2})).not.toBe(rowSignature(row));
  });
});

describe('«Архив бесед» rows', () => {
  const archived = [{...chat('a1', 'Старый план', 'p1', 9000), archivedAt: NOW - 2 * 86400000}, {...chat('a2', 'Задача агента', 'p1', 9000, 'task'), archivedAt: NOW - 86400000}, {...chat('a3', 'Ещё одна', 'p2', 9000), archivedAt: NOW - 5 * 86400000}];
  it('conversations only, newest archived first, «В архиве с 18 ноября · Проект»', () => {
    const rows = archiveRows(archived, overview, new Map([['p1', 'Сайт студии'], ['p2', 'Бюджет']]), '', NOW);
    expect(rows.map(row => row.chat.id)).toEqual(['a1', 'a3']);
    expect(rows[0].line).toBe('В архиве с 18 ноября · Сайт студии');
    expect(archivedSince(null)).toBe('В архиве');
  });
  it('a task of the overview is not a conversation even when the server did not label it', () => {
    const withTask: ProjectOverview[] = [{...overview[0], tasks: [{id: 't', projectId: 'p1', taskChatId: 'a3', status: 'done', provider: 'x', model: null, title: 'T'} as never]}];
    expect(archiveRows(archived, withTask, new Map(), '', NOW).map(row => row.chat.id)).toEqual(['a1']);
  });
  it('the search filters by name', () => {expect(archiveRows(archived, overview, new Map(), 'ещё', NOW).map(row => row.chat.id)).toEqual(['a3']);});
});

describe('pins (local, per account)', () => {
  const memory = () => {let saved: string | null = null; return {io: {read: async () => saved, write: async (body: string) => {saved = body;}}, saved: () => saved};};
  it('toggles, persists and comes back for the same account', async () => {
    const disk = memory(), store = createPinStore(disk.io);
    await store.bind('acc');
    expect(store.toggle(pinKey.chat('c1'))).toBe(true);
    expect(store.isPinned('chat:c1')).toBe(true);
    await Promise.resolve(); await Promise.resolve();
    const again = createPinStore(disk.io);
    await again.bind('acc');
    expect([...again.pins()]).toEqual(['chat:c1']);
    expect(store.toggle(pinKey.chat('c1'))).toBe(false);
    expect(store.pins().size).toBe(0);
  });
  it('another account starts with no pins; the same object is returned until something changes', async () => {
    const store = createPinStore(memory().io);
    await store.bind('a'); store.toggle('project:p1');
    const before = store.pins();
    expect(store.pins()).toBe(before);
    await store.bind('b');
    expect(store.pins().size).toBe(0);
  });
  it('forgets pins of things that are gone, only for the kinds that loaded', async () => {
    const store = createPinStore(memory().io);
    await store.bind('a'); store.toggle('chat:c1'); store.toggle('chat:gone'); store.toggle('project:p9');
    store.prune(new Set(['chat:c1']), ['chat']);
    expect([...store.pins()].sort()).toEqual(['chat:c1', 'project:p9']);
  });
  it('a broken or foreign saved value gives no pins; the number is bounded', () => {
    expect(parsePins('not json')).toEqual([]);
    expect(parsePins(JSON.stringify({keys: ['chat:a', 5, 'task:x']}))).toEqual(['chat:a']);
    expect(parsePins(JSON.stringify(Array.from({length: MAX_PINS + 20}, (_, index) => 'chat:' + index)))).toHaveLength(MAX_PINS);
  });
});

describe('archive, restore, delete: batches and failures', () => {
  beforeEach(() => resetCapabilities());
  const ok = () => jest.fn(async () => ({}));
  it('several chats go in one archiveBatch call', async () => {
    const rpc = ok(), result = await archiveChats(['a', 'b', 'c'], rpc);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('chats.archiveBatch', {chatIds: ['a', 'b', 'c']}, true);
    expect(result.done).toEqual(['a', 'b', 'c']);
  });
  it('a server without archiveBatch gets one call per chat', async () => {
    const rpc = jest.fn(async (path: string) => {if (path === 'chats.archiveBatch') throw Object.assign(new Error('x'), {code: PROCEDURE_MISSING}); return {};});
    const result = await archiveChats(['a', 'b'], rpc);
    expect(rpc.mock.calls.map(call => call[0])).toEqual(['chats.archiveBatch', 'chats.archive', 'chats.archive']);
    expect(result.done).toEqual(['a', 'b']);
  });
  it('one chat is archived by chats.archive without the worktree', async () => {
    const rpc = ok(); await archiveChats(['a'], rpc);
    expect(rpc).toHaveBeenCalledWith('chats.archive', {id: 'a', deleteWorktree: false}, true);
  });
  it('a half-done batch says «Не удалось 1 из 3» and names the ones that failed', async () => {
    const rpc = jest.fn(async (path: string, input: unknown) => {
      if (path === 'chats.archiveBatch') throw Object.assign(new Error('NOT_FOUND'), {code: 'ITEM_NOT_FOUND'});
      if ((input as {id: string}).id === 'b') throw Object.assign(new Error('x'), {code: 'ITEM_NOT_FOUND'});
      return {};
    });
    const result = await archiveChats(['a', 'b', 'c'], rpc);
    expect(result.done).toEqual(['a', 'c']); expect(result.failed).toEqual(['b']);
    expect(failureLine(result, 3)).toBe('Не удалось 1 из 3');
  });
  it('offline: every chat failed with the one offline sentence', async () => {
    const rpc = jest.fn(async () => {throw Object.assign(new Error('x'), {code: 'NETWORK_UNCERTAIN'});});
    const result = await archiveChats(['a', 'b'], rpc);
    expect(result.failed).toEqual(['a', 'b']);
    expect(failureLine(result, 2)).toBe('Нет связи. Попробуйте, когда связь вернётся');
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('restore goes one by one', async () => {
    const rpc = ok(), result = await restoreChats(['a', 'b'], rpc);
    expect(rpc).toHaveBeenCalledWith('chats.restore', {id: 'a'}, true); expect(result.done).toEqual(['a', 'b']);
  });
  it('delete keeps the files and says so when the server cannot delete at all', async () => {
    const rpc = ok(); await deleteChats(['a'], rpc);
    expect(rpc).toHaveBeenCalledWith('chats.delete', {id: 'a', deleteFiles: false}, true);
    resetCapabilities();
    const old = jest.fn(async () => {throw Object.assign(new Error('x'), {code: PROCEDURE_MISSING});});
    const result = await deleteChats(['a', 'b'], old);
    expect(result.missing).toBe(true); expect(result.failed).toEqual(['a', 'b']);
    expect(failureLine(result, 2)).toMatch(/не умеет удалять/);
  });
  it('the words: plural, «Отменить» texts and the confirmation title', () => {
    expect(archivedText(1)).toBe('Беседа в архиве'); expect(archivedText(3)).toBe('3 беседы в архиве'); expect(archivedText(5)).toBe('5 бесед в архиве'); expect(archivedText(21)).toBe('21 беседа в архиве');
    expect(restoredText(1)).toBe('Беседа восстановлена'); expect(restoredText(2)).toBe('Восстановлено: 2 беседы');
    expect(deleteTitle(1)).toBe('Удалить беседу навсегда?'); expect(deleteTitle(3)).toBe('Удалить 3 беседы навсегда?');
  });
});

describe('«Новая беседа»: branches and the call', () => {
  const list = {current: 'feature/x', defaultBranch: 'main', local: [{branch: 'main', lastCommitDate: 1}, {branch: 'feature/x', lastCommitDate: 9}, {branch: 'old', lastCommitDate: 3}], remote: ['main', 'release', 'old'], checkedOutBranches: {}};
  it('the main branch first, then local ones by last commit, then remote ones without a local twin', () => {
    expect(branchChoices(list).map(item => item.name)).toEqual(['main', 'feature/x', 'old', 'release']);
    expect(branchChoices(list).map(item => item.kind)).toEqual(['local', 'local', 'local', 'remote']);
    expect(branchChoices(list)[0].main).toBe(true);
  });
  it('a folder that is not a repository (empty answer) has no branch row', () => {
    const none = {current: '', defaultBranch: 'main', local: [], remote: [], checkedOutBranches: {}};
    expect(isGitList(none)).toBe(false); expect(isGitList(list)).toBe(true); expect(isGitList(null)).toBe(false);
    expect(branchChoices(none)).toEqual([]);
  });
  it('eight chips; more get the search, the chosen one is always shown', () => {
    const many = Array.from({length: 12}, (_, index) => ({name: 'b' + index, kind: 'local' as const, main: index === 0}));
    expect(BRANCH_CHIPS).toBe(8);
    expect(visibleBranches(many, '', 'b0')).toHaveLength(8);
    expect(visibleBranches(many, '1', null).map(item => item.name)).toEqual(['b1', 'b10', 'b11']);
    expect(visibleBranches(many, '', 'b11')[0].name).toBe('b11');
    expect(visibleBranches(many.slice(0, 5), '', null)).toHaveLength(5);
  });
  it('by default the project folder, agent mode, «Новая беседа»; another branch makes a copy on it', async () => {
    const rpc = jest.fn(async (_path: string, _input: unknown, _mutation: boolean) => ({id: 'n1'}));
    await createConversation({projectId: 'p1', branch: null}, rpc);
    await createConversation({projectId: 'p1', branch: {name: 'main', kind: 'local', main: true}}, rpc);
    await createConversation({projectId: 'p1', branch: {name: 'feature/x', kind: 'local', main: false}}, rpc);
    expect(rpc.mock.calls[0]).toEqual(['chats.create', {projectId: 'p1', name: 'Новая беседа', mode: 'agent', useWorktree: false}, true]);
    expect(rpc.mock.calls[1][1]).toEqual({projectId: 'p1', name: 'Новая беседа', mode: 'agent', useWorktree: false});
    expect(rpc.mock.calls[2][1]).toEqual({projectId: 'p1', name: 'Новая беседа', mode: 'agent', useWorktree: true, baseBranch: 'feature/x', branchType: 'local'});
  });
});

describe('a conversation left empty', () => {
  beforeEach(() => {resetFreshChats(); resetCapabilities();});
  it('made on this phone and left without a word it is deleted (files kept)', async () => {
    markFreshEmpty('n1');
    expect(freshEmptyIds().has('n1')).toBe(true);
    const rpc = jest.fn(async () => ({}));
    expect(await leaveConversation('n1', {hasMessages: false, hasDraft: false}, rpc)).toBe('deleted');
    expect(rpc).toHaveBeenCalledWith('chats.delete', {id: 'n1', deleteFiles: false}, true);
    expect(isFreshEmpty('n1')).toBe(false);
  });
  it('a draft or a message keeps it, and it joins the list', async () => {
    markFreshEmpty('n2'); markFreshEmpty('n3');
    const rpc = jest.fn(async () => ({}));
    expect(await leaveConversation('n2', {hasMessages: false, hasDraft: true}, rpc)).toBe('kept');
    expect(await leaveConversation('n3', {hasMessages: true, hasDraft: false}, rpc)).toBe('kept');
    expect(rpc).not.toHaveBeenCalled();
    expect(freshEmptyIds().size).toBe(0);
  });
  it('a failed delete leaves it hidden, never half-shown; any other chat is left alone', async () => {
    markFreshEmpty('n4');
    const rpc = jest.fn(async () => {throw Object.assign(new Error('x'), {code: 'NETWORK_UNCERTAIN'});});
    expect(await leaveConversation('n4', {hasMessages: false, hasDraft: false}, rpc)).toBe('hidden');
    expect(isFreshEmpty('n4')).toBe(true);
    expect(await leaveConversation('other', {hasMessages: false, hasDraft: false}, rpc)).toBe('kept');
    markChatUsed('n4');
  });
});

describe('the panel asks the shell to hide the bar', () => {
  it('the toast lift follows the panel height only while hidden', () => {
    expect(barForced()).toEqual({hidden: false, lift: 0});
    setBarLift(90);
    expect(barForced().lift).toBe(0);
  });
});

describe('the name of a new conversation', () => {
  beforeEach(() => {resetAutoNames(); resetCapabilities();});
  it('after the first answer: generated from the first message, then renamed, once', async () => {
    const rpc = jest.fn(async (path: string) => path === 'chats.generateSubChatName' ? {name: 'План релиза'} : {});
    expect(await autoNameChat({chatId: 'n1', currentName: DEFAULT_CHAT_NAME, userMessage: ' Составь план релиза ', rpc})).toBe('План релиза');
    expect(rpc).toHaveBeenCalledWith('chats.generateSubChatName', {userMessage: 'Составь план релиза'}, true);
    expect(rpc).toHaveBeenCalledWith('chats.rename', {id: 'n1', name: 'План релиза'}, true);
    expect(await autoNameChat({chatId: 'n1', currentName: DEFAULT_CHAT_NAME, userMessage: 'ещё', rpc})).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it('a conversation with its own name is left alone; a server without the procedure or an empty name changes nothing', async () => {
    const rpc = jest.fn(async () => ({name: 'X'}));
    expect(await autoNameChat({chatId: 'a', currentName: 'Идеи', userMessage: 'привет', rpc})).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    const old = jest.fn(async () => {throw Object.assign(new Error('x'), {code: PROCEDURE_MISSING});});
    expect(await autoNameChat({chatId: 'b', currentName: DEFAULT_CHAT_NAME, userMessage: 'привет', rpc: old})).toBeNull();
    resetCapabilities();
    const blank = jest.fn(async () => ({name: '  '}));
    expect(await autoNameChat({chatId: 'c', currentName: DEFAULT_CHAT_NAME, userMessage: 'привет', rpc: blank})).toBeNull();
    expect(blank).toHaveBeenCalledTimes(1);
  });
});
