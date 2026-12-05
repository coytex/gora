const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));

import {ApiError} from '../contracts/errors';
import {
  PAGE, ago, aheadBehind, aheadBehindText, branchNameProblem, branchSubtitle, changeRows, commitHint, commitLabel, commitMessageFor, commitSelected, discardFiles, discardTitle, gitFailureText, githubUnavailable, hasRemote, historyLine, historyRows,
  loadDiffText, localBranches, mergeInProgress, mergePullRequest, plusMinus, prView, runGitAction, totals, NO_LINK,
} from '../project-changes';
import {BIG_DIFF, DIFF_PART, diffOfNewFile, numberDigits, parseUnifiedDiff, visibleRows} from '../project-diff';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import type {ChangedFile, GitChangesStatus} from '../contracts';

const f = (path: string, status: ChangedFile['status'], additions = 0, deletions = 0): ChangedFile => ({path, status, additions, deletions});
beforeEach(() => {mockCall.mockReset();});

describe('B12 the list of changed files', () => {
  it('joins staged, unstaged and untracked by path: one row for a file edited after «add», its lines added up, the new file marked', () => {
    const rows = changeRows({staged: [f('a.ts', 'modified', 2, 1), f('c.ts', 'added', 9, 0)], unstaged: [f('a.ts', 'modified', 3, 0), f('b.ts', 'deleted', 0, 5)], untracked: [f('new/z.ts', 'untracked', 4, 0)]});
    expect(rows.map(row => row.path)).toEqual(['a.ts', 'b.ts', 'c.ts', 'new/z.ts']);
    expect(rows[0]).toMatchObject({additions: 5, deletions: 1, state: 'modified', label: 'изменён', name: 'a.ts', dir: ''});
    expect(rows[1]).toMatchObject({state: 'deleted', label: 'удалён'});
    expect(rows[2]).toMatchObject({state: 'new', label: 'новый', untracked: false});
    expect(rows[3]).toMatchObject({state: 'new', untracked: true, name: 'z.ts', dir: 'new'});
    expect(totals(rows)).toEqual({additions: 18, deletions: 6});
    expect(plusMinus(42, 7)).toBe('+42 −7');
  });
  it('has no letters M, A, D or «?» for states: only words', () => {
    const rows = changeRows({unstaged: [f('a', 'modified'), f('b', 'renamed'), f('c', 'deleted')], untracked: [f('d', 'untracked')]});
    expect(rows.map(row => row.label)).toEqual(['изменён', 'переименован', 'удалён', 'новый']);
  });
  it('survives a malformed answer', () => {
    expect(changeRows(null)).toEqual([]);
    expect(changeRows({staged: 'x' as unknown as ChangedFile[], unstaged: [null as unknown as ChangedFile, {path: 'ok.ts', status: 'modified', additions: NaN, deletions: 1}]}).map(row => [row.path, row.additions])).toEqual([['ok.ts', 0]]);
  });
  it('says how far the branch is ahead of and behind its remote copy, nothing at zero or without a remote', () => {
    expect(aheadBehind({hasUpstream: true, pushCount: 2, pullCount: 0})).toEqual({up: 2, down: 0});
    expect(aheadBehindText({up: 2, down: 0})).toBe('↑2');
    expect(aheadBehindText({up: 0, down: 0})).toBe('');
    expect(aheadBehind({hasUpstream: false, pushCount: 3})).toEqual({up: 0, down: 0});
    expect(branchSubtitle({branch: 'feature/x', hasUpstream: true, pushCount: 2, pullCount: 0})).toBe('feature/x · ↑2 ↓0');
    expect(branchSubtitle({branch: 'main', hasUpstream: false})).toBe('main');
  });
  it('holds the commit while a merge is not finished and tells why; an empty selection says what to do', () => {
    expect(mergeInProgress({merging: true})).toBe(true);
    expect(mergeInProgress({conflicted: ['a.ts']})).toBe(true);
    expect(mergeInProgress({conflicted: []})).toBe(false);
    expect(mergeInProgress({} as GitChangesStatus)).toBe(false);
    expect(commitLabel(3)).toBe('Закоммитить · 3');
    expect(commitLabel(0)).toBe('Закоммитить');
    expect(commitHint(0, false)).toBe('Выберите файлы');
    expect(commitHint(2, true)).toBe('Сначала решите конфликт');
    expect(commitHint(2, false)).toBe('');
  });
  it('words the discard dialog for one file and for several', () => {
    const rows = changeRows({unstaged: [f('src/app.ts', 'modified'), f('b.ts', 'modified')]});
    expect(discardTitle([rows[1]])).toBe('Отменить изменения в app.ts?');
    expect(discardTitle(rows)).toBe('Отменить изменения в 2 файлах?');
    expect(PAGE).toBe(30);
  });
  it('discards tracked files to the last commit and deletes new ones, each by its own procedure', async () => {
    mockCall.mockResolvedValue({success: true});
    const rows = changeRows({unstaged: [f('a.ts', 'modified')], untracked: [f('n.ts', 'untracked')]});
    await discardFiles({path: '/p', chatId: 'c'}, rows);
    expect(mockCall).toHaveBeenCalledWith('changes.discardMultipleChanges', {worktreePath: '/p', filePaths: ['a.ts']}, true);
    expect(mockCall).toHaveBeenCalledWith('changes.deleteMultipleUntracked', {worktreePath: '/p', filePaths: ['n.ts']}, true);
  });
});

