import {applyUploadRow, attachmentsReady, inboxDrivePath, mentionToken, percent, withAttachments, type Attachment} from '../attachments';

const att = (over: Partial<Attachment>): Attachment => ({id: 'a', name: 'a.png', size: 1000, mime: 'image/png', state: 'done', sent: 1000, path: '/srv/x/a.png', error: null, ...over});

describe('inbox folder', () => {
  it('lives inside the project when it is in the shared workspaces tree', () => {
    expect(inboxDrivePath('chat1', '/srv/files/workspaces/app/', '/srv/files/workspaces')).toBe('workspaces/app/Входящие/chat1');
  });
  it('falls back to the library for a project outside the tree, a hub chat and an unknown root', () => {
    expect(inboxDrivePath('c', '/srv/projects/x', '/srv/files/workspaces')).toBe('library/Входящие/c');
    expect(inboxDrivePath('c', null, null)).toBe('library/Входящие/c');
    expect(inboxDrivePath('c', '/srv/files/workspaces-old/x', '/srv/files/workspaces')).toBe('library/Входящие/c');
  });
});

describe('mention tokens', () => {
  it('uses the desktop token and keeps a path with spaces and Cyrillic', () => {
    expect(mentionToken(1, '/srv/files/Входящие/c/Скриншот ошибки.png')).toBe('@[file:1|/srv/files/Входящие/c/Скриншот ошибки.png]');
  });
  it('cannot be broken out of by a bracket or a line break in the name', () => {
    expect(mentionToken(2, '/srv/a]b\nc.txt')).toBe('@[file:2|/srv/a_b_c.txt]');
  });
  it('appends one numbered token per ready attachment after the text', () => {
    const text = withAttachments('  посмотри  ', [att({path: '/srv/1.png'}), att({id: 'b', state: 'uploading', path: null}), att({id: 'c', path: '/srv/2.pdf'})]);
    expect(text).toBe('посмотри\n\n@[file:1|/srv/1.png]\n@[file:2|/srv/2.pdf]');
    expect(withAttachments('', [att({})])).toBe('@[file:1|/srv/x/a.png]');
    expect(withAttachments('просто текст', [])).toBe('просто текст');
  });
});

describe('send gating and upload rows', () => {
  it('waits for uploads and refuses failed files', () => {
    expect(attachmentsReady([att({})])).toBe(true);
    expect(attachmentsReady([att({}), att({id: 'b', state: 'uploading'})])).toBe(false);
    expect(attachmentsReady([att({}), att({id: 'b', state: 'failed'})])).toBe(false);
  });
  it('maps native upload rows to chip state', () => {
    const start = [att({id: 'u', state: 'uploading', sent: 0, path: null})];
    const half = applyUploadRow(start, {id: 'u', state: 'uploading', sent: 500, size: 1000, error: null});
    expect(half[0]).toMatchObject({state: 'uploading', sent: 500});
    expect(percent(half[0])).toBe(50);
    expect(applyUploadRow(half, {id: 'u', state: 'failed', sent: 500, size: 1000, error: 'Связь прервалась'})[0]).toMatchObject({state: 'failed', error: 'Связь прервалась'});
    expect(applyUploadRow(half, {id: 'u', state: 'done', sent: 1000, size: 1000, error: null}, '/srv/x/u.png')[0]).toMatchObject({state: 'done', path: '/srv/x/u.png', sent: 1000});
    expect(applyUploadRow(half, {id: 'other', state: 'done', sent: 1, size: 1, error: null})).toEqual(half);
  });
});
