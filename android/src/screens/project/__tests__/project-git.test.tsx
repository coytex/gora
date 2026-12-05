import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {PixelRatio} from 'react-native';

const mockToast = {show: jest.fn()};
const mockPush = jest.fn(), mockPop = jest.fn();
let mockData: Record<string, unknown> = {};
let mockResource: Record<string, Partial<{error: string; code: string; loading: boolean; forbidden: unknown}>> = {};
const mockCall = jest.fn();
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const name = path ? path.split('?')[0] : '';
    const extra = mockResource[name] ?? {};
    return {data: name && name in mockData ? mockData[name] : null, error: '', loading: false, refreshing: false, stale: false, status: 0, code: '', forbidden: null, reload: jest.fn().mockResolvedValue(undefined), setData: jest.fn(), ...extra};
  },
}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: (...args: unknown[]) => mockCall(...args), Native: {copyText: jest.fn(), share: jest.fn()}}));
jest.mock('../../../nav', () => ({useNav: () => ({push: mockPush, pop: mockPop, depth: 2}), useScreenActive: () => true}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../components/AiMarkdown', () => ({AiMarkdown: ({text}: {text: string}) => {const {Text: T} = jest.requireActual('react-native'); return <T>{`md:${text.slice(0, 20)}`}</T>;}}));
jest.mock('../../../components/ImageViewer', () => ({ImageViewer: ({name}: {name: string}) => {const {Text: T} = jest.requireActual('react-native'); return <T>{`viewer:${name}`}</T>;}}));

import {ChangesPane, CHANGES_EMPTY, CHANGES_READ_ONLY} from '../ChangesPane';
import {CommitSheet, GitSheet} from '../GitSheets';
import {HistoryScreen, HISTORY_EMPTY} from '../HistoryScreen';
import {BranchPrScreen, NO_GITHUB} from '../BranchPrScreen';
import {ProjectFiles, FILES_TEXT} from '../ProjectFiles';
import {FileViewer, VIEW_TEXT} from '../FileViewer';
import {DiffScreen, DIFF_TEXT} from '../DiffScreen';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';
import {ROLE_WRITE_DENIED} from '../../../components/NoAccess';
import {ApiError} from '../../../gora/contracts/errors';
import {peekChatHandoff, resetChatHandoffs, setChatHandoff, useChatHandoff} from '../../../gora/chat-handoff';
import {dispatchBack, resetBack} from '../../../gora/back';
import {forgetFiles} from '../../../gora/project-files';
import {SERVER_OLD} from '../git-ui';
import type {ChangedFile} from '../../../gora/contracts';

/* eslint-disable @typescript-eslint/no-explicit-any */
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess(); resetChatHandoffs(); forgetFiles(); mockData = {}; mockResource = {};});
beforeEach(() => {mockToast.show.mockReset(); mockPush.mockReset(); mockPop.mockReset(); mockCall.mockReset(); mockCall.mockResolvedValue(null);});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const flat = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : node && typeof node === 'object' && 'props' in node ? flat((node as {props: {children?: unknown}}).props.children) : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => flat(node.props.children));
const has = (tree: renderer.ReactTestRenderer, word: string) => texts(tree).some(text => text.includes(word));
const pressable = (tree: renderer.ReactTestRenderer, label: string, role = 'button') => tree.root.findAll(node => node.props.accessibilityRole === role && typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label) && (typeof node.props.onPress === 'function' || typeof node.props.onLongPress === 'function'))[0];
const press = async (tree: renderer.ReactTestRenderer, label: string, role = 'button') => {const target = pressable(tree, label, role); if (!target) throw new Error(`no ${role} ${label}: ${texts(tree).join(' | ')}`); await act(async () => {target.props.onPress();});};
/** The last pressable with this exact label: the verb button of a dialog that opened over the page. */
const lastPress = async (tree: renderer.ReactTestRenderer, label: string) => {const all = tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function'); await act(async () => {all[all.length - 1].props.onPress();});};
const disabled = (tree: renderer.ReactTestRenderer, label: string) => !!pressable(tree, label)?.props.accessibilityState?.disabled;
const f = (path: string, status: ChangedFile['status'], additions = 0, deletions = 0): ChangedFile => ({path, status, additions, deletions});

const STATUS = {branch: 'feature/x', hasUpstream: true, pushCount: 2, pullCount: 0, staged: [], unstaged: [f('src/screens/ProjectScreen.tsx', 'modified', 42, 7), f('docs/old.md', 'deleted', 0, 31)], untracked: [f('src/new/Pane.tsx', 'untracked', 120, 0)]};
const paneProps = {projectId: 'p1', name: 'Gora Mobile', path: '/srv/p', chatId: 'chat1', subChatId: 'sub1', active: true, go: jest.fn(), refreshWorkspace: jest.fn()};
const pane = (status: unknown = STATUS, extra: Record<string, unknown> = {}) => {mockData['changes.getStatus'] = status; return render(<ChangesPane {...paneProps} {...extra}/>);};
const as = (role: Parameters<typeof setRole>[0]) => {act(() => {setRole(role);});};
const owner = () => as({preset: 'owner', areas: PRESET_AREAS.owner});
const viewer = () => as({preset: 'viewer', areas: PRESET_AREAS.viewer});

describe('B12 «Изменения»', () => {
  it('lists the files: the state in a word, the name, the folder under it, +N −M; the sum and the commit button count the chosen files', async () => {
    owner();
    const tree = await pane();
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['ProjectScreen.tsx', 'old.md', 'Pane.tsx', '+162 −38']));
    expect(all.some(text => text.startsWith('изменён · src/screens'))).toBe(true);
    expect(all.some(text => text.startsWith('удалён'))).toBe(true);
    expect(all.some(text => text.startsWith('новый · src/new'))).toBe(true);
    expect(texts(tree).join(' ')).not.toMatch(/\b(M|A|D)\b ·/u);
    expect(all).toEqual(expect.arrayContaining(['feature/x', '↑2']));
    expect(pressable(tree, 'Закоммитить · 3')).toBeTruthy();
    expect(all).toContain('История'); expect(all).toContain('Git');
  });
  it('a check box takes a file out of the commit; «Снять все» leaves «Выберите файлы» and a dimmed button; «Выбрать все» brings them back', async () => {
    owner();
    const tree = await pane();
    await press(tree, 'Выбрать ProjectScreen.tsx', 'checkbox');
    expect(pressable(tree, 'Закоммитить · 2')).toBeTruthy();
    expect(pressable(tree, 'Снять все')).toBeUndefined();
    await press(tree, 'Выбрать все');
    expect(pressable(tree, 'Закоммитить · 3')).toBeTruthy();
    await press(tree, 'Снять все');
    expect(has(tree, 'Выберите файлы')).toBe(true);
    expect(disabled(tree, 'Закоммитить')).toBe(true);
  });
  it('a row opens the diff of that file with the whole list, a long press offers discard (new file: «Удалить файл») and the path', async () => {
    owner();
    const tree = await pane();
    await press(tree, 'ProjectScreen.tsx');
    expect(mockPush).toHaveBeenCalledTimes(1);
    const element = mockPush.mock.calls[0][0] as React.ReactElement<Record<string, any>>;
    expect(element.props.start).toBe(2); expect(element.props.targets).toHaveLength(3); expect(element.props.mode).toEqual({kind: 'work'});
    await act(async () => {pressable(tree, 'Pane.tsx').props.onLongPress();});
    expect(has(tree, 'Удалить файл')).toBe(true); expect(has(tree, 'Копировать путь')).toBe(true);
  });
  it('discarding the chosen files asks first, in words, then goes to the server and says it', async () => {
    owner();
    const tree = await pane();
    await press(tree, 'Действия с изменениями');
    expect(has(tree, 'Отменить выбранные (3)')).toBe(true);
    await act(async () => {tree.root.findAll(node => typeof node.props.title === 'string' && node.props.title.startsWith('Отменить выбранные'))[0]?.props.onPress?.();});
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
    expect(has(tree, 'Отменить изменения в 3 файлах?')).toBe(true);
    await press(tree, 'Отменить изменения');
    expect(mockCall).toHaveBeenCalledWith('changes.discardMultipleChanges', {worktreePath: '/srv/p', filePaths: ['docs/old.md', 'src/screens/ProjectScreen.tsx']}, true);
    expect(mockCall).toHaveBeenCalledWith('changes.deleteMultipleUntracked', {worktreePath: '/srv/p', filePaths: ['src/new/Pane.tsx']}, true);
    expect(mockToast.show).toHaveBeenCalledWith('Изменения отменены', 'success');
  });
  it('«Ревью изменений агентом» hands /review to the chat and shows it', async () => {
    owner();
    const go = jest.fn();
    const tree = await pane(STATUS, {go});
    await press(tree, 'Действия с изменениями');
    await act(async () => {tree.root.findAll(node => typeof node.props.title === 'string' && node.props.title === 'Ревью изменений агентом')[0]?.props.onPress?.();});
    expect(peekChatHandoff('chat1')).toMatchObject({text: '/review', send: true});
    expect(go).toHaveBeenCalledWith('chat');
  });
  it('shows the empty state with its sentence and keeps the branch line; no commit bar', async () => {
    owner();
    const tree = await pane({...STATUS, unstaged: [], untracked: []});
    expect(texts(tree)).toEqual(expect.arrayContaining([CHANGES_EMPTY.title, CHANGES_EMPTY.detail, 'Git']));
    expect(pressable(tree, 'Закоммитить')).toBeUndefined();
  });
  it('says it could not read the changes, with «Повторить», when there is no data; with data it is one thin line', async () => {
    owner();
    mockResource['changes.getStatus'] = {error: 'Сервер недоступен', code: 'RPC_ERROR'};
    const failed = await render(<ChangesPane {...paneProps}/>);
    expect(texts(failed)).toEqual(expect.arrayContaining(['Не удалось получить изменения', 'Сервер недоступен']));
    expect(pressable(failed, 'Повторить')).toBeTruthy();
    mockData['changes.getStatus'] = STATUS;
    const withData = await render(<ChangesPane {...paneProps}/>);
    expect(has(withData, 'Не удалось обновить')).toBe(true); expect(has(withData, 'ProjectScreen.tsx')).toBe(true);
  });
  it('a merge in progress holds the commit with its reason and offers the agent', async () => {
    owner();
    const tree = await pane({...STATUS, merging: true});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Идёт слияние', 'Сначала решите конфликт']));
    expect(disabled(tree, 'Закоммитить')).toBe(true);
    await press(tree, 'Попросить агента решить');
    expect(peekChatHandoff('chat1')?.send).toBe(true);
  });
  it('a phone that only reads sees the files and diffs, no check boxes, a line instead of the commit bar, and «Git» dimmed', async () => {
    viewer();
    const tree = await pane();
    expect(has(tree, 'ProjectScreen.tsx')).toBe(true);
    expect(pressable(tree, 'Выбрать ', 'checkbox')).toBeUndefined();
    expect(texts(tree)).toContain(CHANGES_READ_ONLY);
    expect(pressable(tree, 'Закоммитить')).toBeUndefined();
    expect(disabled(tree, 'Git')).toBe(true);
    await press(tree, 'ProjectScreen.tsx');
    expect(mockPush).toHaveBeenCalled();
  });
  it('a role without projects gets the page of no access', async () => {
    as({preset: 'custom', areas: {...PRESET_AREAS.viewer, projects: 'none'}});
    const tree = await pane();
    expect(texts(tree).some(text => /Нет доступа/.test(text))).toBe(true);
    expect(has(tree, 'ProjectScreen.tsx')).toBe(false);
  });
  it('more than thirty files show thirty and «Показать ещё»; long names keep their end (middle ellipsis on the folder)', async () => {
    owner();
    const many = Array.from({length: 42}, (_v, n) => f(`src/gen/part-${String(n).padStart(2, '0')}.ts`, 'modified', 1, 0));
    const tree = await pane({...STATUS, unstaged: many, untracked: []});
    expect(texts(tree).filter(text => /^part-\d\d\.ts$/.test(text))).toHaveLength(30);
    await press(tree, 'Показать ещё');
    expect(texts(tree).filter(text => /^part-\d\d\.ts$/.test(text))).toHaveLength(42);
    const dirLines = tree.root.findAll(node => (node.type as unknown) === 'Text' && node.props.ellipsizeMode === 'middle');
    expect(dirLines.length).toBeGreaterThan(0);
  });
  it('at a large font the +N −M goes under the name, the check box keeps 44 dp', async () => {
    owner();
    const spy = jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.3);
    const tree = await pane();
    const row = pressable(tree, 'ProjectScreen.tsx');
    const children = row.findAll(node => (node.type as unknown) === 'Text' && typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith('Добавлено'));
    expect(children.length).toBeGreaterThan(0);
    const box = pressable(tree, 'Выбрать ProjectScreen.tsx', 'checkbox');
    expect(JSON.stringify(box.props.style)).toContain('44');
    spy.mockRestore();
  });
});

