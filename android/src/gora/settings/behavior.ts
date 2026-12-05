/** C21 «Поведение агентов»: the words and the arithmetic of its rows. */
export type AskWait = 'stop-6h' | 'stop-24h' | 'unlimited' | 'continue-6h';
export const ASK_WAIT_OPTIONS: {value: AskWait; label: string; detail: string}[] = [
  {value: 'stop-6h', label: 'Ждать 6 часов, потом остановить', detail: 'Вопрос остаётся без ответа до 6 часов; потом ход останавливается, вопрос можно найти в чате.'},
  {value: 'stop-24h', label: 'Ждать 24 часа, потом остановить', detail: 'То же, но сутки: подходит, если отвечаете не сразу.'},
  {value: 'unlimited', label: 'Ждать без ограничения', detail: 'Агент ждёт ответа, сколько нужно; ход не заканчивается сам.'},
  {value: 'continue-6h', label: '6 часов, потом продолжить самому', detail: 'Через 6 часов без ответа агент выберет сам и пойдёт дальше. Вопрос и его выбор останутся в чате.'},
];
export const askWaitLabel = (value: string | undefined) => ASK_WAIT_OPTIONS.find(option => option.value === value)?.label ?? '–';
export const clampLimit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));
/** The stepper: `delta` of one, kept inside what the server allows (`min..max`). */
export const stepLimit = (value: number, delta: number, min: number, max: number) => clampLimit(value + delta, min, max);
export const LIMIT_DEBOUNCE_MS = 600;
export const MODE_OPTIONS = [{value: 'agent', label: 'Агент'}, {value: 'plan', label: 'План'}] as const;
