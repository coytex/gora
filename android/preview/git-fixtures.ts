import {ApiError} from '../src/gora/contracts/errors';

/**
 * Fixtures of the project folder screens (stream «project», step 2): the changes, a diff, the history, the git sheet, the branch and the pull
 * request, and the files of the project. The screen id (`?screen=`) says which case is asked for: `changes-*`, `pfiles-*`, `pfile-*`.
 * Fictional data: names and texts are made up.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
export function gitHandlers(screenId: string): Record<string, (i: Row) => unknown> {
  const is = (re: RegExp) => re.test(screenId);
  const G = {error: is(/^changes-error/), clean: is(/^changes-empty/), many: is(/^changes-many/), merge: is(/^changes-merge/), long: is(/^changes-long/), noGithub: is(/^changes-nogithub/), noRemote: is(/^changes-noremote/), old: is(/^changes-old/),
    pr: is(/^changes-pr-open/) ? 'open' : is(/^changes-pr-conflict/) ? 'conflict' : is(/^changes-pr-merged/) ? 'merged' : 'none', historyEmpty: is(/^changes-history-empty/)};
  const F = {old: is(/^pfiles-old/), empty: is(/^pfiles-empty/), denied: is(/^pfiles-denied/), error: is(/^pfiles-error/)};
  const file = (path: string, status: string, additions: number, deletions: number, extra: Row = {}): Row => ({path, status, additions, deletions, ...extra});
  const base: Row[] = [
    file('src/screens/ProjectScreen.tsx', 'modified', 42, 7), file('src/gora/project-changes.ts', 'untracked', 188, 0), file('src/screens/project/ChangesPane.tsx', 'untracked', 214, 0),
    file('src/gora/project-hub.ts', 'modified', 6, 3), file('docs/old-notes.md', 'deleted', 0, 31), file('assets/logo.png', 'modified', 0, 0), file('package-lock.json', 'modified', 12, 12),
  ];
  const longs: Row[] = [file('src/components/very/deeply/nested/folder/structure/that/keeps/going/ProjectSettingsAndPreferencesAdvancedConfigurationPanel.tsx', 'modified', 128, 64), file('README.md', 'modified', 3, 1)];
  const lots: Row[] = Array.from({length: 42}, (_v, n) => file(`src/generated/part-${String(n + 1).padStart(2, '0')}.ts`, n % 5 === 0 ? 'untracked' : 'modified', 5 + n, n % 4));
  const work = G.many ? lots : G.long ? longs : base;
  const status = () => {
    if (G.old) throw new ApiError('PROCEDURE_MISSING', 'changes.getStatus');
    if (G.error || is(/^project-(nogit|nofolder)/)) throw new ApiError('RPC_ERROR', 'changes.getStatus');
    const files = G.clean ? [] : work;
    return {branch: 'feature/changes', defaultBranch: 'main', againstBase: [], commits: [], staged: [], unstaged: files.filter(f => f.status !== 'untracked'), untracked: files.filter(f => f.status === 'untracked'),
      ahead: 2, behind: 0, pushCount: G.noRemote ? 0 : 2, pullCount: G.noRemote ? 0 : 1, hasUpstream: !G.noRemote, ...(G.merge ? {merging: true, conflicted: ['src/gora/project-hub.ts']} : {})};
  };
  const hunk = (path: string) => [
    `diff --git a/${path} b/${path}`, 'index 4f1c2a9..9be03d1 100644', `--- a/${path}`, `+++ b/${path}`,
    '@@ -12,9 +12,14 @@ export function ProjectScreen({projectId, name}: Props) {',
    ' const nav = useNav(), tabs = useTabs();', ' const toast = useToast();', "-const panes = availablePanes();", "-const segments = visibleSegments(workspace, panes);",
    "+const panes = availablePanes(); // «Изменения» is built now", "+const segments = visibleSegments(workspace, panes);", "+const [segment, setSegment] = useState<ProjectSegment>('chat');",
    "+const [visited, setVisited] = useState(new Set(['chat']));", "+const [source, setSource] = useState<ProjectSegment | null>(null);",
    ' const shown = segments.includes(segment) ? segment : chat;', ' return null;', ' }',
    ...Array.from({length: 14}, (_v, n) => ` // unchanged line ${n + 1}`),
    '@@ -40,4 +45,5 @@ function SegmentBody() {', ' const progress = useRef(new Animated.Value(0));', '-const first = true;', '+const first = useRef(true);', '+const second = useRef(false);', ' return null;',
  ].join('\n');
  const parsed = () => ({files: work.filter(f => f.path !== 'package-lock.json').map(f => ({key: `${f.path}->${f.path}`, oldPath: f.status === 'untracked' ? '/dev/null' : f.path, newPath: f.status === 'deleted' ? '/dev/null' : f.path,
    diffText: f.path === 'assets/logo.png' ? `diff --git a/${f.path} b/${f.path}\nBinary files a/${f.path} and b/${f.path} differ` : f.status === 'deleted' ? `diff --git a/${f.path} b/${f.path}\n--- a/${f.path}\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-# Old notes\n-\n-Nothing here.` : f.status === 'untracked' ? `diff --git a/${f.path} b/${f.path}\n--- /dev/null\n+++ b/${f.path}\n@@ -0,0 +1,4 @@\n+export const answer = 42;\n+export function ask() {\n+  return answer;\n+}` : hunk(f.path),
    isBinary: f.path === 'assets/logo.png', additions: f.additions, deletions: f.deletions, isNewFile: f.status === 'untracked', isDeletedFile: f.status === 'deleted'})), totalAdditions: 0, totalDeletions: 0});
  const authors = ['Анна Орлова', 'Gora', 'Пётр Лавров'];
  const history = (limit: number) => G.historyEmpty ? [] : Array.from({length: Math.min(limit, 75)}, (_v, n) => ({hash: `a1b2c3d${String(n).padStart(33, '0')}`, shortHash: `a1b2c${String(n).padStart(2, '0')}`, message: n === 0 ? 'Собрать экран «Изменения» и коммит' : n % 3 ? `Исправить мелочь в разделе ${n}` : 'Обновить зависимости и тесты', author: authors[n % 3], email: 'a@example.invalid', date: new Date(Date.now() - (n * 5 + 2) * 3600000).toISOString(), tags: []}));
  const tree: Record<string, Row[]> = {
    '': [{name: 'src', type: 'folder'}, {name: 'docs', type: 'folder'}, {name: 'assets', type: 'folder'}, {name: '.git', type: 'folder'}, {name: 'node_modules', type: 'folder'}, {name: '.env.example', type: 'file'}, {name: 'package.json', type: 'file', size: 1840, mtimeMs: Date.now() - 3 * 3600000}, {name: 'README.md', type: 'file', size: 5230, mtimeMs: Date.now() - 26 * 3600000}, {name: 'notes.pdf', type: 'file', size: 482000}, {name: 'build.log', type: 'file', size: 9000000}],
    src: [{name: 'components', type: 'folder'}, {name: 'gora', type: 'folder'}, {name: 'App.tsx', type: 'file', size: 12400, mtimeMs: Date.now() - 2 * 3600000}, {name: 'index.ts', type: 'file', size: 220}],
    'src/components': [{name: 'Segments.tsx', type: 'file', size: 4100}, {name: 'package-lock.json', type: 'file', size: 380000}, {name: 'very-long-component-name-that-does-not-fit-on-a-narrow-phone-screen.tsx', type: 'file', size: 1200}],
    docs: [{name: 'plan.md', type: 'file', size: 2400}],
    assets: [{name: 'logo.png', type: 'file', size: 18400}, {name: 'intro.mp4', type: 'file', size: 3400000}, {name: 'data.bin', type: 'file', size: 4096}],
  };
  const flat = ['src/App.tsx', 'src/index.ts', 'src/components/Segments.tsx', 'src/components/package-lock.json', 'src/gora/project-changes.ts', 'docs/plan.md', 'README.md', '.env.example', 'node_modules/left-pad/index.js', 'assets/logo.png'];
  const code = ["import React from 'react';", "import {View} from 'react-native';", '', '/** The root of the app: the tabs and the shell. */', 'export default function App() {', '  const [ready, setReady] = React.useState(false);', '  React.useEffect(() => {setReady(true);}, []);', '  if (!ready) return null;', '  return <View style={{flex: 1}}/>;', '}'];
  return {
    'changes.getStatus': status,
    'chats.getParsedDiff': parsed,
    'changes.readMultipleWorkingFiles': (i) => Object.fromEntries((i.files ?? []).map((f: Row) => [f.key, {ok: true, content: 'export const answer = 42;\n'}])),
    'changes.getHistory': (i) => history(i.limit ?? 50),
    'changes.getCommitFiles': () => [file('src/screens/ProjectScreen.tsx', 'modified', 42, 7), file('src/gora/project-changes.ts', 'added', 188, 0), file('docs/old-notes.md', 'deleted', 0, 31)],
    'changes.getCommitFileDiff': (i) => hunk(i.filePath),
    'changes.getBranches': () => ({current: 'feature/changes', local: [{branch: 'feature/changes', lastCommitDate: Date.now()}, {branch: 'main', lastCommitDate: Date.now() - 86400000}, {branch: 'feature/preview', lastCommitDate: Date.now() - 3 * 86400000}], remote: G.noRemote ? [] : ['main', 'feature/changes'], defaultBranch: 'main', checkedOutBranches: {}}),
    'changes.getGitHubStatus': () => null,
    'chats.getPrStatus': () => G.noGithub ? null : {repoUrl: 'https://github.invalid/studio/app', branchExistsOnRemote: true, lastRefreshed: Date.now(),
      pr: G.pr === 'none' ? null : {number: 12, title: 'Экран «Изменения»', url: 'https://github.invalid/studio/app/pull/12', state: G.pr === 'merged' ? 'merged' : 'open', checksStatus: 'success', mergeable: G.pr === 'conflict' ? 'CONFLICTING' : 'MERGEABLE'}},
    'changes.atomicCommit': () => ({success: true, hash: 'abc1234'}), 'chats.generateCommitMessage': () => ({message: 'Собрать экран изменений проекта'}),
    'changes.discardMultipleChanges': () => ({success: true}), 'changes.deleteMultipleUntracked': () => ({success: true}), 'changes.discardChanges': () => ({success: true}), 'changes.deleteUntracked': () => ({success: true}),
    'changes.fetch': () => ({success: true}), 'changes.pull': () => ({success: true}), 'changes.push': () => ({success: true}), 'changes.forcePush': () => ({success: true}), 'changes.mergeFromDefault': () => ({success: true}),
    'changes.createBranch': (i) => ({success: true, branchName: i.branchName}), 'changes.createPR': () => ({success: true, url: 'https://github.invalid/studio/app/compare/feature/changes?expand=1', opened: false}),
    'chats.updatePrInfo': () => ({ok: true}), 'chats.mergePr': () => ({success: true}),
    'files.listDir': (i) => {
      if (F.old) throw new ApiError('PROCEDURE_MISSING', 'files.listDir');
      if (F.denied) throw new ApiError('DEVICE_ROLE_FORBIDDEN', 'files.listDir', 'area=files;reason=path;role=viewer');
      if (F.error) throw new ApiError('RPC_ERROR', 'files.listDir');
      if (F.empty) return {entries: [], truncated: false};
      const dir = i.dir ?? '';
      return {entries: (tree[dir] ?? []).map(e => ({...e, path: dir ? `${dir}/${e.name}` : e.name})), truncated: false};
    },
    'files.search': (i) => flat.filter(p => p.toLowerCase().includes(String(i.query ?? '').toLowerCase())).slice(0, i.limit ?? 30).map(p => ({path: p, type: 'file'})),
    'files.readTextFile': (i) => {
      const name = String(i.filePath).split('/').pop() ?? '';
      if (name === 'build.log') return {ok: false, reason: 'too-large', byteLength: 9000000};
      if (name === 'data.bin') return {ok: false, reason: 'binary', byteLength: 4096};
      if (name === 'missing.txt') return {ok: false, reason: 'not-found', byteLength: 0};
      if (/\.md$/.test(name)) return {ok: true, byteLength: 540, content: '# Gora Mobile\n\nПриложение для управления агентами.\n\n- Чат проекта\n- Задачи\n- **Изменения**\n\n```ts\nconst answer = 42;\n```\n'};
      return {ok: true, byteLength: 1240, content: code.join('\n')};
    },
    'files.readBinaryFile': () => ({ok: true, mimeType: 'image/svg+xml', byteLength: 18400, data: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#dfe6ff"/><circle cx="160" cy="100" r="54" fill="#0034FF"/></svg>')}),
    'files.renameFile': (i) => ({success: true, newPath: String(i.absolutePath).replace(/[^/]+$/, i.newName)}), 'files.deleteFile': () => ({success: true}),
  };
}