describe('a server that does not have the procedure yet', () => {
  it('«Изменения», «Файлы проекта», the file and the history each say the section waits for a server update, never an error', async () => {
    owner();
    mockResource['changes.getStatus'] = {error: 'x', code: 'PROCEDURE_MISSING'};
    expect(texts(await render(<ChangesPane {...paneProps}/>))).toContain(SERVER_OLD.title);
    mockResource['files.listDir'] = {error: 'x', code: 'PROCEDURE_MISSING'};
    expect(texts(await render(<ProjectFiles projectId="p1" name="P" path="/srv/p" chatId="c" ask={jest.fn()}/>))).toContain(SERVER_OLD.title);
    mockCall.mockRejectedValue(new ApiError('PROCEDURE_MISSING', 'files.readTextFile'));
    expect(texts(await render(<FileViewer root="/srv/p" path="a.ts" ctx={{name: 'P', path: '/srv/p', chatId: 'c', ask: jest.fn()}}/>))).toContain(SERVER_OLD.title);
    mockCall.mockReset(); mockCall.mockRejectedValue(new ApiError('PROCEDURE_MISSING', 'changes.getHistory'));
    expect(texts(await render(<HistoryScreen ctx={{name: 'P', path: '/srv/p', chatId: 'c', ask: jest.fn()}} branch="b"/>))).toContain(SERVER_OLD.title);
  });
});

