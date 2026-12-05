/**
 * What a failed API-provider run was about, read from the error text the provider (or the runtime's own wording of an HTTP status) gave
 * (desktop `shared/provider-error.ts`, copied so the phone and the desktop word the same failure the same way). The chat turns the kind
 * into a sentence of its own and keeps the raw text behind «Подробнее»; an unknown error stays `other`.
 */
export type ProviderErrorKind = 'credit' | 'auth' | 'rate' | 'server' | 'model' | 'other';

export interface ProviderErrorInfo {
  kind: ProviderErrorKind;
  /** Provider name when the text names one, as in an Outrun code tag. */
  provider?: string;
  /** Dollar amounts of an out-of-credit message, as written. */
  needed?: string;
  available?: string;
  status?: number;
}

function httpStatus(text: string): number | undefined {
  const match = /(?:HTTP|status(?: code)?)[\s:=]*([45]\d\d)\b/i.exec(text) ?? /^\s*([45]\d\d)\b/.exec(text);
  return match ? Number(match[1]) : undefined;
}

// The \u escapes are the runtime's own Russian wording of the same HTTP statuses.
export function classifyProviderError(raw: string | null | undefined): ProviderErrorInfo {
  const text = (raw ?? '').trim();
  const status = httpStatus(text);
  const provider = /\[([^\]\s:]+) code:/i.exec(text)?.[1];
  const base = {...(provider ? {provider} : {}), ...(status ? {status} : {})};

  if (/credit|balance|insufficient[_ ]funds|insufficient[_ ]quota|payment required|out of funds|баланс/i.test(text) || status === 402) {
    const needed = /(?:minimum|needs?|required)[^$]{0,60}(\$\s?\d[\d.,]*)/i.exec(text)?.[1];
    const available = /currently available[^$]{0,10}(\$\s?\d[\d.,]*)/i.exec(text)?.[1];
    return {
      kind: 'credit',
      ...base,
      ...(needed ? {needed: needed.replace(/\s/g, '').replace(/[.,]$/, '')} : {}),
      ...(available ? {available: available.replace(/\s/g, '').replace(/[.,]$/, '')} : {}),
    };
  }
  if (status === 401 || status === 403 || /api key|invalid[_ ]key|unauthori[sz]ed|forbidden|access denied|отклонил доступ|проверьте ключ/i.test(text)) return {kind: 'auth', ...base};
  if (status === 429 || /rate.?limit|too many requests|ограничил запросы/i.test(text)) return {kind: 'rate', ...base};
  if ((status && status >= 500) || /недоступен|service unavailable|bad gateway|gateway time-?out|internal server error|overloaded/i.test(text)) return {kind: 'server', ...base};
  if (status === 404 || /model[^.]{0,40}(not found|does not exist)|не нашёл модель/i.test(text)) return {kind: 'model', ...base};
  return {kind: 'other', ...base};
}
