const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));

import {ApiError} from '../contracts/errors';
import {
  BIG_TEXT, TEXT_LINES, absolutePath, crumbs, dirRows, entryLine, forgetFiles, iconFor, isHidden, loadFile, parentDir, recalledFile, rememberFile, renameProblem, searchRows, sizeLine, textView, viewKind,
} from '../project-files';
import {fileMention, resetChatHandoffs, peekChatHandoff, setChatHandoff, takeChatHandoff, withHandoff} from '../chat-handoff';

beforeEach(() => {mockCall.mockReset(); forgetFiles(); resetChatHandoffs();});

describe('B21 the files of the project', () => {
  it('lists folders first, then files, each by name, and keeps .git, node_modules and dot files out', () => {
    const rows = dirRows([
      {name: 'b.ts', path: 'b.ts', type: 'file', size: 2048}, {name: '.git', path: '.git', type: 'folder'}, {name: 'src', path: 'src', type: 'folder'}, {name: 'node_modules', path: 'node_modules', type: 'folder'},
      {name: '.env', path: '.env', type: 'file'}, {name: 'a.png', path: 'a.png', type: 'file'}, {name: 'docs', path: 'docs', type: 'folder'},
    ]);
    expect(rows.map(row => row.name)).toEqual(['docs', 'src', 'a.png', 'b.ts']);
    expect(rows.map(row => row.icon)).toEqual(['folder', 'folder', 'image', 'file']);
    expect(dirRows([{name: '.git', path: '.git', type: 'folder'}], true)).toHaveLength(1);
    expect(isHidden('.github')).toBe(true); expect(isHidden('src')).toBe(false);
    expect(dirRows(null)).toEqual([]);
  });
  it('writes the second line only from what the server sent: size and age, a folder\'s count', () => {
    expect(entryLine({type: 'file'})).toBe('');
    expect(entryLine({type: 'file', size: 12 * 1024, mtimeMs: Date.now() - 3 * 3600000})).toMatch(/^12 КБ · изменён /);
    expect(entryLine({type: 'folder', count: 4})).toBe('4 элем.');
    expect(iconFor('x.mp4', false)).toBe('video'); expect(iconFor('x.PNG', false)).toBe('image'); expect(iconFor('x', true)).toBe('folder');
  });
  it('turns search hits into rows with the folder path under the name', () => {
    expect(searchRows([{path: 'src/components/Segments.tsx', type: 'file'}, {path: 'README.md', type: 'file'}])).toMatchObject([{name: 'Segments.tsx', line: 'src/components'}, {name: 'README.md', line: ''}]);
    expect(searchRows(undefined)).toEqual([]);
  });
  it('builds the path crumbs and the way up', () => {
    expect(crumbs('Проект', 'src/components')).toEqual([{label: 'Проект', dir: ''}, {label: 'src', dir: 'src'}, {label: 'components', dir: 'src/components'}]);
    expect(crumbs('Проект', '')).toHaveLength(1);
    expect(parentDir('src/components')).toBe('src'); expect(parentDir('src')).toBe('');
    expect(absolutePath('/srv/p/', '/src/a.ts')).toBe('/srv/p/src/a.ts');
  });
  it('checks a new name before asking the server', () => {
    expect(renameProblem('', 'a.ts')).toBe('Введите имя');
    expect(renameProblem('a.ts', 'a.ts')).toBe('');
    expect(renameProblem('x/y', 'a.ts')).not.toBe('');
    expect(renameProblem('..', 'a.ts')).not.toBe('');
    expect(renameProblem('b.ts', 'a.ts')).toBe('');
  });
});

