/**
 * 2.0.0-beta.41 (wave 2, stream-chat): what the chat tells people when an answer does not arrive. Pure functions, no React.
 *  - splitRunError: the server's run error text carries a technical tail («Последняя строка лога агента: npm error …», «Движок: openai:<uuid>»);
 *    the tail goes behind «Подробнее», the readable head stays in the chat.
 *  - explainFailure: a plain-Russian reason for an error code or text (typed server errors like ENGINE_UNAVAILABLE are tolerated, unknown
 *    ones fall back to a neutral sentence, never to a raw code).
 *  - waitHint: the first token has not come for a while.
 *  - providerFailureOf: an API provider's own error text (out of credit, bad key, rate limit, …) in the words of the desktop; the raw text stays behind «Подробнее».
 */
import {classifyProviderError, type ProviderErrorInfo} from './provider-error';

export type FailureKind = 'engine' | 'limit' | 'timeout' | 'superseded' | 'server' | 'generic' | 'credit' | 'auth' | 'model';
export type Failure = {
  kind: FailureKind; reason: string; /** «Сменить модель» makes sense (the engine is the problem) */ canChangeModel: boolean;
  /** the key or the account is the problem: «Открыть Провайдеры» */ openProviders?: boolean;
  /** the retry button's own word when plain «Повторить» would be wrong (a rate limit needs a pause) */ retryLabel?: string;
};

/** One sentence for a provider's failure (desktop `chat.runStatus.*Body`); out-of-credit names the provider and the amounts. */
function providerFailure(info: ProviderErrorInfo): Failure | null {
  switch (info.kind) {
    case 'credit': {
      const amounts = info.needed && info.available ? `: нужно ${info.needed}, доступно ${info.available}` : '';
      return {kind: 'credit', reason: `У провайдера${info.provider ? ` ${info.provider}` : ''} закончился баланс${amounts}. Пополните баланс или выберите другую модель.`, canChangeModel: true};
    }
    case 'auth': return {kind: 'auth', reason: 'Провайдер не принял ключ API. Проверьте ключ в настройках провайдера.', canChangeModel: true, openProviders: true};
    case 'rate': return {kind: 'limit', reason: 'Провайдер ограничил число запросов. Подождите немного и повторите отправку.', canChangeModel: false, retryLabel: 'Повторить позже'};
    case 'server': return {kind: 'server', reason: 'Сервер провайдера не отвечает. Повторите позже или выберите другую модель.', canChangeModel: true};
    case 'model': return {kind: 'model', reason: 'Провайдер не нашёл выбранную модель. Выберите другую модель.', canChangeModel: true};
    default: return null;
  }
}
/** Only text that reads like an error is classified: a bare code (UNAUTHORIZED is the PHONE's pairing, not a provider key) and a long answer are not. */
function providerErrorOf(value: string): ProviderErrorInfo | null {
  if (/^[A-Z][A-Z0-9_]*$/u.test(value) || value.length > 1500) return null;
  const info = classifyProviderError(value);
  if (info.kind === 'other') return null;
  const marked = !!info.status || /\[[^\]\s:]+ code:/iu.test(value) || /^(?:error|api error|request failed|ошибка)\b/iu.test(value) || (value.length <= 300 && !value.includes('\n') && /^(?:invalid|incorrect|missing|unauthori[sz]ed|forbidden|insufficient|rate limit exceeded|too many requests|overloaded)\b/iu.test(value));
  return marked ? info : null;
}
/** The failure and the raw text (for «Подробнее») when [text] is a provider's error; null for anything else. */
export function providerFailureOf(text: string | null | undefined): {failure: Failure; details: string} | null {
  const value = (text ?? '').trim();
  const info = value ? providerErrorOf(value) : null;
  const failure = info ? providerFailure(info) : null;
  return failure ? {failure, details: value} : null;
}

const TAIL_PATTERNS: RegExp[] = [
  /\s*Последняя строка лога агента:[\s\S]*$/u,
  /\s*Last (?:agent )?log line:[\s\S]*$/iu,
  /\s*npm (?:error|ERR!)[^\n]*(?:\n[^\n]*)*$/u,
];
/** «Движок: LFM2.5 8B Hermes (QA local) · Qwen Code.» / «Движок: openai:9bfe63a2-….» — an internal engine description sentence. */
const ENGINE_SENTENCE = /\s*Движок:\s*[^\n]*?(?:\.(?=\s|$)|$)/u;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;

/** True when the text has the technical tail of a failed run. */
export function hasRunErrorTail(text: string | null | undefined): boolean {
  if (!text) return false;
  return TAIL_PATTERNS.some(pattern => pattern.test(text)) || (/Движок:\s/u.test(text) && (UUID.test(text) || /openai:|local-/u.test(text)));
}

