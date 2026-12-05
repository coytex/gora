import type {AsrEngineId, TtsEngineId, VoiceCloneInfo, VoiceKeyProvider, VoiceServerView} from '../contracts';
import type {TtsSettings, TtsVoice, VoiceInputSettings, WakeStatus} from '../voice';
import {plural} from './mcp';

/**
 * The words and rules of the pages of «Голос и ассистент» (area spec C36–C42). Pure functions of what the phone and the server said,
 * so every sentence is tested; the screens only place them.
 */
export type Tone = 'muted' | 'warning' | 'danger';
export type Line = {text: string; tone: Tone};
const line = (text: string, tone: Tone = 'muted'): Line => ({text, tone});

/* ───────────── pause, speed, barge-in ───────────── */
// «Пауза до отправки»: 1,0–3,0 s in 0,2 s steps; the comma is the Russian decimal mark.
export const PAUSE_MIN = 1000, PAUSE_MAX = 3000, PAUSE_STEP = 200;
export const pauseLabel = (ms: number) => `${(Math.round(ms / 100) / 10).toFixed(1).replace('.', ',')} с`;
export const clampPause = (ms: number) => Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, Math.round(ms / PAUSE_STEP) * PAUSE_STEP));
export const stepPause = (ms: number, direction: 1 | -1) => clampPause(ms + direction * PAUSE_STEP);

export const RATES = [0.75, 1, 1.25, 1.5] as const;
export const rateLabel = (rate: number) => `${String(rate).replace('.', ',')}×`;
export const nearestRate = (rate: number | undefined) => RATES.reduce((best, item) => Math.abs(item - (rate ?? 1)) < Math.abs(best - (rate ?? 1)) ? item : best, 1 as number);

export const AUTO_SPEAK: {value: TtsSettings['autoSpeak']; label: string}[] = [{value: 'voice', label: 'Только голосовые'}, {value: 'always', label: 'Всегда'}, {value: 'never', label: 'Никогда'}];
export const BARGE_LABEL = {auto: 'С гарнитурой', always: 'Всегда', never: 'Никогда'} as const;
export const BARGE_DETAIL = {
  auto: 'С динамиком ответ прерывается нажатием на шар; голосом только в наушниках.',
  always: 'Голосом даже через динамик: телефон может услышать сам себя.',
  never: 'Только нажатием на шар.',
} as const;

/* ───────────── recognition (C37) ───────────── */
export type RecognitionRow = {id: VoiceInputSettings['engine']; title: string; line: string; pill?: string; disabled: boolean};
/** The three engines as radio rows; an engine that cannot be used is grey and says why in its line. */
export function recognitionRows(input: Pick<VoiceInputSettings, 'server' | 'system' | 'gora'>): RecognitionRow[] {
  return [
    {id: 'server', title: 'Сервер Gora', pill: 'Рекомендуется', disabled: !input.server, line: input.server ? 'Точнее всего, нужна связь' : 'Сервер пока не распознаёт речь, обновите сервер'},
    {id: 'system', title: 'Телефон', disabled: !input.system, line: input.system ? 'Сервис Google или Samsung' : 'На телефоне нет сервиса распознавания речи'},
    {id: 'gora', title: 'Gora офлайн', disabled: !input.gora, line: input.gora ? 'Без интернета, чуть менее точно' : 'Сначала скачайте офлайн-модель'},
  ];
}
const ENGINE_WORDS = {server: 'сервер Gora', system: 'телефон', gora: 'Gora офлайн'} as const;
/** The row of C36: «Голос Ирина · распознаёт сервер Gora»; the server's recognition is marked when there is no link. */
export function speechLine(input: {voice: string | null; recognizer: VoiceInputSettings['engine'] | null; offline: boolean; serverVoice: boolean}): Line {
  const voice = input.voice ? `Голос ${input.voice}${input.offline && input.serverVoice ? ' (нет связи)' : ''}` : '';
  const recognizer = input.recognizer ? `распознаёт ${ENGINE_WORDS[input.recognizer]}${input.offline && input.recognizer === 'server' ? ' (нет связи)' : ''}` : '';
  return line([voice, recognizer].filter(Boolean).join(' · '));
}

