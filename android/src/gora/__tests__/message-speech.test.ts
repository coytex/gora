const listeners: Array<(event: {state: string; utteranceId: string}) => void> = [];
const mockSpeak = jest.fn(async () => {}), mockStop = jest.fn(async () => {});
jest.mock('../voice', () => ({tts: {available: () => true, speak: (...args: unknown[]) => mockSpeak(...(args as [])), stop: () => mockStop(), onEvent: (listener: (event: {state: string; utteranceId: string}) => void) => {listeners.push(listener); return () => {};}}}));
import {messageSpeech, speechText} from '../message-speech';

beforeEach(() => {messageSpeech.reset(); listeners.length = 0; mockSpeak.mockClear(); mockStop.mockClear();});
describe('«Озвучить» (A18): one message read aloud, the mini-player says when to stop', () => {
  it('reads the words, not the Markdown, the code or the links', () => {
    expect(speechText('**Готово.** Смотри [отчёт](https://x.y/z).\n\n```ts\nconst a = 1\n```\n\n- первое\n- второе')).toBe('Готово. Смотри отчёт. первое. второе');
  });
  it('speaks, shows «starting» then «speaking», and goes away when the speech ends', () => {
    expect(messageSpeech.speak('m1', 'Привет')).toBe(true);
    const first = messageSpeech.get()!;
    expect(first).toMatchObject({messageId: 'm1', state: 'starting'});
    expect(mockSpeak).toHaveBeenCalledWith('Привет', first.utteranceId, true);
    listeners.forEach(listener => listener({state: 'speaking', utteranceId: first.utteranceId}));
    expect(messageSpeech.get()?.state).toBe('speaking');
    listeners.forEach(listener => listener({state: 'done', utteranceId: first.utteranceId}));
    expect(messageSpeech.get()).toBeNull();
  });
  it('an event of another utterance changes nothing; «Остановить» stops at once', () => {
    messageSpeech.speak('m1', 'Привет');
    listeners.forEach(listener => listener({state: 'done', utteranceId: 'someone-else'}));
    expect(messageSpeech.get()).not.toBeNull();
    messageSpeech.stop();
    expect(messageSpeech.get()).toBeNull(); expect(mockStop).toHaveBeenCalled();
  });
  it('has nothing to read for a message of only code', () => {
    expect(messageSpeech.speak('m2', '```\nx\n```')).toBe(false);
    expect(messageSpeech.get()).toBeNull();
  });
});
