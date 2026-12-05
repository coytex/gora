/**
 * 2.0.0-beta.25 «Произношение / English» (english-pronunciation-api.md): the server scores an English utterance phone by phone.
 * This module turns its answer into what voice mode shows — words coloured by score, a plain-Russian «th → s» for a tapped word, the
 * overall score — and finds the phrase the assistant asked to repeat (`<repeat>…</repeat>`), which becomes the next attempt's target.
 */
export type PhoneScore = {p: string; heard?: string | null; score?: number; op?: 'ok' | 'sub' | 'del'};
/** `said: false` (language-lessons v3.1, a partial attempt): the word wasn't said yet — «не сказано», not a mistake. */
export type WordScore = {word: string; expected?: string; heard?: string; score: number; phones?: PhoneScore[]; said?: boolean};
export type PronError = {word: string; op?: 'sub' | 'del' | 'ins'; expected?: string; heard?: string; kind?: string; hint?: string};
export type PronResult = {
  text: string; pronunciationId: string | null; pronunciationError: string | null; reference: string | null; referenceSource: 'target' | 'heard' | null;
  expectedIpa: string | null; heardIpa: string | null; alignment: WordScore[]; errors: PronError[]; overall: {score: number; errors: number} | null;
};

export function parsePronunciation(raw: unknown): PronResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const alignment = Array.isArray(value.alignment) ? (value.alignment as WordScore[]).filter(item => item && typeof item.word === 'string').map(item => ({...item, score: clampScore(item.score)})) : [];
  const overall = value.overall && typeof value.overall === 'object' ? value.overall as {score?: unknown; errors?: unknown} : null;
  return {
    text: typeof value.text === 'string' ? value.text : '',
    pronunciationId: typeof value.pronunciationId === 'string' ? value.pronunciationId : null,
    pronunciationError: typeof value.pronunciationError === 'string' && value.pronunciationError ? value.pronunciationError : null,
    reference: typeof value.reference === 'string' ? value.reference : null,
    referenceSource: value.referenceSource === 'target' || value.referenceSource === 'heard' ? value.referenceSource : null,
    expectedIpa: typeof value.expectedIpa === 'string' ? value.expectedIpa : null,
    heardIpa: typeof value.heardIpa === 'string' ? value.heardIpa : null,
    alignment,
    errors: Array.isArray(value.errors) ? (value.errors as PronError[]).filter(item => item && typeof item.word === 'string') : [],
    overall: overall && typeof overall.score === 'number' ? {score: clampScore(overall.score), errors: typeof overall.errors === 'number' ? overall.errors : 0} : null,
  };
}
const clampScore = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : 0;

/** ≥85 good · 60–84 so-so · <60 bad (the API note's thresholds). */
export const scoreTone = (score: number): 'good' | 'fair' | 'bad' => score >= 85 ? 'good' : score >= 60 ? 'fair' : 'bad';
export const overallLabel = (score: number) => score >= 85 ? 'Отлично' : score >= 70 ? 'Хорошо' : score >= 50 ? 'Почти' : 'Ещё раз';

/** IPA phones in plain Russian: how a non-linguist would hear / say them. */
const SOUND: Record<string, string> = {
  'θ': 'th (как в think)', 'ð': 'th (как в this)', s: 'с', z: 'з', t: 'т', d: 'д', f: 'ф', v: 'в', w: 'w (губы трубочкой)',
  'æ': 'широкое «э» (cat)', 'ɛ': 'э', 'e': 'э', 'ʌ': 'короткое «а» (cup)', 'ɑ': 'долгое «а» (car)', 'ɒ': 'короткое «о»', 'ɔ': 'долгое «о»',
  'ɪ': 'короткое «и» (sit)', i: 'долгое «и» (see)', 'iː': 'долгое «и» (see)', 'ʊ': 'короткое «у» (book)', u: 'долгое «у» (food)', 'uː': 'долгое «у» (food)',
  'ə': 'безударное «э»', 'ɜ': '«ё» без «й» (bird)', 'ɹ': 'английское r', r: 'русское р', h: 'выдох h', x: 'русское х', 'ŋ': 'носовое ng', n: 'н', g: 'г', k: 'к',
  'ʃ': 'ш', 'ʒ': 'ж', 'tʃ': 'ч', 'dʒ': 'дж', j: 'й', l: 'л', m: 'м', p: 'п', b: 'б',
};
/** Long vowels («ɜː») fall back to their short entry with «долгое»; soft consonants («vʲ») to theirs with «(мягкое)». */
const plainSound = (p: string) => SOUND[p] ?? (p.endsWith('ː') && SOUND[p.slice(0, -1)] ? `${SOUND[p.slice(0, -1)]}, долгое` : undefined) ?? SOUND[p.replace(/ʲ$/u, '')]?.concat(' (мягкое)') ?? p;
/** A short letter-ish form for the «th → s» line: θ/ð → th, else the phone itself. */
const shortSound = (p: string) => (p === 'θ' || p === 'ð' ? 'th' : p === 'ɹ' ? 'r' : p === 'w' ? 'w' : p.replace(/ʲ$/u, 'ь'));