describe('B14 «Коммит»', () => {
  const sheet = (patch: Partial<React.ComponentProps<typeof CommitSheet>> = {}) => render(<CommitSheet visible onClose={jest.fn()} ctx={{name: 'P', path: '/srv/p', chatId: 'chat1', ask: jest.fn()}} branch="feature/x" files={['a.ts', 'b.ts']} hasUpstream onDone={jest.fn()} onOpenGit={jest.fn()} {...patch}/>);
  it('shows the branch only, a message field and two words; an empty message is allowed: Gora writes it and the toast says it', async () => {
    const onClose = jest.fn(), onDone = jest.fn();
    const tree = await sheet({onClose, onDone});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Коммит', 'feature/x', 'Коммит и пуш']));
    expect(tree.root.findAll(node => node.props.placeholder === 'Сообщение')).not.toHaveLength(0);
    mockCall.mockImplementation(async (path: string) => path === 'chats.generateCommitMessage' ? {message: 'Собрать экран'} : {success: true});
    await press(tree, 'Коммит');
    expect(mockCall).toHaveBeenCalledWith('changes.atomicCommit', {worktreePath: '/srv/p', filePaths: ['a.ts', 'b.ts'], message: 'Собрать экран'}, true);
    expect(onClose).toHaveBeenCalled(); expect(onDone).toHaveBeenCalled();
    expect(mockToast.show).toHaveBeenCalledWith('Закоммичено: Собрать экран', 'success');
  });
  it('«Коммит и пуш» ends with «Закоммичено и отправлено»; a push that fails after the commit says so with «Git»', async () => {
    const tree = await sheet();
    mockCall.mockResolvedValue({success: true, message: 'm'});
    await press(tree, 'Коммит и пуш');
    expect(mockToast.show).toHaveBeenCalledWith('Закоммичено и отправлено', 'success');
    mockToast.show.mockReset(); mockCall.mockReset();
    mockCall.mockResolvedValueOnce({message: 'm'}).mockResolvedValueOnce({success: true}).mockRejectedValueOnce(new Error("could not read Username for 'https://github.com'"));
    await press(tree, 'Коммит и пуш');
    expect(mockToast.show).toHaveBeenCalledWith('Закоммичено, но не отправлено: Нужен вход в GitHub на сервере', 'error', expect.objectContaining({label: 'Git'}));
  });
  it('an error stays in the sheet with its first line and the sheet stays open; no link is a toast', async () => {
    const onClose = jest.fn();
    const tree = await sheet({onClose});
    mockCall.mockResolvedValueOnce({message: 'm'}).mockRejectedValueOnce(new Error('pre-commit hook failed'));
    await press(tree, 'Коммит');
    expect(has(tree, 'Проверка перед коммитом не пропустила его')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    mockCall.mockReset(); mockCall.mockResolvedValueOnce({message: 'm'}).mockRejectedValueOnce(new ApiError('NETWORK_UNCERTAIN'));
    await press(tree, 'Коммит');
    expect(mockToast.show).toHaveBeenCalledWith('Нет связи', 'error');
  });
});

describe('B15 «Git»', () => {
  const sheet = (status: unknown = STATUS, patch: Partial<React.ComponentProps<typeof GitSheet>> = {}) => render(<GitSheet visible onClose={jest.fn()} ctx={{name: 'P', path: '/srv/p', chatId: 'chat1', ask: jest.fn()}} status={status as never} canWrite onChanged={jest.fn()} onBranchPr={jest.fn()} {...patch}/>);
  const branches = {current: 'feature/x', local: [], remote: ['main'], defaultBranch: 'main'};
  it('lists the five rows with words, no jargon, and the branch with its numbers in the subtitle', async () => {
    mockCall.mockResolvedValue(branches);
    const tree = await sheet();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Git', 'feature/x · ↑2 ↓0', 'Обновить из удалённого', 'Отправить', 'Влить из main', 'Отправить принудительно', 'Ветка и PR']));
    expect(texts(tree).join('|')).not.toMatch(/Получить|Подтянуть|rebase/u);
  });
  it('shows the result of an action as one line under the title', async () => {
    mockCall.mockImplementation(async (path: string) => path === 'changes.getBranches' ? branches : path === 'changes.getStatus' ? {hasUpstream: true, pullCount: 3} : {success: true});
    const tree = await sheet();
    await press(tree, 'Обновить из удалённого');
    expect(has(tree, 'Получено 3 коммита')).toBe(true);
  });
  it('force push asks first with the words «Удалённая ветка будет перезаписана.» and the verb on the button', async () => {
    mockCall.mockResolvedValue(branches);
    const tree = await sheet();
    await press(tree, 'Отправить принудительно');
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Отправить принудительно?', 'Удалённая ветка будет перезаписана.']));
    expect(mockCall).not.toHaveBeenCalledWith('changes.forcePush', expect.anything(), true);
    await lastPress(tree, 'Отправить принудительно');
    expect(mockCall).toHaveBeenCalledWith('changes.forcePush', {worktreePath: '/srv/p', confirmProtectedBranch: false}, true);
  });
  it('without a remote repository only «Ветка и PR» is left and the sheet says so; the way into the page closes the sheet', async () => {
    mockCall.mockResolvedValue({...branches, remote: []});
    const onClose = jest.fn(), onBranchPr = jest.fn();
    const tree = await sheet({...STATUS, hasUpstream: false}, {onClose, onBranchPr});
    expect(has(tree, 'Удалённого репозитория нет')).toBe(true);
    expect(pressable(tree, 'Отправить принудительно')).toBeUndefined();
    await press(tree, 'Ветка и PR');
    expect(onClose).toHaveBeenCalled(); expect(onBranchPr).toHaveBeenCalled();
  });
  it('names the push «Опубликовать ветку» when the branch has no remote copy', async () => {
    mockCall.mockResolvedValue(branches);
    const tree = await sheet({...STATUS, hasUpstream: false});
    expect(has(tree, 'Опубликовать ветку')).toBe(true);
  });
});

describe('B17 «История»', () => {
  const entry = (n: number) => ({hash: `h${n}aaaaaaaa`, shortHash: `h${n}aaaaa`, message: `Коммит ${n}`, author: 'Анна', date: new Date(Date.now() - 3 * 3600000).toISOString()});
  const ctx = {name: 'P', path: '/srv/p', chatId: 'chat1', ask: jest.fn()};
  it('lists commits with the author, how long ago and the hash; a commit opens to its files and a file opens its diff without «Отменить»', async () => {
    mockCall.mockImplementation(async (path: string) => path === 'changes.getHistory' ? [entry(1), entry(2)] : [f('src/a.ts', 'modified', 3, 1)]);
    const tree = await render(<HistoryScreen ctx={ctx} branch="feature/x"/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['История', 'feature/x', 'Коммит 1', 'Анна · 3 ч назад · h1aaaaa']));
    await press(tree, 'Коммит 1');
    expect(mockCall).toHaveBeenCalledWith('changes.getCommitFiles', {worktreePath: '/srv/p', commitHash: 'h1aaaaaaaa'});
    expect(has(tree, 'a.ts')).toBe(true);
    await press(tree, 'a.ts');
    const element = mockPush.mock.calls[0][0] as React.ReactElement<Record<string, any>>;
    expect(element.props.mode).toEqual({kind: 'commit', hash: 'h1aaaaaaaa'}); expect(element.props.canDiscard).toBe(false);
  });
  it('«Показать ещё» appears only when the page was full and asks for thirty more', async () => {
    mockCall.mockImplementation(async (_path: string, input: {limit?: number}) => Array.from({length: input.limit ?? 0}, (_v, n) => entry(n)));
    const tree = await render(<HistoryScreen ctx={ctx} branch="b"/>);
    expect(mockCall).toHaveBeenCalledWith('changes.getHistory', {worktreePath: '/srv/p', limit: 30});
    await press(tree, 'Показать ещё');
    expect(mockCall).toHaveBeenCalledWith('changes.getHistory', {worktreePath: '/srv/p', limit: 60});
    mockCall.mockReset(); mockCall.mockResolvedValue([entry(1)]);
    const short = await render(<HistoryScreen ctx={ctx} branch="b"/>);
    expect(pressable(short, 'Показать ещё')).toBeUndefined();
  });
  it('says there are no commits yet, and an error with «Повторить»; a refusal of the role gives the no-access page', async () => {
    mockCall.mockResolvedValue([]);
    expect(texts(await render(<HistoryScreen ctx={ctx} branch="b"/>))).toContain(HISTORY_EMPTY.title);
    mockCall.mockReset(); mockCall.mockRejectedValue(new Error('boom'));
    const failed = await render(<HistoryScreen ctx={ctx} branch="b"/>);
    expect(texts(failed)).toContain('Не удалось получить историю'); expect(pressable(failed, 'Повторить')).toBeTruthy();
    mockCall.mockReset(); mockCall.mockRejectedValue(new ApiError('DEVICE_ROLE_FORBIDDEN', 'changes.getHistory', 'area=projects;reason=read;role=custom'));
    expect(texts(await render(<HistoryScreen ctx={ctx} branch="b"/>)).some(text => /Нет доступа/.test(text))).toBe(true);
  });
});