describe('errors of git in words', () => {
  it('turns server English into Russian, never the raw text', () => {
    expect(gitFailureText(new Error('Cannot pull with uncommitted changes. Please commit'))).toBe('Есть незакоммиченные правки: закоммитьте их или отмените');
    expect(gitFailureText(new Error('Merge failed due to conflicts. The operation has been aborted'))).toBe('Конфликт слияния: откройте задачу в Чате');
    expect(gitFailureText(new Error("fatal: could not read Username for 'https://github.com'"))).toBe('Нужен вход в GitHub на сервере');
    expect(gitFailureText(new Error("Cannot force push to protected branch 'main'"))).toBe('Ветка защищена: принудительная отправка отключена');
    expect(gitFailureText(new Error("Branch 'x' already exists"))).toBe('Такая ветка уже есть');
    expect(gitFailureText(new Error('! [rejected] main -> main (non-fast-forward)'))).toBe('Удалённая ветка ушла вперёд: сначала «Обновить из удалённого»');
    expect(gitFailureText(new Error('pre-commit hook failed'))).toBe('Проверка перед коммитом не пропустила его');
    expect(gitFailureText(new Error('some other strange thing'))).not.toMatch(/strange/);
  });
  it('keeps the server\'s own Russian message, says «Нет связи» offline and the role line for a refusal', () => {
    expect(gitFailureText(new ApiError('NETWORK_UNCERTAIN'))).toBe(NO_LINK);
    expect(gitFailureText(new ApiError('DEVICE_ROLE_FORBIDDEN', 'changes.push', 'area=projects;reason=write;role=viewer'))).toBe(ROLE_WRITE_DENIED);
    const own = Object.assign(new Error('Папка занята другим процессом'), {code: 'RPC_ERROR'});
    expect(gitFailureText(own)).toBe('Папка занята другим процессом');
  });
});

