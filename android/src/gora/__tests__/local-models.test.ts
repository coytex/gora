import {canStart, canStop, etaText, inProgress, isLocalList, localSummary, modelLine, percentOf, progressOf, resourcesLine, statusOf, STOP_CONFIRM} from '../local-models';
import type {LocalModelView} from '../contracts';

const GB = 1024 ** 3;
const model = (extra: Partial<LocalModelView> = {}): LocalModelView => ({id: 'm', name: 'Qwen', repo: 'a/b', quant: 'Q4_K_M', sizeBytes: 18.6 * GB, contextSize: 32768, status: 'running', error: null, toolCalls: 'works', progress: null, ...extra});

describe('«Локальные модели»', () => {
  it('start only a stopped model, stop only a running one, nothing while it comes up', () => {
    expect([canStart(model({status: 'stopped'})), canStart(model()), canStop(model()), canStop(model({status: 'stopped'}))]).toEqual([true, false, true, false]);
    for (const status of ['downloading', 'verifying', 'starting'] as const) {expect(inProgress(model({status}))).toBe(true); expect(canStart(model({status}))).toBe(false); expect(canStop(model({status}))).toBe(false);}
    expect(statusOf({status: 'weird' as never})).toBe('error');
  });
  it('writes a row: state and size, progress with the time left, the reason of an error, and a model that cannot call tools', () => {
    expect(modelLine(model())).toBe('Работает · 18,6 ГБ'); expect(modelLine(model({status: 'stopped', sizeBytes: 850 * 1024 ** 2}))).toBe('Остановлена · 850 МБ');
    expect(modelLine(model({status: 'downloading', progress: {phase: 'downloading', bytes: 40, total: 100, bytesPerSec: 1, etaSec: 720}}))).toBe('Скачивается · 40% · осталось 12 мин');
    expect(modelLine(model({status: 'starting', progress: {phase: 'starting', bytes: 1, total: 1, bytesPerSec: 0, etaSec: null}}))).toBe('Запускается · Запуск и загрузка в память');
    expect(modelLine(model({status: 'error', error: 'Не хватает памяти: нужно около 22 ГБ, доступно 14 ГБ.'}))).toBe('Ошибка · Не хватает памяти: нужно около 22 ГБ, доступно 14 ГБ.');
    expect(modelLine(model({toolCalls: 'fails'}))).toBe('Работает · 18,6 ГБ · без вызова инструментов');
  });
  it('takes the progress from localModels.installing when the model has none of its own', () => {
    const waiting = model({status: 'downloading'});
    expect(progressOf(waiting, [{id: 'm', name: 'Qwen', progress: {phase: 'verifying', bytes: 1, total: 4, bytesPerSec: 0, etaSec: null}}])).toMatchObject({percent: 25, phase: 'Проверка контрольной суммы'}); expect(progressOf(waiting, [])).toBeNull();
    expect(percentOf(1, 0)).toBe(0); expect(percentOf(300, 100)).toBe(100); expect(etaText(40)).toBe('осталось 40 с'); expect(etaText(3700)).toBe('осталось 1 ч 1 мин'); expect(etaText(null)).toBeNull();
  });
  it('the line of the row in «Модели и аккаунты»', () => {
    expect(localSummary(null)).toEqual({text: '…', tone: 'muted'}); expect(localSummary([])).toEqual({text: 'Нет', tone: 'muted'});
    expect(localSummary([model(), model({status: 'stopped'})])).toEqual({text: '1 работает из 2', tone: 'muted'}); expect(localSummary([model({status: 'stopped'})]).text).toBe('1 остановлена');
    expect(localSummary([model(), model({status: 'error'})])).toEqual({text: '1 работает из 2 · ошибка у 1', tone: 'warning'});
  });
  it('recognises the answer, words the resources and the stop question', () => {
    expect(isLocalList({models: []})).toBe(true); expect(isLocalList({})).toBe(false); expect(isLocalList(null)).toBe(false);
    expect(resourcesLine({ramTotalBytes: 64 * GB, ramAvailableBytes: 31.4 * GB, diskFreeBytes: 412 * GB, modelsDiskBytes: 52.6 * GB})).toBe('Память: свободно 31,4 ГБ из 64,0 ГБ · диск: свободно 412,0 ГБ, моделями занято 52,6 ГБ'); expect(resourcesLine(null)).toBeNull();
    expect(STOP_CONFIRM('Qwen')).toMatchObject({title: 'Остановить «Qwen»?', confirm: 'Остановить'});
  });
});
