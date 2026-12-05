import type {LocalInstalling, LocalModelStatus, LocalModelView} from './contracts';
import {memoryText} from './settings/status';

/**
 * «Локальные модели»: the models the server runs itself (llama.cpp in the agents' Docker), read-only plus start and stop. Pure wording:
 * the state of a model, its progress, its size, the line of the page and of its row in Настройки. Installing, removing and settings stay on
 * the desktop (they need a big screen and a disk decision).
 */
export const LOCAL_TARGET = 'server' as const;
export const LOCAL_POLL_MS = 6000;
export const STATUS_TEXT: Record<LocalModelStatus, string> = {downloading: 'Скачивается', verifying: 'Проверяется', starting: 'Запускается', running: 'Работает', stopped: 'Остановлена', error: 'Ошибка'};
export const PHASE_TEXT: Record<string, string> = {downloading: 'Скачивание', verifying: 'Проверка контрольной суммы', 'pulling-image': 'Загрузка образа llama.cpp', starting: 'Запуск и загрузка в память', 'smoke-test': 'Проверка вызова инструментов'};
const STATES = new Set<string>(Object.keys(STATUS_TEXT));
export const isLocalList = (value: unknown): value is {models: LocalModelView[]} => !!value && typeof value === 'object' && Array.isArray((value as {models?: unknown}).models);
export const statusOf = (model: Pick<LocalModelView, 'status'>): LocalModelStatus => STATES.has(model.status) ? model.status : 'error';
/** A model on its way (download, check, start): shows progress, offers nothing. */
export const inProgress = (model: Pick<LocalModelView, 'status'>) => ['downloading', 'verifying', 'starting'].includes(statusOf(model));
export const canStart = (model: Pick<LocalModelView, 'status'>) => statusOf(model) === 'stopped';
export const canStop = (model: Pick<LocalModelView, 'status'>) => statusOf(model) === 'running';

export const percentOf = (done: number, total: number) => total > 0 ? Math.min(100, Math.max(0, Math.round(done / total * 100))) : 0;
export function etaText(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  return total >= 3600 ? `осталось ${Math.floor(total / 3600)} ч ${Math.floor(total % 3600 / 60)} мин` : total >= 60 ? `осталось ${Math.ceil(total / 60)} мин` : `осталось ${total} с`;
}
/** The progress of a model that is coming up: the model's own, or the one `localModels.installing` knows. */
export function progressOf(model: LocalModelView, installing?: LocalInstalling[] | null) {
  const progress = model.progress ?? installing?.find(item => item.id === model.id)?.progress ?? null;
  if (!progress) return null;
  return {percent: percentOf(progress.bytes, progress.total), phase: PHASE_TEXT[progress.phase] ?? 'Идёт установка', eta: etaText(progress.etaSec)};
}
/** «Работает · 18,6 ГБ», «Скачивается · 42% · осталось 12 мин», or why it failed (the server's reason is already in Russian). */
export function modelLine(model: LocalModelView, installing?: LocalInstalling[] | null): string {
  const state = statusOf(model), parts: string[] = [STATUS_TEXT[state]];
  if (inProgress(model)) {
    const progress = progressOf(model, installing);
    if (progress) parts.push(model.status === 'starting' || !progress.percent ? progress.phase : `${progress.percent}%`, progress.eta ?? '');
  } else if (state === 'error') parts.push(model.error?.trim() ?? '');
  else if (model.sizeBytes > 0) parts.push(memoryText(model.sizeBytes));
  if (state === 'running' && model.toolCalls === 'fails') parts.push('без вызова инструментов');
  return parts.filter(Boolean).join(' · ');
}
export const modelDetail = (model: LocalModelView) => [model.quant, model.contextSize ? `контекст ${model.contextSize >= 1024 ? `${Math.round(model.contextSize / 1024)} тыс.` : model.contextSize}` : ''].filter(Boolean).join(' · ');
/** The line of the row in «Модели и аккаунты». */
export function localSummary(models: LocalModelView[] | null | undefined): {text: string; tone: 'muted' | 'warning'} {
  if (!models) return {text: '…', tone: 'muted'};
  if (!models.length) return {text: 'Нет', tone: 'muted'};
  const running = models.filter(model => statusOf(model) === 'running').length, failed = models.filter(model => statusOf(model) === 'error').length;
  const text = running ? `${running} работает из ${models.length}` : `${models.length} ${models.length === 1 ? 'остановлена' : 'остановлено'}`;
  return {text: failed ? `${text} · ошибка у ${failed}` : text, tone: failed ? 'warning' : 'muted'};
}
export const resourcesLine = (resources: {ramTotalBytes: number; ramAvailableBytes: number; diskFreeBytes: number; modelsDiskBytes: number} | null | undefined) =>
  resources ? `Память: свободно ${memoryText(resources.ramAvailableBytes)} из ${memoryText(resources.ramTotalBytes)} · диск: свободно ${memoryText(resources.diskFreeBytes)}, моделями занято ${memoryText(resources.modelsDiskBytes)}` : null;
export const STOP_CONFIRM = (name: string) => ({title: `Остановить «${name}»?`, text: 'Агенты, которые сейчас работают на этой модели, прервутся.', confirm: 'Остановить'});