describe('B14 the commit', () => {
  it('takes the typed message as it is', async () => {
    expect(await commitMessageFor({path: '/p', chatId: 'c'}, ['a.ts'], '  Исправить  ')).toBe('Исправить');
    expect(mockCall).not.toHaveBeenCalled();
  });
  it('asks Gora to write the message when the field is empty, and falls back to a plain line when it cannot', async () => {
    mockCall.mockResolvedValueOnce({message: 'Собрать экран изменений'});
    expect(await commitMessageFor({path: '/p', chatId: 'c'}, ['a.ts', 'b.ts'], '')).toBe('Собрать экран изменений');
    expect(mockCall).toHaveBeenCalledWith('chats.generateCommitMessage', {chatId: 'c', filePaths: ['a.ts', 'b.ts']}, true);
    mockCall.mockRejectedValueOnce(new Error('boom'));
    expect(await commitMessageFor({path: '/p', chatId: 'c'}, ['src/a.ts'], '')).toBe('Изменения в a.ts');
    mockCall.mockRejectedValueOnce(new ApiError('NETWORK_UNCERTAIN'));
    await expect(commitMessageFor({path: '/p', chatId: 'c'}, ['a.ts'], '')).rejects.toBeTruthy();
  });
  it('commits exactly the chosen files, then pushes (publishing a branch with no remote copy) when asked', async () => {
    mockCall.mockResolvedValue({success: true, hash: 'abc'});
    const done = await commitSelected({path: '/p', chatId: 'c'}, ['a.ts'], 'Сообщение', true, false);
    expect(done).toEqual({ok: true, message: 'Сообщение', pushed: true});
    expect(mockCall).toHaveBeenCalledWith('changes.atomicCommit', {worktreePath: '/p', filePaths: ['a.ts'], message: 'Сообщение'}, true);
    expect(mockCall).toHaveBeenCalledWith('changes.push', {worktreePath: '/p', setUpstream: true}, true);
  });
  it('keeps a good commit when the push fails and says so; a failed commit never pushes', async () => {
    mockCall.mockResolvedValueOnce({success: true}).mockRejectedValueOnce(new Error("could not read Username for 'https://github.com'"));
    const half = await commitSelected({path: '/p', chatId: 'c'}, ['a.ts'], 'm', true, true);
    expect(half).toEqual({ok: true, message: 'm', pushed: false, pushError: 'Нужен вход в GitHub на сервере'});
    mockCall.mockReset(); mockCall.mockRejectedValueOnce(new Error('pre-commit hook failed'));
    const failed = await commitSelected({path: '/p', chatId: 'c'}, ['a.ts'], 'm', true, true);
    expect(failed).toEqual({ok: false, error: 'Проверка перед коммитом не пропустила его'});
    expect(mockCall).toHaveBeenCalledTimes(1);
  });
});

describe('B15 «Git»', () => {
  const ref = {path: '/p', chatId: 'c'};
  it('«Обновить из удалённого»: fetch, then pull only when there is something; the line says how much', async () => {
    mockCall.mockImplementation(async (path: string) => path === 'changes.getStatus' ? {hasUpstream: true, pullCount: 3, pushCount: 0} : {success: true});
    expect(await runGitAction('update', ref, null, 'main')).toEqual({ok: true, text: 'Получено 3 коммита'});
    expect(mockCall.mock.calls.map(call => call[0])).toEqual(['changes.fetch', 'changes.getStatus', 'changes.pull']);
    mockCall.mockReset(); mockCall.mockImplementation(async (path: string) => path === 'changes.getStatus' ? {hasUpstream: true, pullCount: 0} : {success: true});
    expect(await runGitAction('update', ref, null, 'main')).toEqual({ok: true, text: 'Нового нет'});
    expect(mockCall.mock.calls.map(call => call[0])).toEqual(['changes.fetch', 'changes.getStatus']);
  });
  it('«Отправить» publishes a branch without a remote copy; the merge names the main branch; a conflict is said in words', async () => {
    mockCall.mockResolvedValue({success: true});
    expect(await runGitAction('push', ref, {hasUpstream: false} as GitChangesStatus, 'main')).toEqual({ok: true, text: 'Ветка опубликована'});
    expect(mockCall).toHaveBeenLastCalledWith('changes.push', {worktreePath: '/p', setUpstream: true}, true);
    expect(await runGitAction('merge', ref, null, 'develop')).toEqual({ok: true, text: 'Влито из develop'});
    mockCall.mockRejectedValueOnce(new Error('Merge failed due to conflicts.'));
    expect(await runGitAction('merge', ref, null, 'main')).toEqual({ok: false, text: 'Конфликт слияния: откройте задачу в Чате'});
  });
  it('never confirms a protected branch for force push', async () => {
    mockCall.mockResolvedValue({success: true});
    await runGitAction('force', ref, null, 'main');
    expect(mockCall).toHaveBeenCalledWith('changes.forcePush', {worktreePath: '/p', confirmProtectedBranch: false}, true);
  });
  it('knows a remote from the tracking branch or the remote branches', () => {
    expect(hasRemote({current: 'a', local: [], remote: [], defaultBranch: 'main'}, {hasUpstream: false} as GitChangesStatus)).toBe(false);
    expect(hasRemote({current: 'a', local: [], remote: ['main'], defaultBranch: 'main'}, null)).toBe(true);
    expect(hasRemote(null, {hasUpstream: true} as GitChangesStatus)).toBe(true);
  });
});