export const MODEL_ERRORS: Record<string, string> = {
  MODEL_UNAVAILABLE: 'Сервер пока не отдаёт модель', MODEL_CORRUPT: 'Файл модели повреждён, скачайте заново', MODEL_LOAD_FAILED: 'Не удалось загрузить модель',
  MODEL_DOWNLOAD_FAILED: 'Не удалось скачать модель, попробуйте ещё раз', MIC_UNAVAILABLE: 'Микрофон сейчас занят, пробуем снова', LOCKED: 'Сначала разблокируйте Gora',
};
export const MODEL_SIZE = '46 МБ';
export type ModelRow =
  | {kind: 'ready'; text: string}
  | {kind: 'downloading'; text: string; percent: number}
  | {kind: 'missing'; text: string; problem: string | null};
/** «Установлена · 46 МБ» / «Скачиваем… 42%» / «Скачать модель · 46 МБ» with the problem in words. */
export function modelRow(status: Pick<WakeStatus, 'model' | 'progress' | 'error'> | null, downloadError = ''): ModelRow | null {
  if (!status) return null;
  if (status.model === 'ready') return {kind: 'ready', text: `Установлена · ${MODEL_SIZE}`};
  if (status.model === 'downloading') {const percent = Math.round(Math.max(0, Math.min(1, status.progress ?? 0)) * 100); return {kind: 'downloading', text: `Скачиваем… ${percent}%`, percent};}
  const problem = status.error ? MODEL_ERRORS[status.error] ?? 'Не удалось скачать модель, попробуйте ещё раз' : downloadError || null;
  return {kind: 'missing', text: `Скачать модель · ${MODEL_SIZE}`, problem};
}
export const modelErrorText = (code: unknown) => MODEL_ERRORS[String(code)] ?? MODEL_ERRORS.MODEL_DOWNLOAD_FAILED;

/* ───────────── the wake phrase (C42) ───────────── */
export type WakeLine = {text: string; tone: Tone; /** a word-action next to the state */ action: 'permission' | null};
/** The state under «Реагировать на фразу» and on the row of C36. */
export function wakeLine(status: Pick<WakeStatus, 'enabled' | 'running' | 'paused' | 'model'> | null): WakeLine {
  if (!status) return {text: '…', tone: 'muted', action: null};
  if (!status.enabled) return {text: 'Выключена', tone: 'muted', action: null};
  switch (status.paused) {
    case 'no-permission': return {text: 'Нет доступа к микрофону', tone: 'warning', action: 'permission'};
    case 'not-charging': return {text: 'Пауза: ждёт зарядку', tone: 'muted', action: null};
    case 'screen-locked': return {text: 'Пауза: экран заблокирован', tone: 'muted', action: null};
    case 'busy': return {text: 'Пауза: микрофон занят', tone: 'muted', action: null};
    case 'model': return {text: 'Нужна офлайн-модель распознавания', tone: 'warning', action: null};
    default: return {text: status.running ? 'Слушает' : 'Включается…', tone: 'muted', action: null};
  }
}
export const SENSITIVITY = [{value: 0.25, label: 'Низкая'}, {value: 0.5, label: 'Средняя'}, {value: 0.85, label: 'Высокая'}] as const;
export const sensitivityOf = (value: number) => SENSITIVITY.reduce((best, item) => Math.abs(item.value - value) < Math.abs(best.value - value) ? item : best);
export const DEFAULT_PHRASE = 'Окей, Гора';
/** A phrase of at least two words, each of two letters or more; the old one stays when the new one is refused. */
export function phraseProblem(text: string): string | null {
  const words = text.trim().split(/[\s,.;:!?]+/u).filter(Boolean);
  if (words.length < 2 || words.some(word => word.replace(/[^\p{L}\p{N}]/gu, '').length < 2)) return 'Нужна фраза из двух слов, например «Окей, Гора»';
  return null;
}
type SelfTest = {ok: boolean; passed?: boolean; error?: string; positive?: {detected: boolean; heard: string}; negative?: {detected: boolean; heard: string}};
/** The one line of «Проверить фразу». */
export function selfTestText(result: SelfTest): {text: string; ok: boolean} {
  if (!result.ok) return {ok: false, text: result.error === 'tts' ? 'Нет синтеза речи на телефоне: проверка недоступна' : result.error === 'model' ? 'Сначала скачайте офлайн-модель' : 'Проверка не удалась, попробуйте ещё раз'};
  if (result.passed) return {ok: true, text: `Работает: услышано «${result.positive?.heard ?? ''}», посторонняя фраза не сработала`};
  if (result.negative?.detected) return {ok: false, text: `Срабатывает и на постороннюю фразу («${result.negative.heard}»): уменьшите чувствительность`};
  return {ok: false, text: `Фраза не распознана (услышано «${result.positive?.heard || '–'}»): попробуйте другую фразу или выше чувствительность`};
}

