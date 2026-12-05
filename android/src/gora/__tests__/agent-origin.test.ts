import {agentNoteOf, oneLine, SUMMARY_MAX} from '../agent-origin';

const user = (text: string, metadata?: {origin?: unknown}) => ({role: 'user', text, metadata});
const UPDATE = '[Task update] "Починить вход" (t1, codex/gpt-6[high]) is done.\nReport (done): Вход чинится, тесты зелёные.\nFiles changed: a.ts, b.ts';

describe('agentNoteOf: stored text', () => {
  it('a task update is a row: title, status, one-line report', () => {
    const note = agentNoteOf(user(UPDATE))!;
    expect(note).toMatchObject({from: 'Починить вход', status: 'done', summary: 'Вход чинится, тесты зелёные.', count: 1, source: 'text'});
    expect(note.body).toBe(UPDATE);
  });
  it('failed and needs-input / stalled map to the chips; the error line is the summary', () => {
    expect(agentNoteOf(user('[Task update] "A" (t, claude-code/opus) is failed.\nError: сборка упала'))).toMatchObject({status: 'failed', summary: 'сборка упала'});
    expect(agentNoteOf(user('[Task update] "A" (t, x/y) is needs input.'))).toMatchObject({status: 'needs_input', summary: 'Нужен ответ или внимание'});
    expect(agentNoteOf(user('[Task update] "A" (t, x/y) is stalled (no activity for 10 minutes).'))!.status).toBe('needs_input');
    expect(agentNoteOf(user('[Task update] "A" (t, x/y) is running.'))!.status).toBe('info');
  });
  it('merged updates are one row with the worst status', () => {
    const text = '[Task update] 3 task updates:\n\n"A" (a, x/y) is done.\nReport (done): ok\n\n"B" (b, x/y) is failed.\nError: no\n\n"C" (c, x/y) is done.';
    expect(agentNoteOf(user(text))).toMatchObject({from: null, status: 'failed', count: 3, summary: '3 задачи: 2 готово, 1 с ошибкой'});
  });
  it('correction, brief, wake-up, lead relay and Gora notes', () => {
    expect(agentNoteOf(user("[Correction from the project's main chat. Your previous turn was interrupted only to deliver this message — keep going:]\n\nСделай кнопку синей")))
      .toMatchObject({from: 'Главный чат', summary: 'Сделай кнопку синей'});
    expect(agentNoteOf(user('# Миграция\n\n## Objective\nПеренести таблицы\n\n## Delivery\nx'))).toMatchObject({from: 'Миграция', summary: 'Перенести таблицы'});
    expect(agentNoteOf(user('Запланированное задание «Отчёт»: собери метрики'))).toMatchObject({from: 'Отчёт', summary: 'собери метрики'});
    expect(agentNoteOf(user('Сообщение от лида Иван: проверь релиз'))!.source).toBe('text');
    expect(agentNoteOf(user('[Gora] Your previous reply was in the wrong language'))).toMatchObject({from: 'Gora'});
  });
  it('an owner message, even one that mentions a task, is not a note; an assistant answer never is', () => {
    expect(agentNoteOf(user('привет, как дела по [Task update]?'))).toBeNull();
    expect(agentNoteOf(user('# Заметки\n\nтекст'))).toBeNull();
    expect(agentNoteOf({role: 'assistant', text: '[Task update] "A" (t, x/y) is done.'})).toBeNull();
  });
  it('the summary is one line of at most SUMMARY_MAX, markdown stripped', () => {
    expect(oneLine('**жирный** [ссылка](http://x)\n\n`код`')).toBe('жирный ссылка код');
    expect(oneLine('я'.repeat(500)).length).toBe(SUMMARY_MAX);
  });
});

describe('agentNoteOf: the server marker', () => {
  it('the marker wins over the text and over a plain owner-looking text', () => {
    const note = agentNoteOf(user('Просто текст от агента', {origin: {kind: 'agent', from: 'Задача 7', status: 'needs_input'}}))!;
    expect(note).toMatchObject({from: 'Задача 7', status: 'needs_input', summary: 'Просто текст от агента', source: 'marker'});
  });
  it('a marker with a bad status falls back to the text, then to info; an assistant status line with a marker is a note', () => {
    expect(agentNoteOf(user(UPDATE, {origin: {kind: 'agent', status: 'weird'}}))).toMatchObject({status: 'done', from: 'Починить вход'});
    expect(agentNoteOf({role: 'assistant', text: 'task X finished', metadata: {origin: {kind: 'agent', status: 'done'}}})).toMatchObject({status: 'done', source: 'marker'});
  });
  it('an origin of another kind is ignored', () => {
    expect(agentNoteOf(user('привет', {origin: {kind: 'owner'}}))).toBeNull();
  });
});