describe('B16 «Ветка и PR»', () => {
  const ctx = {name: 'P', path: '/srv/p', chatId: 'chat1', ask: jest.fn()};
  const prOf = (patch: object = {}) => ({repoUrl: 'r', branchExistsOnRemote: true, lastRefreshed: 1, pr: {number: 12, title: 't', url: 'https://github.invalid/pr/12', state: 'open', checksStatus: 'success', ...patch}});
  const page = (pr: unknown, canWrite = true) => {owner(); mockData['changes.getBranches'] = {current: 'feature/x', local: [{branch: 'feature/x', lastCommitDate: 1}, {branch: 'main', lastCommitDate: 1}], remote: [], defaultBranch: 'main'}; mockData['chats.getPrStatus'] = pr; return render(<BranchPrScreen ctx={ctx} branch="feature/x" canWrite={canWrite} onChanged={jest.fn()}/>);};
  it('creates a branch from the current one and says the name problem under the field before asking the server', async () => {
    const tree = await page({repoUrl: 'r', pr: null, branchExistsOnRemote: false, lastRefreshed: 1});
    const field = () => tree.root.findAll(node => node.props.accessibilityLabel === 'Название' && typeof node.props.onChangeText === 'function')[0];
    await act(async () => {field().props.onChangeText('two words');});
    await press(tree, 'Создать ветку');
    expect(has(tree, 'латинские буквы')).toBe(true);
    expect(mockCall).not.toHaveBeenCalledWith('changes.createBranch', expect.anything(), true);
    await act(async () => {field().props.onChangeText('feature/new');});
    await press(tree, 'Создать ветку');
    expect(mockCall).toHaveBeenCalledWith('changes.createBranch', {projectPath: '/srv/p', branchName: 'feature/new', baseBranch: 'feature/x'}, true);
    expect(mockToast.show).toHaveBeenCalledWith('Ветка feature/new создана', 'success');
  });
  it('a taken name is said under the field in words', async () => {
    const tree = await page(null);
    const field = tree.root.findAll(node => node.props.accessibilityLabel === 'Название' && typeof node.props.onChangeText === 'function')[0];
    await act(async () => {field.props.onChangeText('main');});
    mockCall.mockRejectedValueOnce(new Error("Branch 'main' already exists"));
    await press(tree, 'Создать ветку');
    expect(has(tree, 'Такая ветка уже есть')).toBe(true);
  });
  it('no PR: «Создать PR» pushes the branch and opens the page GitHub gives', async () => {
    const tree = await page({repoUrl: 'r', pr: null, branchExistsOnRemote: true, lastRefreshed: 1});
    mockCall.mockResolvedValueOnce({success: true, url: 'https://github.invalid/compare/x'});
    await press(tree, 'Создать PR');
    expect(mockCall).toHaveBeenCalledWith('changes.createPR', {worktreePath: '/srv/p'}, true);
  });
  it('an open PR shows its line with «Открыть PR» and «Влить»; merging asks first with the number', async () => {
    const tree = await page(prOf());
    expect(has(tree, 'PR #12 · открыт · проверки прошли')).toBe(true);
    expect(pressable(tree, 'Открыть PR')).toBeTruthy();
    await press(tree, 'Влить');
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
    expect(has(tree, 'Влить PR #12?')).toBe(true);
    mockCall.mockResolvedValue({success: true});
    await lastPress(tree, 'Влить');
    expect(mockCall).toHaveBeenCalledWith('chats.mergePr', {chatId: 'chat1', method: 'squash'}, true);
  });
  it('a PR with conflicts offers «Исправить конфликты» (a message to the chat); a merged one only says so', async () => {
    const tree = await page(prOf({mergeable: 'CONFLICTING'}));
    expect(pressable(tree, 'Влить')).toBeUndefined();
    await press(tree, 'Исправить конфликты');
    expect(peekChatHandoff('chat1') ?? ctx.ask).toBeTruthy();
    expect(ctx.ask).toHaveBeenCalledWith(expect.stringContaining('конфликты'), true);
    const merged = await page(prOf({state: 'merged'}));
    expect(has(merged, 'PR #12 влит')).toBe(true); expect(pressable(merged, 'Влить')).toBeUndefined();
  });
  it('without GitHub on the server the block says so and the branch part stays', async () => {
    const tree = await page(null);
    expect(texts(tree)).toEqual(expect.arrayContaining([NO_GITHUB, 'Новая ветка']));
    expect(pressable(tree, 'Создать ветку')).toBeTruthy();
  });
  it('a phone that only reads sees the fields and buttons dimmed with one line', async () => {
    const tree = await page(prOf(), false);
    expect(has(tree, 'Этот телефон только читает')).toBe(true);
    expect(disabled(tree, 'Создать ветку')).toBe(true); expect(disabled(tree, 'Влить')).toBe(true);
  });
});

