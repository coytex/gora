import {agentNoteOf} from '../agent-origin';
import {isEngineAnswer, isServiceJobNote, readServiceJobNote} from '../service-jobs';

const job = (status: string, extra: Record<string, unknown> = {}, title = 'Сгруппировать структуру') => ({
  role: 'assistant', text: `[Gora] Background job: ${title} (finished)`,
  metadata: {gora: 'service-job', origin: {kind: 'agent', from: 'Gora', status: 'info'}, serviceJob: {runId: 'r1', kind: 'structure.groups', title, status, ...extra}},
});

describe('service-job note', () => {
  it('is recognised by metadata.gora and read with its fields', () => {
    expect(isServiceJobNote(job('done'))).toBe(true);
    expect(isServiceJobNote({role: 'assistant', text: 'привет', metadata: {gora: 'other'}})).toBe(false);
    expect(readServiceJobNote(job('failed', {reason: 'упал'}).metadata)).toEqual({runId: 'r1', kind: 'structure.groups', title: 'Сгруппировать структуру', status: 'failed', reason: 'упал'});
    expect(readServiceJobNote({gora: 'service-job', serviceJob: {runId: 'r', kind: 'k', title: 't', status: 'weird'}})).toBeNull();
    expect(readServiceJobNote({gora: 'service-job'})).toBeNull();
  });
  it('is not an engine answer (last answer, retry and copy skip it)', () => {
    expect(isEngineAnswer(job('done'))).toBe(false);
    expect(isEngineAnswer({role: 'assistant', text: 'ответ'})).toBe(true);
    expect(isEngineAnswer({role: 'user', text: 'вопрос'})).toBe(false);
  });
  it.each([
    ['running', 'работает', 'Работает', 'info'],
    ['done', 'готово', 'Готово', 'done'],
    ['failed', 'ошибка', 'Ошибка', 'failed'],
    ['stopped', 'остановлена', 'Остановлена', 'info'],
  ])('%s becomes a Russian line with a chip', (status, word, chip, kind) => {
    const note = agentNoteOf(job(status) as never)!;
    expect(note.from).toBe('Фоновая задача');
    expect(note.summary).toBe(`Сгруппировать структуру — ${word}`);
    expect(note.chip).toBe(chip);
    expect(note.status).toBe(kind);
    expect(note.job?.runId).toBe('r1');
    expect(`${note.from}${note.summary}${note.body}`).not.toMatch(/Background job|\[Gora\]/);
  });
  it('keeps the helper summary and the reason for the expanded row', () => {
    const note = agentNoteOf(job('failed', {reason: 'не хватило места', summary: 'Успел разобрать 2 группы'}) as never)!;
    expect(note.body).toBe('Успел разобрать 2 группы\n\nПричина: не хватило места');
  });
  it('a note whose job this phone cannot read is still a quiet row, never an English answer', () => {
    const note = agentNoteOf({role: 'assistant', text: '[Gora] Background job: x (finished)', metadata: {gora: 'service-job'}})!;
    expect(note.summary).toBe('Служебная заметка');
    expect(note.body).toBe('');
  });
  it('an ordinary answer and a task update keep their old behaviour', () => {
    expect(agentNoteOf({role: 'assistant', text: 'Готово, вот ответ'})).toBeNull();
    expect(agentNoteOf({role: 'user', text: '[Task update] "Вход" (t1, codex/x) is done.\nReport: ок'})?.status).toBe('done');
    expect(agentNoteOf({role: 'assistant', text: 'сообщение', metadata: {origin: {kind: 'agent', from: 'lead', status: 'done'}}})?.from).toBe('Лид');
  });
});