describe('B16 branch and pull request', () => {
  it('checks the name before the server does', () => {
    expect(branchNameProblem('')).toBe('');
    expect(branchNameProblem('feature/new-screen_2')).toBe('');
    for (const bad of ['two words', 'a..b', '-start', '.hidden', 'end.', 'x@{y', 'имя']) expect(branchNameProblem(bad)).not.toBe('');
  });
  it('lists the local and remote branches once', () => {
    expect(localBranches({current: 'a', local: [{branch: 'a', lastCommitDate: 1}, {branch: 'b', lastCommitDate: 1}], remote: ['b', 'c'], defaultBranch: 'main'})).toEqual(['a', 'b', 'c']);
  });
  it('words the PR line: open with checks, with conflicts, merged, closed, none', () => {
    const pr = (patch: object) => ({repoUrl: 'r', branchExistsOnRemote: true, lastRefreshed: 1, pr: {number: 12, title: 't', url: 'u', state: 'open', checksStatus: 'success', ...patch}}) as never;
    expect(prView(pr({}))).toMatchObject({kind: 'open', line: 'PR #12 · открыт · проверки прошли', conflict: false});
    expect(prView(pr({mergeable: 'CONFLICTING'}))).toMatchObject({kind: 'open', conflict: true, line: 'PR #12 · открыт · есть конфликты'});
    expect(prView(pr({state: 'merged'}))).toMatchObject({kind: 'merged', line: 'PR #12 влит'});
    expect(prView(pr({state: 'closed'}))).toMatchObject({kind: 'closed', line: 'PR #12 закрыт'});
    expect(prView(pr({checksStatus: 'none', state: 'draft'}))).toMatchObject({kind: 'open', line: 'PR #12 · черновик', draft: true});
    expect(prView({repoUrl: 'r', pr: null} as never)).toEqual({kind: 'none'});
    expect(prView(null)).toEqual({kind: 'none'});
  });
  it('tells the server the PR number before merging it', async () => {
    mockCall.mockResolvedValue({success: true});
    expect(await mergePullRequest({path: '/p', chatId: 'c'}, {number: 12, url: 'u'})).toEqual({ok: true, text: 'PR #12 влит'});
    expect(mockCall.mock.calls.map(call => call[0])).toEqual(['chats.updatePrInfo', 'chats.mergePr']);
    mockCall.mockReset(); mockCall.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('MERGE_CONFLICT: This PR has merge conflicts'));
    expect(await mergePullRequest({path: '/p', chatId: 'c'}, {number: 12, url: 'u'})).toEqual({ok: false, text: 'Конфликт слияния: откройте задачу в Чате'});
    expect(githubUnavailable(new Error('x'))).toBe(true);
    expect(githubUnavailable(new ApiError('NETWORK_UNCERTAIN'))).toBe(false);
  });
});

