import {splitMentions} from '../mentions';
import {errorText} from '../../native';

describe('wave 2 merge: one splitMentions for the stream-chat and attachments changes', () => {
  it('hides the engine wrapper and still reports the attached file path', () => {
    const raw = "[Your previous turn was interrupted only to deliver this message, applying this:] Посмотри @[file:1:a.txt|/work/a.txt]";
    const result = splitMentions(raw);
    expect(result.text).not.toMatch(/interrupted/u);
    expect(result.mentions).toEqual(['a.txt']);
    expect(result.paths).toEqual(['/work/a.txt']);
  });
  it('typed engine errors from every branch have a Russian text', () => {
    for (const code of ['ENGINE_UNAVAILABLE', 'ENGINE_NOT_CONFIGURED', 'LIMIT', 'LIMIT_REACHED', 'HTTP_500']) expect(errorText(code)).toMatch(/[а-я]/u);
  });
});