/* ───────────── voices (C37, C37a, C39) ───────────── */
export const isServerVoice = (voice: Pick<TtsVoice, 'id'>) => voice.id.startsWith('server:');
const RU_NAMES: Record<string, string> = {irina: 'Ирина', dmitri: 'Дмитрий', denis: 'Денис', ruslan: 'Руслан'};
/** The catalog's labels are Latin: «Ирина» for the Piper voices. */
export const voiceName = (voice: Pick<TtsVoice, 'id' | 'name'>) => {const key = /ru_RU-([a-z]+)-/.exec(voice.id)?.[1]; return (key && RU_NAMES[key]) || voice.name;};
export const genderLabel = (voice: Pick<TtsVoice, 'gender'>) => voice.gender === 'female' ? 'Женский' : voice.gender === 'male' ? 'Мужской' : null;
export const CLONE_LIMIT = 10;
export const cloneVoiceId = (clone: Pick<VoiceCloneInfo, 'id' | 'voice'>) => `server:${clone.voice || clone.id}`;
export const cloneAsVoice = (clone: VoiceCloneInfo): TtsVoice => ({id: cloneVoiceId(clone), name: clone.name, locale: 'ru-RU', quality: 450, network: true, latency: 6000, group: 'clone'});

export type VoiceGroups = {female: TtsVoice[]; male: TtsVoice[]; emotive: TtsVoice[]; own: TtsVoice[]; phone: TtsVoice[]};
/** The picker's groups; the server's English Piper voices (`server:en_*`) are for lessons, not for the assistant, and are not shown. */
export function groupVoices(voices: TtsVoice[], clones: VoiceCloneInfo[] = []): VoiceGroups {
  const server = voices.filter(isServerVoice).filter(voice => !/^server:en_/u.test(voice.id));
  const plain = server.filter(voice => voice.group !== 'emotive' && voice.group !== 'clone');
  return {
    female: plain.filter(voice => voice.gender !== 'male'), male: plain.filter(voice => voice.gender === 'male'),
    emotive: server.filter(voice => voice.group === 'emotive'), own: clones.map(cloneAsVoice), phone: voices.filter(voice => !isServerVoice(voice)).slice(0, 12),
  };
}
export const PREPARING = 'Готовим голос…';
export const voiceLineOf = (voice: TtsVoice) => voice.group === 'emotive' || voice.group === 'clone' ? 'Первый звук через 6–13 с' : [genderLabel(voice), voice.network && !isServerVoice(voice) ? 'телефон · онлайн' : isServerVoice(voice) ? null : 'телефон'].filter(Boolean).join(' · ');
/** The id of the voice the settings use now. */
export const currentVoiceId = (settings: TtsSettings | null, serverVoices: TtsVoice[]) =>
  !settings ? null : (settings.engine ?? (serverVoices.length ? 'server' : 'system')) === 'server' ? settings.serverVoiceId ?? serverVoices[0]?.id ?? null : settings.voiceId;