describe('B17 history', () => {
  it('reads the rows, with a line «автор · давно · хэш»', () => {
    const rows = historyRows([{hash: 'a1b2c3d4e5', shortHash: 'a1b2c3d', message: 'Починить', author: 'Анна', date: new Date(Date.now() - 3 * 3600000).toISOString()}, null as never, {hash: 'ff', shortHash: '', message: '', author: '', date: 0}]);
    expect(rows).toHaveLength(2);
    expect(historyLine(rows[0], ago(rows[0].when))).toBe('Анна · 3 ч назад · a1b2c3d');
    expect(rows[1]).toMatchObject({message: 'Без описания', short: 'ff'});
    expect(historyRows(undefined)).toEqual([]);
  });
  it('says how long ago in minutes, hours, days, then the date', () => {
    const now = Date.UTC(2026, 10, 20, 12, 0, 0);
    expect(ago(now - 20000, now)).toBe('только что');
    expect(ago(now - 5 * 60000, now)).toBe('5 мин назад');
    expect(ago(now - 3 * 3600000, now)).toBe('3 ч назад');
    expect(ago(now - 2 * 86400000, now)).toBe('2 дн назад');
    expect(ago(now - 30 * 86400000, now)).toMatch(/окт/);
    expect(ago('not a date', now)).toBe('');
  });
});

