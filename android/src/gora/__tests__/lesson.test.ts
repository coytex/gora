jest.mock('../../native', () => ({call: jest.fn(), rpcPath: (procedure: string, input?: unknown) => `${procedure}?${JSON.stringify(input)}`}));
jest.mock('../speech', () => ({splitVoiceReply: (text: string) => {const at = text.indexOf('<display>'); return at < 0 ? {speak: text, display: null} : {speak: text.slice(0, at), display: text.slice(at + 9).replace('</display>', '')};}}));
import {lateResult, lessonOpenIn, lessonSummary, messageTextOf, parseAttempt, planProgress, stripLessonTags, voiceBubbleText} from '../lesson';

describe('english lesson helpers', () => {
  it('reads the attempt and messageText of a transcribe answer', () => {
    expect(parseAttempt({attempt: {kind: 'attempt', against: 'previous', target: 'I think so', previous: 'Thank you'}})).toEqual({kind: 'attempt', reason: undefined, against: 'previous', target: 'I think so', previous: 'Thank you'});
    expect(parseAttempt({attempt: {kind: 'conversation', reason: 'russian', against: null}})?.kind).toBe('conversation');
    expect(parseAttempt({text: 'hi'})).toBeNull();
    expect(messageTextOf({messageText: '  I think so ', text: '10s is 10 dead'})).toBe('I think so');
    expect(messageTextOf({text: 'hi'})).toBeNull();
  });
  it('finds the active plan item', () => {
    const plan = [{sound: 'θ', words: ['think'], phrase: 'I think so', status: 'done' as const}, {sound: 'w', words: ['very'], phrase: 'very well', status: 'active' as const}, {sound: 'æ', words: ['cat'], phrase: 'a black cat', status: 'todo' as const}];
    expect(planProgress(plan)).toMatchObject({index: 1, total: 3, done: 1, current: {sound: 'w'}});
    expect(planProgress(plan.map(item => ({...item, status: 'done' as const})))).toMatchObject({index: 2, current: null, done: 3});
    expect(planProgress(null)).toMatchObject({total: 0, current: null});
  });
  it('opens the lesson from the english_lesson tool output', () => {
    const text = 'Вход: {"action":"open"}\nРезультат: {"content":[{"type":"text","text":{"open":{"chatId":"hub1","subChatId":"sub9","name":"English"}}}]}';
    expect(lessonOpenIn([{kind: 'tool', label: 'mcp__gora-life__english_lesson', text}])).toEqual({chatId: 'hub1', subChatId: 'sub9'});
    expect(lessonOpenIn([{kind: 'tool', label: 'mcp__gora-life__habits', text}])).toBeNull();
    expect(lessonOpenIn([{kind: 'tool', label: 'english_lesson', text: 'Результат: {"state":{}}'}])).toBeNull();
  });
  it('removes lesson tags and folds a repeated display', () => {
    expect(stripLessonTags('Скажите <en slow>think</en>: <repeat>I think so</repeat>')).toBe('Скажите think: I think so');
    expect(voiceBubbleText('Хорошо.<display>Хорошо. И ещё деталь.</display>')).toBe('Хорошо. И ещё деталь.');
  });
  it('summarises a lesson visit', () => {
    expect(lessonSummary([60, 80, 91], [{sound: 'θ', words: [], phrase: '', status: 'done'}, {sound: 'w', words: [], phrase: '', status: 'todo'}])).toEqual({attempts: 3, average: 77, best: 91, done: 1, total: 2});
    expect(lessonSummary([], null)).toEqual({attempts: 0, average: null, best: null, done: 0, total: 0});
  });
});

describe('language lessons v3 (2.0.0-beta.30)', () => {
  const {voiceSegments} = jest.requireActual('../pronunciation');
  it('splits <lang xx> and <repeat> with their language', () => {
    expect(voiceSegments('Скажите <lang de slow>Guten Tag</lang>: <repeat>Guten Tag</repeat>')).toEqual([
      {text: 'Скажите', lang: 'default'}, {text: 'Guten Tag', lang: 'de', slow: true}, {text: ':', lang: 'default'}, {text: 'Guten Tag', lang: 'en', repeat: true},
    ]);
  });
  it('strips every lesson tag from the bubble', () => {
    expect(stripLessonTags('Это <lang fr>bonjour</lang> и <en>hello</en>')).toBe('Это bonjour и hello');
  });
  it('reads the language of a language_lesson tool result', () => {
    const text = 'Результат: {"open":{"chatId":"hub1","subChatId":"sub7","name":"Deutsch","language":"de"}}';
    expect(lessonOpenIn([{kind: 'tool', label: 'mcp__gora-life__language_lesson', text}])).toEqual({chatId: 'hub1', subChatId: 'sub7', language: 'de'});
  });
});

describe('async lesson score (2.0.0-beta.34)', () => {
  it('reads the nested score of voice.pronunciationResult like a flat transcribe answer', () => {
    const late = {pending: false, heardText: 'Guten Morgen', attempt: {kind: 'attempt'}, pronunciation: {overall: {score: 81}, alignment: [{word: 'Guten', score: 90}]}};
    expect(lateResult(late)).toMatchObject({heardText: 'Guten Morgen', overall: {score: 81}, alignment: [{word: 'Guten', score: 90}]});
    expect(lateResult({overall: {score: 70}})).toEqual({overall: {score: 70}});
    expect(lateResult(null)).toBeNull();
  });
});
