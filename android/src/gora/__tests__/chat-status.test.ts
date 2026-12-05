import {endedNote, explainFailure, failureHeadline, hasRunErrorTail, isPermissionHint, sendFailureReason, splitRunError, waitHint} from '../chat-status';

// The real texts QA saw in the chat (2026-11-18, emu-1 / emu-2).
const QA_TEXT = 'Модель не ответила за 2 минуты. Движок: LFM2.5 8B Hermes (QA local) · Qwen Code. Последняя строка лога агента: npm error A complete log of this run can be found in: 2026-11-18T07_46_19_954Z-debug-0.log';
const QA_ENGINE_ID = 'Не удалось запустить агента. Движок: openai:9bfe63a2-4b14-4a55-9ae5-4b8e99b5abac.';

describe('run error text', () => {
  it('keeps the readable head and moves the npm log tail and the engine line behind «Подробнее»', () => {
    const split = splitRunError(QA_TEXT);
    expect(split.text).toBe('Модель не ответила за 2 минуты.');
    expect(split.details).toContain('npm error A complete log');
    expect(split.details).toContain('Движок: LFM2.5 8B Hermes');
    expect(split.text).not.toMatch(/npm|debug-0\.log|Движок/u);
  });
  it('never leaves a raw engine id (openai:<uuid>) in the readable part', () => {
    const split = splitRunError(QA_ENGINE_ID);
    expect(split.text).toBe('Не удалось запустить агента.');
    expect(split.details).toMatch(/openai:9bfe63a2/u);
    expect(hasRunErrorTail(QA_ENGINE_ID)).toBe(true);
  });
  it('leaves an ordinary answer alone', () => {
    expect(hasRunErrorTail('Готово: файл прочитан, ошибок нет.')).toBe(false);
    expect(splitRunError('Готово.').details).toBeNull();
    expect(hasRunErrorTail('Движок отвечает быстро, вот пример.')).toBe(false);
  });
  it('headline: the readable Russian head when there is one, else the explained reason, details kept', () => {
    expect(failureHeadline(QA_TEXT).headline).toBe('Модель не ответила за 2 минуты.');
    const bare = failureHeadline('npm error A complete log of this run can be found in: x-debug-0.log');
    expect(bare.headline).toBe('Ответ не получен.');
    expect(bare.details).toContain('npm error');
  });
});

describe('failure reasons', () => {
  it('explains typed and untyped engine errors in words, with «Сменить модель» where the engine is the cause', () => {
    for (const input of ['ENGINE_UNAVAILABLE', 'Claude Code is unavailable. Connect this provider in Settings -> Providers.']) {
      expect(explainFailure(input)).toMatchObject({kind: 'engine', canChangeModel: true});
    }
    expect(explainFailure("You've hit your weekly limit · resets Nov 10, 5pm (UTC)")?.kind).toBe('limit');
    expect(explainFailure('LIMIT')?.kind).toBe('limit');
    expect(explainFailure('HTTP_500')?.kind).toBe('server');
    expect(explainFailure('Superseded by a newer message')).toMatchObject({kind: 'superseded', canChangeModel: false});
  });
  it('does not call every error with the word «limit» a model limit', () => {
    for (const input of ['maximum context length limit exceeded for this file', 'File size limit is 10 MB', 'The request timeout setting is invalid', 'upstream said HTTP_503 once']) {
      expect(explainFailure(input)).toBeNull();
    }
    expect(explainFailure('RATE_LIMIT')?.kind).toBe('limit');
    expect(explainFailure('429 Too Many Requests')?.kind).toBe('limit');
    expect(explainFailure('TIMEOUT')?.kind).toBe('timeout');
    expect(explainFailure('Модель не ответила за 60 с')?.kind).toBe('timeout');
  });
  it('knows nothing about an unknown code: no invented cause', () => {
    expect(explainFailure('SOMETHING_NEW')).toBeNull();
    expect(explainFailure('')).toBeNull();
    expect(explainFailure(null)).toBeNull();
  });
  it('sendToTask: ENGINE_UNAVAILABLE and a bare HTTP_500 are the engine\'s, a validation error is not', () => {
    expect(sendFailureReason('HTTP_500')).toMatch(/^Сообщение не отправлено\./u);
    expect(sendFailureReason('ENGINE_UNAVAILABLE', 'provider not configured')).toMatch(/недоступна/u);
    expect(sendFailureReason('LIMIT')).toMatch(/лимит/u);
    expect(sendFailureReason('BAD_REQUEST')).toBeNull();
  });
});

describe('what a finished-without-answer run says', () => {
  it('a stop pressed here is a quiet «Ответ остановлен.»', () => {
    expect(endedNote('cancelled', null, true)).toMatchObject({reason: 'Ответ остановлен.', retry: false, quiet: true});
  });
  it('a stop that was not ours says so (another device or a newer message), with «Повторить»', () => {
    const note = endedNote('cancelled', null, false, null)!;
    expect(note.reason).toMatch(/другого устройства/u);
    expect(note.retry).toBe(true);
  });
  it('a cancel with an engine problem shows the problem, not «Ответ остановлен.» (HTTP_500 from sendToTask)', () => {
    const note = endedNote('cancelled', 'ENGINE_UNAVAILABLE', false)!;
    expect(note.reason).toMatch(/недоступна/u);
    expect(note.failure?.canChangeModel).toBe(true);
  });
  it('failed: a reason from the last answer text, else a neutral line; always «Повторить»', () => {
    expect(endedNote('failed', null, false, "You've hit your weekly limit")?.failure?.kind).toBe('limit');
    expect(endedNote('failed', null, false, null)).toMatchObject({reason: 'Ответ не получен. Повторите попытку.', retry: true});
    expect(endedNote('interrupted', null, false)?.retry).toBe(true);
    expect(endedNote('completed', null, false)).toBeNull();
    expect(endedNote('ready', null, false)).toBeNull();
  });
});

describe('first token wait', () => {
  it('stays quiet while the answer streams or the wait is short', () => {
    expect(waitHint(5, false)).toBeNull();
    expect(waitHint(29, false)).toBeNull();
    expect(waitHint(120, true)).toBeNull();
  });
  it('after 30 s reassures, after 90 s offers to stop or change the model', () => {
    expect(waitHint(30, false)).toMatch(/ещё думает/u);
    expect(waitHint(95, false)).toMatch(/остановите/u);
  });
});

describe('permission toasts', () => {
  it('offers the Android settings for a denied camera or microphone', () => {
    expect(isPermissionHint('Нет доступа к камере — разрешите его Gora в настройках Android.')).toBe(true);
    expect(isPermissionHint('Разрешите микрофон, чтобы говорить с Gora.')).toBe(true);
    expect(isPermissionHint('Файлы ещё загружаются.')).toBe(false);
  });
});
