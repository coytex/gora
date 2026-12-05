import {HANDOFF_TTL_MS, openHandoff, openRequestFor, peekHandoff, projectOfRequest, setHandoff, setHandoffOpener, takeHandoff, clearHandoff} from '../handoff';

const gora = {kind: 'gora' as const, chatId: 'hub-1'};
const project = {kind: 'project' as const, projectId: 'p1', chatId: 'pc-1', name: 'Сайт студии'};

describe('hand-off to a composer (D46, D24)', () => {
  afterEach(() => {clearHandoff(); jest.useRealTimers();});
  it('is taken once, only by the conversation it names', () => {
    setHandoff({target: gora, text: 'Купить хлеб'});
    expect(takeHandoff('other')).toBeNull();
    expect(takeHandoff(null)).toBeNull();
    expect(takeHandoff('hub-1')?.text).toBe('Купить хлеб');
    expect(takeHandoff('hub-1')).toBeNull();
  });
  it('keeps files that are already uploading and server paths next to the text', () => {
    setHandoff({target: project, uploading: [{id: 'sh1', name: 'Скриншот.png', size: 1, mime: 'image/png'}], server: [{path: 'library/Отчёт.pdf', name: 'Отчёт.pdf', size: 2}]});
    const value = takeHandoff('pc-1')!;
    expect(value.uploading?.map(item => item.name)).toEqual(['Скриншот.png']);
    expect(value.server?.[0].path).toBe('library/Отчёт.pdf');
  });
  it('goes stale after two minutes: nothing is ever sent or attached later by surprise', () => {
    jest.useFakeTimers({now: 1_000_000});
    setHandoff({target: gora, text: 'старое'});
    jest.setSystemTime(1_000_000 + HANDOFF_TTL_MS + 1);
    expect(peekHandoff()).toBeNull();
    expect(takeHandoff('hub-1')).toBeNull();
  });
  it('tells the app where to open: the Gora chat, or the project chat', () => {
    expect(openRequestFor(gora)).toBe('hub');
    expect(openRequestFor(project)).toBe('project/p1');
    expect(projectOfRequest('project/p1')).toBe('p1');
    expect(projectOfRequest('hub')).toBeNull();
    expect(projectOfRequest(null)).toBeNull();
  });
  it('inside the app the registered opener shows the conversation', () => {
    const open = jest.fn();
    const off = setHandoffOpener(open);
    openHandoff(project);
    expect(open).toHaveBeenCalledWith(project);
    off(); openHandoff(gora);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