/** The readable head of a run error and its technical tail (null when there is none). */
export function splitRunError(text: string): {text: string; details: string | null} {
  let head = text, tail = '';
  for (const pattern of TAIL_PATTERNS) {
    const match = pattern.exec(head);
    if (match) {tail = `${match[0].trim()}${tail ? `\n${tail}` : ''}`; head = head.slice(0, match.index);}
  }
  const engine = ENGINE_SENTENCE.exec(head);
  if (engine && (UUID.test(engine[0]) || /openai:|local-|\s·\s/u.test(engine[0]))) {
    tail = `${engine[0].trim()}${tail ? `\n${tail}` : ''}`;
    head = `${head.slice(0, engine.index)}${head.slice(engine.index + engine[0].length)}`;
  }
  head = head.replace(/[ \t]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim();
  return {text: head, details: tail || null};
}

/**
 * A reason for people from an error code (`ENGINE_UNAVAILABLE`, `HTTP_500`) or a run's error text. Returns null when nothing is known:
 * the caller then says «Ответ не получен» without inventing a cause.
 */
export function explainFailure(input: string | null | undefined): Failure | null {
  const value = (input ?? '').trim();
  if (!value) return null;
  const provider = providerErrorOf(value);
  if (provider && (provider.kind === 'credit' || provider.kind === 'auth')) return providerFailure(provider);
  if (/ENGINE_UNAVAILABLE|PROVIDER_UNAVAILABLE|MODEL_UNAVAILABLE|not-configured|is unavailable|Connect this provider/iu.test(value)) {
    return {kind: 'engine', reason: 'Выбранная модель сейчас недоступна: провайдер не подключён или не настроен.', canChangeModel: true};
  }
  if (/^(?:LIMIT|RATE_LIMIT(?:ED)?|HTTP_429)\b/u.test(value) || /hit your [^\n]*limit|(?:weekly|usage|daily|monthly|rate|5-hour) limit (?:reached|exceeded|hit)|\brate.?limit(?:ed| exceeded)\b|\bquota (?:exceeded|exhausted)\b|too many requests|\b429\b|лимит (?:модели|использования|исчерпан)/iu.test(value)) {
    return {kind: 'limit', reason: 'Достигнут лимит выбранной модели. Подождите до сброса лимита или выберите другую модель.', canChangeModel: true};
  }
  if (/Superseded by a newer message/iu.test(value)) {
    return {kind: 'superseded', reason: 'Ответ прерван: пришло более новое сообщение, возможно с другого устройства.', canChangeModel: false};
  }
  if (/^(?:TIMEOUT|ETIMEDOUT)\b/u.test(value) || /не ответила за|no first output|\btimed out\b/iu.test(value)) {
    return {kind: 'timeout', reason: 'Модель не ответила вовремя. Повторите или выберите другую модель.', canChangeModel: true};
  }
  if (/^HTTP_5\d\d\b|^INTERNAL_SERVER_ERROR\b/u.test(value)) {
    return {kind: 'server', reason: 'Сервер не смог запустить агента. Повторите чуть позже или выберите другую модель.', canChangeModel: true};
  }
  return provider ? providerFailure(provider) : null;
}

/** The readable head of a run error text: its own Russian sentence when it has one, else the explained reason. */
export function failureHeadline(text: string | null | undefined): {headline: string; details: string | null; failure: Failure | null} {
  const split = splitRunError(text ?? '');
  const failure = explainFailure(text);
  const readable = /[А-Яа-яЁё]/u.test(split.text) && split.text.length <= 400;
  return {headline: readable ? split.text : failure?.reason ?? 'Ответ не получен.', details: split.details ?? (readable ? null : split.text || null), failure};
}

/** Seconds before the first answer token that make a hint worth showing, and the hint. */
export const FIRST_TOKEN_HINT_SECONDS = 30, FIRST_TOKEN_LONG_SECONDS = 90;
export function waitHint(seconds: number, hasOutput: boolean): string | null {
  if (hasOutput || seconds < FIRST_TOKEN_HINT_SECONDS) return null;
  if (seconds >= FIRST_TOKEN_LONG_SECONDS) return 'Ответа всё нет. Если не хотите ждать дальше, остановите и повторите или смените модель.';
  return 'Модель ещё думает: первый ответ может прийти не сразу. Можно подождать или остановить.';
}

/** A toast about a missing Android permission can offer the app's system settings. */
export const isPermissionHint = (text: string) => /разрешит|нет доступа к (?:камере|микрофону)/iu.test(text);

export type EndedNote = {reason: string; failure: Failure | null; /** «Повторить» makes sense */ retry: boolean; /** a stop the user asked for is not an error */ quiet: boolean};
/**
 * The line under the last turn when a run ended without an answer: why (never a bare «Ответ остановлен.» for a failure), and whether
 * «Повторить» applies. `stoppedHere`: the stop button of this phone was pressed.
 */
export function endedNote(phase: string, problem: string | null | undefined, stoppedHere: boolean, answerText?: string | null): EndedNote | null {
  const failure = explainFailure(problem) ?? explainFailure(answerText);
  switch (phase) {
    case 'cancelled':
      if (failure) return {reason: failure.reason, failure, retry: true, quiet: false};
      return stoppedHere ? {reason: 'Ответ остановлен.', failure: null, retry: false, quiet: true}
        : {reason: 'Ответ остановлен не на этом телефоне: его прервали с другого устройства или новым сообщением.', failure: null, retry: true, quiet: false};
    case 'failed':
      return {reason: failure?.reason ?? 'Ответ не получен. Повторите попытку.', failure, retry: true, quiet: false};
    case 'interrupted':
      return {reason: failure?.reason ?? 'Ответ прервался: связь или сервер перезапускались. Повторите попытку.', failure, retry: true, quiet: false};
    case 'uncertain':
      return {reason: 'Не удалось подтвердить, что ответ пришёл целиком. Повторите, если он оборвался.', failure, retry: true, quiet: false};
    default: return null;
  }
}

/** The reason a follow-up to a task was refused when it is the engine's (typed ENGINE_UNAVAILABLE / LIMIT, or an untyped HTTP 5xx); null for other errors. */
export function sendFailureReason(code: string, message?: string | null): string | null {
  const typed = explainFailure(`${code} ${message ?? ''}`);
  return typed && typed.kind !== 'timeout' ? `Сообщение не отправлено. ${typed.reason}` : null;
}
