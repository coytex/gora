import {splitMentions} from '../mentions';

describe('mention tokens of a sent message', () => {
  it('turns attached files into chips with their server path', () => {
    const result = splitMentions('смотри\n\n@[file:1|/srv/files/workspaces/app/Входящие/c1/shot.png]\n@[file:2|/srv/files/workspaces/app/Входящие/c1/note.txt]');
    expect(result.text).toBe('смотри\n\n\n');
    expect(result.mentions).toEqual(['shot.png', 'note.txt']);
    expect(result.paths).toEqual(['/srv/files/workspaces/app/Входящие/c1/shot.png', '/srv/files/workspaces/app/Входящие/c1/note.txt']);
  });
  it('keeps chat-history and screen chips not openable and aligned with the paths', () => {
    const result = splitMentions('Что сейчас на экране телефона (текст экрана):\nabc\n\nВопрос: что это? @[chatHistory:1:Старый чат|/tmp/x.txt]');
    expect(result.mentions).toEqual(['Экран телефона', 'История беседы «Старый чат»']);
    expect(result.paths).toEqual([null, null]);
  });
  it('does not make a file chip openable when the token carries a relative path', () => {
    expect(splitMentions('@[file:1|rel/a.md] текст').paths).toEqual([null]);
  });
});