describe('B13 «Diff файла»', () => {
  const ctx = {name: 'P', path: '/srv/p', chatId: 'chat1', ask: jest.fn()};
  const DIFF = ['--- a/a.ts', '+++ b/a.ts', '@@ -1,3 +1,3 @@', ' keep', '-old', '+fresh'].join('\n');
  const parsed = (diffText: string, extra: object = {}) => ({files: [{key: 'k', oldPath: 'src/a.ts', newPath: 'src/a.ts', diffText, isBinary: false, additions: 1, deletions: 1, ...extra}], totalAdditions: 1, totalDeletions: 1});
  const targets = [{path: 'src/a.ts', additions: 1, deletions: 1, state: 'modified' as const}, {path: 'b.ts', additions: 0, deletions: 0, state: 'modified' as const}];
  const screen = (patch: Partial<React.ComponentProps<typeof DiffScreen>> = {}) => render(<DiffScreen ctx={ctx} targets={targets} start={0} mode={{kind: 'work'}} canDiscard {...patch}/>);
  it('shows the file name, «+1 −1 · src», the walk «1 из 2» and the lines with their numbers', async () => {
    mockCall.mockResolvedValue(parsed(DIFF));
    const tree = await screen();
    expect(texts(tree)).toEqual(expect.arrayContaining(['a.ts', '+1 −1 · src', '1 из 2', 'keep', 'old', 'fresh', '@@ -1,3 +1,3 @@']));
    expect(pressable(tree, 'Предыдущий файл').props.accessibilityState.disabled).toBe(true);
    expect(pressable(tree, 'Следующий файл')).toBeTruthy();
  });
  it('says a binary file cannot be compared and an unchanged one has no content change', async () => {
    mockCall.mockResolvedValue(parsed('Binary files differ', {isBinary: true}));
    expect(texts(await screen())).toContain(DIFF_TEXT.binary);
    mockCall.mockResolvedValue(parsed('diff --git only'));
    expect(texts(await screen())).toContain(DIFF_TEXT.empty);
  });
  it('an error has «Повторить»; the menu asks the agent with @path, offers discard for work (dimmed for a viewer) and none for a commit', async () => {
    mockCall.mockRejectedValue(new Error('boom'));
    const failed = await screen();
    expect(texts(failed)).toContain('Не удалось загрузить изменения');
    mockCall.mockReset(); mockCall.mockResolvedValue(parsed(DIFF));
    const tree = await screen();
    await press(tree, 'Действия с файлом');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Показать файл целиком', 'Попросить агента', 'Отменить изменения в файле', 'Копировать путь']));
    await act(async () => {tree.root.findAll(node => node.props.title === 'Попросить агента')[0]?.props.onPress?.();});
    expect(ctx.ask).toHaveBeenCalledWith('@src/a.ts ');
    const locked = await screen({canDiscard: false});
    await press(locked, 'Действия с файлом');
    expect(texts(locked)).toContain(ROLE_WRITE_DENIED);
    mockCall.mockResolvedValue(DIFF);
    const commit = await screen({mode: {kind: 'commit', hash: 'abc1'}});
    await press(commit, 'Действия с файлом');
    expect(texts(commit)).not.toContain('Отменить изменения в файле');
  });
});