export const ttsEngineOf = (settings: TtsSettings | null, serverVoices: TtsVoice[]): 'server' | 'system' => settings?.engine ?? (serverVoices.length ? 'server' : 'system');

export const cloneCount = (n: number) => `${n} из ${CLONE_LIMIT}`;
export const cloneLine = (clone: Pick<VoiceCloneInfo, 'durationSec'>) => clone.durationSec ? `образец ${Math.round(clone.durationSec)} с` : undefined;
export const clonesLine = (n: number | null): string | undefined => n === null ? undefined : n === 0 ? 'Нет своих голосов' : `${n} ${plural(n, 'голос', 'голоса', 'голосов')}`;
export const wordsLine = (n: number | null): string | undefined => n === null ? undefined : n === 0 ? 'Пока пусто' : `${n} ${plural(n, 'слово', 'слова', 'слов')}`;
/** «0:14» for the recording timer; never rolls, so it is plain text. */
export const timerText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
export const CLONE_MIN = 10, CLONE_MAX = 30;
export const CLONE_SAMPLE = 'Привет! Это мой голос. Я читаю этот текст спокойно и чётко, как в обычном разговоре. Сегодня хороший день: можно погулять, выпить кофе и обсудить планы на неделю. Чем больше естественной речи, тем точнее получится голос.';
/** The sentence under the timer while recording. */
export const recordHint = (seconds: number) => seconds < CLONE_MIN ? 'Ещё немного' : seconds >= CLONE_MAX ? 'Готово, запись остановлена' : 'Можно завершать';
/** What «Создать голос» refused or the check found, in words. */
export const cloneCreateError = (code: string) => /HTTP_400/.test(code) ? 'Сервер не принял запись: проверьте длину и качество, или голосов уже 10' : 'Не удалось создать голос';

/* ───────────── the voice on the server (C38) ───────────── */
export const ASR_LABEL: Record<'auto' | AsrEngineId, string> = {auto: 'Авто', openai: 'OpenAI', elevenlabs: 'ElevenLabs', deepgram: 'Deepgram', groq: 'Groq', local: 'Локальный'};
export const TTS_LABEL: Record<'auto' | TtsEngineId, string> = {auto: 'Авто', elevenlabs: 'ElevenLabs', yandex: 'Yandex', openai: 'OpenAI', local: 'Локальный', emotive: 'Живой голос'};
export const ASR_ORDER: Array<'auto' | AsrEngineId> = ['auto', 'openai', 'elevenlabs', 'deepgram', 'groq', 'local'];
export const TTS_ORDER: Array<'auto' | TtsEngineId> = ['auto', 'elevenlabs', 'yandex', 'openai', 'local', 'emotive'];
export const KEY_ROWS: Array<{id: VoiceKeyProvider; title: string; hint: string}> = [
  {id: 'openai', title: 'OpenAI', hint: 'Ключ API'}, {id: 'groq', title: 'Groq', hint: 'Ключ API'}, {id: 'deepgram', title: 'Deepgram', hint: 'Ключ API'},
  {id: 'elevenlabs', title: 'ElevenLabs', hint: 'Ключ API'}, {id: 'yandex', title: 'Yandex', hint: 'Ключ API'}, {id: 'yandexFolderId', title: 'Yandex Folder ID', hint: 'Идентификатор каталога'},
];
export const ELEVEN_MODELS: Array<{value: 'eleven_flash_v2_5' | 'eleven_multilingual_v2' | 'eleven_turbo_v2_5'; label: string; detail: string}> = [
  {value: 'eleven_flash_v2_5', label: 'Flash', detail: 'Быстрее всего'}, {value: 'eleven_turbo_v2_5', label: 'Turbo', detail: 'Быстро и точнее'}, {value: 'eleven_multilingual_v2', label: 'Multilingual v2', detail: 'Лучшее качество'},
];
/** A mark next to an engine that cannot work yet: «нет ключа» for the keyed ones, «не настроен» for the self-hosted. */
export function engineMark(kind: 'asr' | 'tts', engine: string, view: VoiceServerView | null): string | null {
  if (!view || engine === 'auto') return null;
  const found = (kind === 'asr' ? view.asr : view.tts).find(item => item.engine === engine);
  if (!found || found.configured) return null;
  return engine === 'local' || engine === 'emotive' ? 'не настроен' : 'нет ключа';
}
/** The value on the row of C37: «Распознавание: Deepgram · Синтез: ElevenLabs». */
export function serverVoiceValue(view: VoiceServerView | null): string | undefined {
  if (!view) return undefined;
  const asr = view.activeAsr ? ASR_LABEL[view.activeAsr] : null, tts = view.activeTts ? TTS_LABEL[view.activeTts] : null;
  if (!asr && !tts) return 'Не настроено';
  return `Распознавание: ${asr ?? 'нет'} · Синтез: ${tts ?? 'нет'}`;
}
export const KEY_STATE = (set: boolean) => set ? 'Задан' : 'Не задан';
export const SECRET_NOTE = 'Хранится на сервере, телефону не отдаётся';
/** A key that is empty or has a space in it is not sent. */
export const keyProblem = (value: string) => !value.trim() ? 'Введите ключ' : /\s/u.test(value.trim()) ? 'В ключе не должно быть пробелов' : null;
export const urlProblem = (value: string) => !value.trim() || /^https?:\/\/\S+$/u.test(value.trim()) ? null : 'Адрес должен начинаться с http:// или https://';

