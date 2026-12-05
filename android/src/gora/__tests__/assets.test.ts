import {assetPath, baseName, entryOf, iconOf, isRelativePath, isServerPath, joinProjectPath, openKindOf, RELATIVE_PATH, SERVER_PATH, typeLabel} from '../assets';

describe('how a chat file opens', () => {
  it('shows small text, Markdown and JSON in the sheet', () => {
    expect(openKindOf({name: 'a.md', mime: 'text/markdown', size: 4000})).toBe('text');
    expect(openKindOf({name: 'a.json', mime: 'application/json', size: 4000})).toBe('text');
    expect(openKindOf({name: 'notes.md', mime: 'application/octet-stream', size: 100})).toBe('text');
    expect(openKindOf({name: 'big.log', mime: 'text/plain', size: 5 * 1024 * 1024})).toBe('external');
  });
  it('opens a PDF in the app and everything else in another app', () => {
    expect(openKindOf({name: 'x.pdf', mime: 'application/pdf', size: 10})).toBe('pdf');
    expect(openKindOf({name: 'x.pdf', mime: 'application/pdf', size: 10}, false)).toBe('external');
    expect(openKindOf({name: 'app.apk', mime: 'application/vnd.android.package-archive', size: 10})).toBe('external');
  });
  it('maps an asset to the native path the file layer understands', () => {
    expect(assetPath('abc12345')).toBe('asset:abc12345');
    expect(entryOf({id: 'abc12345', name: 'x.pdf', mime: 'application/pdf', size: 7})).toMatchObject({path: 'asset:abc12345', name: 'x.pdf', size: 7, kind: 'file'});
  });
  it('labels files', () => {
    expect(typeLabel({name: 'Отчёт.md', mime: 'text/markdown'})).toBe('Markdown');
    expect(typeLabel({name: 'smeta.PDF', mime: 'application/pdf'})).toBe('PDF');
    expect(iconOf({name: 'a.png', mime: 'image/png'})).toBe('image');
    expect(iconOf({name: 'a.zip', mime: 'application/zip'})).toBe('archive');
  });
});

describe('server paths in agent text', () => {
  const find = (text: string) => [...text.matchAll(SERVER_PATH)].map(match => match[0]);
  it('finds absolute paths that end in a file name with an extension, without trailing punctuation', () => {
    expect(find('Файл тут: /srv/files/workspaces/app/docs/report.md.')).toEqual(['/srv/files/workspaces/app/docs/report.md']);
    expect(find('см. (/Users/demo/Desktop/отчёт.pdf), далее')).toEqual(['/Users/demo/Desktop/отчёт.pdf']);
  });
  it('leaves folders, URLs and relative paths alone', () => {
    expect(find('папка /srv/files/workspaces/app/')).toEqual([]);
    expect(find('https://example.com/srv/a/b.txt')).toEqual([]);
    expect(find('src/screens/chat/Conversation.tsx')).toEqual([]);
  });
  it('recognises a whole inline-code span as a path', () => {
    expect(isServerPath('/srv/a/b.png')).toBe(true);
    expect(isServerPath('npm run test')).toBe(false);
    expect(baseName('/srv/a/b.png')).toBe('b.png');
  });
});

describe('images and relative paths in chat', () => {
  it('opens an image in the viewer, not in another app', () => {
    expect(openKindOf({name: 'IMG_1.png', mime: 'image/png', size: 4000})).toBe('image');
    expect(openKindOf({name: 'photo.JPG', mime: 'application/octet-stream', size: 4000})).toBe('image');
    expect(openKindOf({name: 'logo.svg', mime: 'image/svg+xml', size: 100})).toBe('external');
    expect(openKindOf({name: 'huge.png', mime: 'image/png', size: 40 * 1024 * 1024})).toBe('external');
  });
  it('recognises a path relative to the project, with a folder or a known file name', () => {
    for (const value of ['docs/plan.md', './out/report.pdf', 'src/App.tsx', 'Входящие/чат-1/фото.png', '../shared/a.txt', 'README.md', 'package.json'])
      expect(isRelativePath(value)).toBe(true);
    for (const value of ['/srv/app/a.md', 'https://example.com/a.html', 'example.com', 'v1.2', 'and/or', 'a b/c.md', 'e.g.', 'foo.bar'])
      expect(isRelativePath(value)).toBe(false);
  });
  it('does not turn code that merely ends in a known extension into a file chip', () => {
    for (const value of ['console.log', 'res.json', 'os.sh', 'foo.py', 'a.ts', 'process.env.md', 'example.com/index.html', 'wiki.org/page.html', 'github.com/u/r.git', 'cdn.example.io/app.js'])
      expect(isRelativePath(value)).toBe(false);
    for (const value of ['lib/res.json', './os.sh', 'src/a.ts', 'README.md', 'tsconfig.json'])
      expect(isRelativePath(value)).toBe(true);
  });
  it('finds relative paths in running text but leaves urls, absolute paths and prose alone', () => {
    const found = (text: string) => [...text.matchAll(RELATIVE_PATH)].map(match => match[0]);
    expect(found('Смотрите docs/plan.md и src/gora/chat.ts, а также (out/report.pdf).')).toEqual(['docs/plan.md', 'src/gora/chat.ts', 'out/report.pdf']);
    expect(found('Открой https://example.com/docs/a.html и /srv/files/x/b.md и км/ч.')).toEqual([]);
    expect(found('Лежит в Входящие/чат/фото.png.')).toEqual(['Входящие/чат/фото.png']);
    expect([...'/srv/x/y.md'.matchAll(SERVER_PATH)]).toHaveLength(1);
  });
  it('joins a relative path to the project folder and refuses to leave it', () => {
    expect(joinProjectPath('/srv/files/workspaces/app/', 'docs/plan.md')).toBe('/srv/files/workspaces/app/docs/plan.md');
    expect(joinProjectPath('/srv/p', './a/../b/c.txt')).toBe('/srv/p/b/c.txt');
    expect(joinProjectPath('/srv/p', '../other/x.md')).toBeNull();
  });
});
