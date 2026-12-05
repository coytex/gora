import {GROUP_ORDER, absoluteOf, displayOf, expandMentions, groupMentions, insertMention, loadChats, mentionQuery, searchFiles, type MentionItem} from '../mentions';
import {isTooLarge, tooLargeText, uploadErrorText, isUnrecoverable} from '../attachments';
import {attachRows} from '../../components/AttachSheet';

jest.mock('../../native', () => ({call: jest.fn(), errorCode: (e: unknown) => { const m = (e as {message?: unknown})?.message; return typeof m === 'string' && /^[A-Z_]{2,80}$/.test(m) ? m : 'RPC_ERROR'; }, errorText: (e: unknown) => String(e), failureText: (e: unknown) => String(e), bridge: {}}));

const item = (group: MentionItem['group'], title: string, line?: string): MentionItem => ({group, id: `${group}:${title}`, title, line});
describe('A22 mentions: four groups', () => {
  it('opens on «@» first or after a space, with the word after it', () => {
    expect(mentionQuery('@ma')).toEqual({query: 'ma', start: 0});
    expect(mentionQuery('глянь @ре')).toEqual({query: 'ре', start: 6});
    expect(mentionQuery('mail@x')).toBeNull();
    expect(mentionQuery('@a b')).toBeNull();
  });
  it('groups are Файлы · Навыки · Агенты · Чаты in that order, empty ones are left out', () => {
    expect(GROUP_ORDER).toEqual(['files', 'skills', 'agents', 'chats']);
    const groups = groupMentions({files: [item('files', 'readme.md')], skills: [item('skills', 'reviewer')], agents: [], chats: [item('chats', 'Релиз')]}, '', {filesAllowed: true});
    expect(groups.map(g => g.group)).toEqual(['files', 'skills', 'chats']);
  });
  it('a role without files read has no «Файлы» but keeps the rest', () => {
    const groups = groupMentions({files: [item('files', 'a.ts')], skills: [item('skills', 'a-skill')], agents: [item('agents', 'a-agent')], chats: []}, 'a', {filesAllowed: false});
    expect(groups.map(g => g.group)).toEqual(['skills', 'agents']);
  });
  it('searches by name first, then by description, and shows at most 5 per group', () => {
    const many = Array.from({length: 9}, (_, i) => item('skills', `skill-${i}`));
    expect(groupMentions({files: [], skills: many, agents: [], chats: []}, '', {filesAllowed: true})[0].items).toHaveLength(5);
    const found = groupMentions({files: [], skills: [item('skills', 'ревью', 'проверяет код'), item('skills', 'код-стайл')], agents: [], chats: []}, 'код', {filesAllowed: true})[0].items;
    expect(found.map(i => i.title)).toEqual(['код-стайл', 'ревью']);
    expect(groupMentions({files: [], skills: many, agents: [], chats: []}, 'нет-такого', {filesAllowed: true})).toEqual([]);
  });
  it('a pick leaves @word in the field and tokens at send time; a deleted word is not sent', () => {
    expect(insertMention('глянь @ре', 'readme.md')).toBe('глянь @readme.md ');
    expect(displayOf(item('chats', 'Мой  чат'))).toBe('Мой_чат');
    const text = expandMentions('глянь @readme.md и @reviewer, ок @gone', [
      {display: 'readme.md', kind: 'file', value: '/srv/p/readme.md'}, {display: 'reviewer', kind: 'skill', value: 'reviewer'}, {display: 'planner', kind: 'agent', value: 'planner'}]);
    expect(text).toContain('@[file:1|/srv/p/readme.md]');
    expect(text).toContain('@[skill:reviewer],');
    expect(text).not.toContain('@[agent:planner]');
    expect(text).toContain('@gone');
  });
  it('a file number follows the message attachments', () => {
    expect(expandMentions('@a.txt', [{display: 'a.txt', kind: 'file', value: '/a.txt'}], 3)).toBe('@[file:3|/a.txt]');
  });
  it('lists: chats without the current one, tasks and the hub; an old server gives no skills; a failing file search gives none', async () => {
    const rpc = jest.fn(async () => [{id: 'c1', name: 'Релиз'}, {id: 'c2', name: 'Эта'}, {id: 'c3', name: 'Задача', kind: 'task'}, {id: 'c4', name: '  '}]);
    expect((await loadChats(rpc, 'c2')).map(c => c.id)).toEqual(['c1']);
    expect(await searchFiles('  ', jest.fn())).toEqual([]);
    expect(await searchFiles('x', async () => {throw new Error('NO_LINK');})).toEqual([]);
    const found = await searchFiles('read', async () => [{name: 'readme.md', path: 'workspaces/p/readme.md', kind: 'file'}, {name: 'x', path: 'y', kind: 'link'}]);
    expect(found).toEqual([expect.objectContaining({group: 'files', title: 'readme.md', line: 'workspaces/p'})]);
    expect(await absoluteOf(found[0], async () => ({path: '/srv/p/readme.md'}))).toBe('/srv/p/readme.md');
    expect(await absoluteOf(found[0], async () => {throw new Error('x');})).toBeNull();
  });
});

describe('A19 attachments', () => {
  it('«Слишком большой файл (предел 2 ГиБ)» with the server’s number; no number, no guess', () => {
    expect(isTooLarge('HTTP_413:2147483648')).toBe(true);
    expect(tooLargeText('HTTP_413:2147483648')).toBe('Слишком большой файл (предел 2 ГиБ)');
    expect(tooLargeText('HTTP_413:5242880')).toBe('Слишком большой файл (предел 5 МиБ)');
    expect(tooLargeText('HTTP_413')).toBe('Слишком большой файл');
    expect(uploadErrorText('HTTP_413:2147483648')).toBe('Слишком большой файл (предел 2 ГиБ)');
    expect(isUnrecoverable('HTTP_413')).toBe(true);
  });
  it('the sheet «Добавить» has only attachments; the server file greys offline; a viewer has no upload rows', () => {
    expect(attachRows().map(r => r.label)).toEqual(['Фото или скриншот', 'Камера', 'Файл с телефона', 'Приложить файл с сервера']);
    const offline = attachRows({offline: true});
    expect(offline.find(r => r.source === 'server')).toMatchObject({disabled: true, detail: 'Нет связи'});
    expect(offline.find(r => r.source === 'files')).toMatchObject({detail: 'Загрузится, когда появится связь'});
    expect(attachRows({canUpload: false}).map(r => r.source)).toEqual(['server']);
    expect(attachRows({canUpload: false, canServer: false})).toEqual([]);
  });
});