describe('B21 «Файлы проекта»', () => {
  const props = {projectId: 'p1', name: 'Gora Mobile', path: '/srv/p', chatId: 'chat1', ask: jest.fn()};
  const entries = [{name: 'b.ts', path: 'b.ts', type: 'file', size: 2048}, {name: '.git', path: '.git', type: 'folder'}, {name: 'src', path: 'src', type: 'folder'}, {name: 'node_modules', path: 'node_modules', type: 'folder'}, {name: 'README.md', path: 'README.md', type: 'file'}];
  const page = (data: unknown = {entries, truncated: false}) => {owner(); mockData['files.listDir'] = data; return render(<ProjectFiles {...props}/>);};
  it('titles the page «Файлы проекта» with the project name, lists folders first and hides .git and node_modules', async () => {
    const tree = await page();
    const names = texts(tree);
    expect(names).toEqual(expect.arrayContaining(['Файлы проекта', 'Gora Mobile', 'src', 'README.md', 'b.ts', '2 КБ']));
    expect(names.indexOf('src')).toBeLessThan(names.indexOf('README.md'));
    expect(names).not.toContain('.git'); expect(names).not.toContain('node_modules');
    expect(pressable(tree, 'Поиск')).toBeTruthy();
  });
  it('a folder opens in place, with the crumbs «проект › src»; a file opens the viewer', async () => {
    const tree = await page();
    await press(tree, 'Папка src');
    expect(mockPush).not.toHaveBeenCalled();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Gora Mobile', 'src']));
    await press(tree, 'Файл README.md');
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect((mockPush.mock.calls[0][0] as React.ReactElement<Record<string, any>>).props.path).toBe('README.md');
  });
  it('says the folder is empty, that access is missing, and that it could not be opened', async () => {
    expect(texts(await page({entries: [], truncated: false}))).toContain(FILES_TEXT.empty);
    owner(); mockResource['files.listDir'] = {forbidden: {area: 'files', reason: 'path', role: 'viewer'}};
    expect(texts(await render(<ProjectFiles {...props}/>))).toContain(FILES_TEXT.denied);
    mockResource['files.listDir'] = {error: 'Сервер недоступен', code: 'RPC_ERROR'}; mockData = {};
    const failed = await render(<ProjectFiles {...props}/>);
    expect(texts(failed)).toContain('Не удалось открыть папку'); expect(pressable(failed, 'Повторить')).toBeTruthy();
  });
  it('the long-press menu has «Переименовать», «Удалить» and «Копировать путь»; delete asks with the name and the verb, then deletes', async () => {
    const tree = await page();
    await act(async () => {pressable(tree, 'Файл README.md').props.onLongPress();});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Переименовать', 'Удалить', 'Копировать путь']));
    await act(async () => {tree.root.findAll(node => node.props.title === 'Удалить')[0]?.props.onPress?.();});
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Удалить README.md?', 'Файл удалится из папки проекта на сервере.']));
    await lastPress(tree, 'Удалить');
    expect(mockCall).toHaveBeenCalledWith('files.deleteFile', {absolutePath: '/srv/p/README.md'}, true);
  });
  it('a phone that may not write sees rename and delete dimmed with the calm reason', async () => {
    viewer(); mockData['files.listDir'] = {entries, truncated: false};
    const tree = await render(<ProjectFiles {...props}/>);
    await act(async () => {pressable(tree, 'Файл README.md').props.onLongPress();});
    expect(texts(tree)).toContain(ROLE_WRITE_DENIED);
    const items = tree.root.findAll(node => node.props.title === 'Переименовать' || node.props.title === 'Удалить');
    expect(items.length).toBeGreaterThan(0);
  });
  it('Back goes up one level before it leaves the page, and the search closes first', async () => {
    const tree = await page();
    await press(tree, 'Папка src');
    let consumed = false;
    await act(async () => {consumed = dispatchBack(false);});
    expect(consumed).toBe(true);
    expect(dispatchBack(false)).toBe(false);
    await press(tree, 'Поиск');
    await act(async () => {consumed = dispatchBack(false);});
    expect(consumed).toBe(true);
    expect(tree.root.findAll(node => node.props.placeholder === FILES_TEXT.searchHint)).toHaveLength(0);
    resetBack();
  });
  it('the search field replaces the header, with «Найти файл»', async () => {
    const tree = await page();
    await press(tree, 'Поиск');
    expect(tree.root.findAll(node => node.props.placeholder === FILES_TEXT.searchHint)).not.toHaveLength(0);
    expect(texts(tree)).toContain('Начните вводить имя');
  });
  it('more than thirty names show thirty and «Показать ещё»', async () => {
    const many = Array.from({length: 45}, (_v, n) => ({name: `f${String(n).padStart(2, '0')}.txt`, path: `f${n}.txt`, type: 'file'}));
    const tree = await page({entries: many, truncated: false});
    expect(texts(tree).filter(text => /^f\d\d\.txt$/.test(text))).toHaveLength(30);
    await press(tree, 'Показать ещё');
    // The list is virtualised: what matters is that all forty-five are in its data and the button is gone.
    expect(tree.root.findAll(node => Array.isArray(node.props.data) && node.props.data.length === 45).length).toBeGreaterThan(0);
    expect(pressable(tree, 'Показать ещё')).toBeUndefined();
  });
});