const DIFF = ['diff --git a/a.ts b/a.ts', 'index 1..2 100644', '--- a/a.ts', '+++ b/a.ts', '@@ -1,5 +1,6 @@ function x()', ' one', '-two', '+TWO', '+three', ' four', ' five', '\\ No newline at end of file'].join('\n');
describe('B13 the diff of a file', () => {
  it('numbers the lines of the new file, marks added and removed ones, and counts them', () => {
    const parsed = parseUnifiedDiff(DIFF);
    expect(parsed.additions).toBe(2); expect(parsed.deletions).toBe(1); expect(parsed.hunks).toBe(1);
    expect(parsed.rows[0]).toEqual({kind: 'hunk', text: '@@ -1,5 +1,6 @@ function x()'});
    const lines = parsed.rows.filter(row => row.kind !== 'hunk' && row.kind !== 'fold') as Array<{kind: string; text: string; no: number | null}>;
    expect(lines.map(line => [line.kind, line.no, line.text])).toEqual([['ctx', 1, 'one'], ['del', null, 'two'], ['add', 2, 'TWO'], ['add', 3, 'three'], ['ctx', 4, 'four'], ['ctx', 5, 'five']]);
  });
  it('folds a run of unchanged lines longer than six to «… N строк», keeping three beside a change', () => {
    const many = Array.from({length: 20}, (_v, n) => ` ctx${n}`);
    const parsed = parseUnifiedDiff(['--- a/x', '+++ b/x', '@@ -1,22 +1,22 @@', '+top', ...many, '+bottom'].join('\n'));
    const kinds = parsed.rows.map(row => row.kind);
    expect(kinds.filter(kind => kind === 'fold')).toHaveLength(1);
    const fold = parsed.rows.find(row => row.kind === 'fold') as {lines: unknown[]; key: string};
    expect(fold.lines).toHaveLength(14);
    expect(kinds.slice(0, 5)).toEqual(['hunk', 'add', 'ctx', 'ctx', 'ctx']);
    const open = visibleRows(parsed.rows, new Set([fold.key]), 1);
    expect(open.rows.some(row => row.kind === 'fold')).toBe(false);
    expect(open.total).toBe(parsed.rows.length - 1 + 14);
  });
  it('does not fold a short run, and a diff without hunks has no rows', () => {
    const parsed = parseUnifiedDiff(['--- a/x', '+++ b/x', '@@ -1,8 +1,8 @@', ...Array.from({length: 6}, (_v, n) => ` c${n}`), '-gone'].join('\n'));
    expect(parsed.rows.some(row => row.kind === 'fold')).toBe(false);
    expect(parseUnifiedDiff('Binary files a/x and b/x differ').rows).toEqual([]);
    expect(parseUnifiedDiff(null).rows).toEqual([]);
  });
  it('cuts a diff of more than 2000 rows to 800 and gives the next 800 on demand', () => {
    const text = ['--- a/x', '+++ b/x', `@@ -0,0 +1,${BIG_DIFF + 500} @@`, ...Array.from({length: BIG_DIFF + 500}, (_v, n) => `+line ${n}`)].join('\n');
    const parsed = parseUnifiedDiff(text);
    const first = visibleRows(parsed.rows, new Set(), 1);
    expect(first.rows).toHaveLength(DIFF_PART); expect(first.more).toBe(true); expect(first.total).toBe(BIG_DIFF + 501);
    expect(visibleRows(parsed.rows, new Set(), 2).rows).toHaveLength(2 * DIFF_PART);
    expect(visibleRows(parsed.rows, new Set(), 4).more).toBe(false);
  });
  it('makes a diff of a new file where every line is added, and sizes the number column by the biggest number', () => {
    const parsed = parseUnifiedDiff(diffOfNewFile('a\nb\n'));
    expect(parsed.additions).toBe(2);
    expect(diffOfNewFile('')).toBe('');
    expect(numberDigits(parsed.rows)).toBe(2);
    expect(numberDigits(parseUnifiedDiff(['@@ -1 +12000 @@', '+x'].join('\n')).rows)).toBe(5);
  });
  it('loads a working file from the parsed diff, a new file from its content, a commit file from the commit; binary and empty are told apart', async () => {
    const parsed = {files: [{key: 'k', oldPath: 'a.ts', newPath: 'a.ts', diffText: DIFF, isBinary: false, additions: 2, deletions: 1}, {key: 'b', oldPath: 'logo.png', newPath: 'logo.png', diffText: 'Binary files', isBinary: true, additions: 0, deletions: 0}], totalAdditions: 2, totalDeletions: 1};
    const ref = {path: '/p', chatId: 'c'}, work = {kind: 'work' as const}, getParsed = async () => parsed;
    expect(await loadDiffText(ref, work, {path: 'a.ts'}, getParsed)).toEqual({state: 'ok', text: DIFF});
    expect(await loadDiffText(ref, work, {path: 'logo.png'}, getParsed)).toEqual({state: 'binary'});
    expect(await loadDiffText(ref, work, {path: 'package-lock.json'}, getParsed)).toEqual({state: 'empty'});
    mockCall.mockResolvedValueOnce({file: {ok: true, content: 'x\ny\n'}});
    expect(await loadDiffText(ref, work, {path: 'new.lock', untracked: true}, getParsed)).toMatchObject({state: 'ok'});
    mockCall.mockResolvedValueOnce({file: {ok: false}});
    expect(await loadDiffText(ref, work, {path: 'new.bin', untracked: true}, getParsed)).toEqual({state: 'binary'});
    mockCall.mockResolvedValueOnce(DIFF);
    expect(await loadDiffText(ref, {kind: 'commit', hash: 'abc1'}, {path: 'a.ts'}, getParsed)).toEqual({state: 'ok', text: DIFF});
    expect(mockCall).toHaveBeenLastCalledWith('changes.getCommitFileDiff', {worktreePath: '/p', commitHash: 'abc1', filePath: 'a.ts'});
    mockCall.mockRejectedValueOnce(new ApiError('NETWORK_UNCERTAIN'));
    expect(await loadDiffText(ref, {kind: 'commit', hash: 'abc1'}, {path: 'a.ts'}, getParsed)).toEqual({state: 'error', text: NO_LINK});
  });
  it('a working tree too big for one frame is a calm «too large» slot, not a raw failure', async () => {
    const ref = {path: '/p', chatId: 'c'};
    expect(await loadDiffText(ref, {kind: 'work'}, {path: 'a.ts'}, async () => {throw new ApiError('FRAME_TOO_LARGE');})).toEqual({state: 'toolarge'});
    expect(await loadDiffText(ref, {kind: 'work'}, {path: 'a.ts'}, async () => {throw new ApiError('HTTP_413');})).toEqual({state: 'toolarge'});
  });
});