export type WordExplanation = {title: string; lines: string[]; hint: string | null};
/**
 * What a tapped word shows: «th → s» for each substituted sound, «пропущено: d» for a dropped one, the expected vs heard IPA, and the
 * server's Russian hint for that word when it gave one.
 */
export function explainWord(word: WordScore, errors: PronError[]): WordExplanation {
  if (word.said === false) return {title: `«${word.word}» — не сказано`, lines: ['Это слово ещё не прозвучало: скажите фразу до конца, и Gora оценит его тоже.'], hint: null};
  const lines: string[] = [];
  for (const phone of word.phones ?? []) {
    if (phone.op === 'sub' && phone.heard) lines.push(`${shortSound(phone.p)} → ${shortSound(phone.heard)}: нужно ${plainSound(phone.p)}, слышно ${plainSound(phone.heard)}`);
    else if (phone.op === 'del') lines.push(`пропущено: ${shortSound(phone.p)} (${plainSound(phone.p)})`);
  }
  if (!lines.length && word.expected && word.heard && word.expected !== word.heard) lines.push(`ожидалось /${word.expected}/, слышно /${word.heard}/`);
  const hint = errors.find(item => item.word.toLowerCase() === word.word.toLowerCase() && item.hint)?.hint ?? null;
  const title = word.score >= 85 ? `«${word.word}» — хорошо (${word.score})` : `«${word.word}» — ${word.score} из 100`;
  if (!lines.length && word.score >= 85) lines.push('Звуки на месте.');
  return {title, lines, hint};
}

/** The phrase the assistant asked to repeat (the last `<repeat>` of an answer), or null. */
export function repeatPhrase(text: string): string | null {
  const all = [...text.matchAll(/<repeat>([\s\S]*?)<\/repeat>/giu)].map(match => match[1].trim()).filter(Boolean);
  return all.length ? all[all.length - 1] : null;
}
/** Text split into spoken parts: `<repeat>` phrases in the English voice, the rest in the usual one (tags removed). */
export function speechParts(text: string): {text: string; english: boolean}[] {
  const parts: {text: string; english: boolean}[] = [];
  let last = 0;
  for (const match of text.matchAll(/<repeat>([\s\S]*?)<\/repeat>/giu)) {
    const before = text.slice(last, match.index).replace(/<\/?repeat>/giu, '').trim();
    if (before) parts.push({text: before, english: false});
    if (match[1].trim()) parts.push({text: match[1].trim(), english: true});
    last = match.index! + match[0].length;
  }
  const rest = text.slice(last).replace(/<\/?repeat>/giu, '').trim();
  if (rest) parts.push({text: rest, english: false});
  return parts;
}
export const stripRepeat = (text: string) => text.replace(/<\/?repeat>/giu, '');
export const ENGLISH_VOICE = {'en-us': 'server:en_US-lessac-medium', 'en-gb': 'server:en_GB-alan-medium'} as const;

const SAY_TAG = /<\/?say\b[^>]*>/giu;
export const stripSay = (text: string) => text.replace(SAY_TAG, '').replace(/[ \t]{2,}/gu, ' ').trim();
/** Port of the server's `voiceSegments`: `<en>`, `<en slow>` and `<repeat>` go to the English voice, the rest to the usual one. */
export function voiceSegments(speak: string): {text: string; lang: string; slow?: true; repeat?: true}[] {
  const out: {text: string; lang: string; slow?: true; repeat?: true}[] = [];
  let at = 0;
  // 2.0.0-beta.30: `<lang de>` / `<lang de slow>` for every other language (language-lessons v3); `lang` is its code.
  for (const match of speak.matchAll(/<(en|repeat|lang)\b([^>]*)>([\s\S]*?)<\/\1>/giu)) {
    const before = stripSay(speak.slice(at, match.index));
    if (before) out.push({text: before, lang: 'default'});
    const text = match[3].trim();
    const lang = match[1].toLowerCase() === 'lang' ? /\b([a-z]{2}(?:-[a-z]{2})?)\b/iu.exec(match[2] ?? '')?.[1]?.toLowerCase() ?? 'en' : 'en';
    if (text) out.push({text, lang, ...(/\bslow\b/iu.test(match[2] ?? '') ? {slow: true as const} : {}), ...(match[1].toLowerCase() === 'repeat' ? {repeat: true as const} : {})});
    at = match.index! + match[0].length;
  }
  const rest = stripSay(speak.slice(at));
  if (rest) out.push({text: rest, lang: 'default'});
  return out;
}