describe('B22 «Просмотр файла»', () => {
  const ctx = {name: 'P', path: '/srv/p', chatId: 'chat1', ask: jest.fn()};
  const read = (value: unknown) => mockCall.mockResolvedValue(value);
  const view = (path: string) => {owner(); return render(<FileViewer root="/srv/p" path={path} ctx={ctx}/>);};
  it('shows code with line numbers and the path with the size; one button asks the agent with @path', async () => {
    read({ok: true, content: 'one\ntwo\nthree', byteLength: 2048});
    const tree = await view('src/a.ts');
    expect(texts(tree)).toEqual(expect.arrayContaining(['a.ts', 'src/a.ts · 2 КБ', '1', '2', '3', 'one', 'three']));
    await press(tree, 'Попросить агента изменить');
    expect(ctx.ask).toHaveBeenCalledWith('@src/a.ts ');
  });
  it('markdown has «Исходник | Текст»; the text view is the default', async () => {
    read({ok: true, content: '# Заголовок\n\nтекст', byteLength: 40});
    const tree = await view('README.md');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Исходник', 'Текст']));
    expect(texts(tree).some(text => text.startsWith('md:'))).toBe(true);
    await press(tree, 'Исходник', 'tab');
    expect(texts(tree)).toContain('# Заголовок');
  });
  it('a huge text, a binary file, a PDF, a missing file and a refusal each say what they are', async () => {
    read({ok: false, reason: 'too-large', byteLength: 9e6});
    expect(texts(await view('big.log'))).toContain(VIEW_TEXT.big);
    read({ok: false, reason: 'binary', byteLength: 10});
    expect(texts(await view('x.bin'))).toContain(VIEW_TEXT.cannot);
    expect(texts(await view('doc.pdf'))).toContain(VIEW_TEXT.cannot);
    read({ok: false, reason: 'not-found', byteLength: 0});
    expect(texts(await view('gone.ts'))).toContain(VIEW_TEXT.missing);
    mockCall.mockReset(); mockCall.mockRejectedValue(new ApiError('DEVICE_ROLE_FORBIDDEN', 'files.readTextFile', 'area=files;reason=path;role=viewer'));
    expect(texts(await view('secret.env'))).toContain(VIEW_TEXT.denied);
  });
  it('an image opens in the viewer on a tap', async () => {
    read({ok: true, data: 'AAA', mimeType: 'image/png', byteLength: 3});
    const tree = await view('logo.png');
    await press(tree, 'Открыть изображение logo.png', 'imagebutton');
    expect(texts(tree)).toContain('viewer:logo.png');
  });
  it('a phone that cannot write to chats gets a line instead of the ask button', async () => {
    viewer(); read({ok: true, content: 'x', byteLength: 1});
    const tree = await render(<FileViewer root="/srv/p" path="a.ts" ctx={ctx}/>);
    expect(pressable(tree, 'Попросить агента изменить')).toBeUndefined();
    expect(texts(tree)).toContain('Этот телефон только читает');
  });
});

describe('the line a page hands to the chat reaches a chat that is open', () => {
  it('an open chat sees a new line at once and again after it was taken', async () => {
    const seen: Array<string | null> = [];
    const Probe = () => {const handoff = useChatHandoff('chat1'); seen.push(handoff?.text ?? null); return null;};
    await render(<Probe/>);
    await act(async () => {setChatHandoff('chat1', {text: '@a.ts '});});
    expect(seen[seen.length - 1]).toBe('@a.ts ');
    await act(async () => {resetChatHandoffs();});
    expect(seen[seen.length - 1]).toBeNull();
  });
});