export type ServerForm = {ttsInstructions: string; elevenLabsModel: string; localUrl: string; localAsrModel: string; localTtsModel: string; emotiveUrl: string};
export const formOf = (settings: VoiceServerView['settings']): ServerForm => ({
  ttsInstructions: settings.ttsInstructions ?? '', elevenLabsModel: settings.elevenLabsModel, localUrl: settings.localUrl ?? '', localAsrModel: settings.localAsrModel ?? '',
  localTtsModel: settings.localTtsModel ?? '', emotiveUrl: settings.emotiveUrl ?? '',
});
/** The patch of the fields that changed (empty text clears a field); null when nothing changed. */
export function formPatch(before: ServerForm, after: ServerForm): Partial<VoiceServerView['settings']> | null {
  const patch: Record<string, string | null> = {};
  (Object.keys(after) as Array<keyof ServerForm>).forEach(key => {
    const next = after[key].trim();
    if (next !== before[key].trim()) patch[key] = key === 'elevenLabsModel' ? next : next || null;
  });
  return Object.keys(patch).length ? patch as Partial<VoiceServerView['settings']> : null;
}
export const formProblem = (form: ServerForm) => urlProblem(form.localUrl) ?? urlProblem(form.emotiveUrl);

/* ───────────── the dictionary (C41) ───────────── */
/** The server has no vocabulary procedures yet: «Словарь появится после обновления сервера». A plain failure or no link is not that. */
export const vocabularyMissing = (code: string | undefined) => !!code && /NOT_FOUND|UNKNOWN_PROCEDURE|UNSUPPORTED|NOT_IMPLEMENTED|PROCEDURE_MISSING|PROCEDURE/u.test(code);
export const VOCAB_MISSING = 'Словарь появится после обновления сервера';
export const VOCAB_EMPTY = 'Пока пусто. Добавьте имя или термин, который Gora путает на слух';
export const vocabMatches = (item: {term: string; aliases?: string[]}, needle: string) => !needle || `${item.term} ${item.aliases?.join(' ') ?? ''}`.toLowerCase().includes(needle);
/** What a typed «Как слышится» means: words split by commas, without the word itself. */
export const parseAliases = (text: string, term: string) => text.split(/[,;\n]/u).map(alias => alias.trim()).filter(alias => alias && alias.toLowerCase() !== term.toLowerCase());