describe('B22 the viewer', () => {
  it('chooses how to show a file by its name', () => {
    expect(viewKind('a.PNG')).toBe('image'); expect(viewKind('a.pdf')).toBe('pdf'); expect(viewKind('a.md')).toBe('markdown'); expect(viewKind('a.mp4')).toBe('other'); expect(viewKind('Makefile')).toBe('text');
  });
  it('shows a long text in parts of 2000 lines from 512 KB and everything below that', () => {
    const body = Array.from({length: 5000}, (_v, n) => `l${n}`).join('\n');
    expect(textView(body, BIG_TEXT, 1)).toMatchObject({more: false, total: 5000});
    const part = textView(body, BIG_TEXT + 1, 1);
    expect(part.lines).toHaveLength(TEXT_LINES); expect(part.more).toBe(true);
    expect(textView(body, BIG_TEXT + 1, 3).more).toBe(false);
    expect(textView('a\nb\n', 4, 1).lines).toEqual(['a', 'b']);
  });
  it('reads text, an image and the refusals of the server', async () => {
    mockCall.mockResolvedValueOnce({ok: true, content: 'hi', byteLength: 2});
    expect(await loadFile('/p', 'a.ts', 'text')).toEqual({state: 'text', content: 'hi', size: 2});
    expect(mockCall).toHaveBeenCalledWith('files.readTextFile', {filePath: '/p/a.ts'});
    mockCall.mockResolvedValueOnce({ok: true, data: 'AAA', mimeType: 'image/png', byteLength: 3});
    expect(await loadFile('/p', 'a.png', 'image')).toEqual({state: 'image', uri: 'data:image/png;base64,AAA', size: 3});
    mockCall.mockResolvedValueOnce({ok: false, reason: 'too-large', byteLength: 9e6});
    expect(await loadFile('/p', 'big.log', 'text')).toEqual({state: 'big', size: 9e6});
    mockCall.mockResolvedValueOnce({ok: false, reason: 'binary', byteLength: 5});
    expect(await loadFile('/p', 'x.bin', 'text')).toEqual({state: 'binary', size: 5});
    mockCall.mockResolvedValueOnce({ok: false, reason: 'not-found', byteLength: 0});
    expect(await loadFile('/p', 'gone.ts', 'text')).toEqual({state: 'missing'});
    expect(await loadFile('/p', 'a.pdf', 'pdf')).toEqual({state: 'binary', size: 0});
  });
  it('tells a role refusal and no link apart from a failure, and keeps the last files read', async () => {
    mockCall.mockRejectedValueOnce(new ApiError('DEVICE_ROLE_FORBIDDEN', 'files.readTextFile', 'area=files;reason=path;role=viewer'));
    expect(await loadFile('/p', 'a.ts', 'text')).toEqual({state: 'denied'});
    mockCall.mockRejectedValueOnce(new ApiError('NETWORK_UNCERTAIN'));
    expect(await loadFile('/p', 'a.ts', 'text')).toEqual({state: 'offline'});
    mockCall.mockRejectedValueOnce(new Error('weird'));
    expect(await loadFile('/p', 'a.ts', 'text')).toMatchObject({state: 'error'});
    expect(recalledFile('k')).toBeUndefined();
    rememberFile('k', {state: 'text', content: 'x', size: 1}); rememberFile('e', {state: 'missing'});
    expect(recalledFile('k')).toEqual({state: 'text', content: 'x', size: 1}); expect(recalledFile('e')).toBeUndefined();
    expect(sizeLine('src/a.ts', 2048)).toBe('src/a.ts · 2 КБ');
  });
});

describe('the line a page hands to the chat', () => {
  it('keeps one line per chat until the chat takes it once; a newer line replaces an older one', () => {
    setChatHandoff('c1', {text: '@src/a.ts '});
    setChatHandoff('c1', {text: '/review', send: true});
    expect(peekChatHandoff('c1')).toMatchObject({text: '/review', send: true});
    expect(peekChatHandoff('c2')).toBeNull();
    expect(takeChatHandoff('c1')?.text).toBe('/review');
    expect(takeChatHandoff('c1')).toBeNull();
  });
  it('puts a file in the composer as @path and a space, after the draft on its own line', () => {
    expect(fileMention('src/a.ts')).toBe('@src/a.ts ');
    expect(withHandoff('', '@a ')).toBe('@a ');
    expect(withHandoff('Посмотри  ', '@a ')).toBe('Посмотри\n@a ');
  });
});
