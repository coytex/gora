import {OFFLINE, call, errorCode} from '../native';

/**
 * 2.0.0-beta.13 recognition vocabulary: the owner's names and terms the server recognizer is biased towards. One file wraps
 * the three server routes (names live here only). Items with `source` other than 'user' come from the server's own data
 * (dossiers, projects, boards, habits) and have ids `auto:…`: read-only. Contacts never leave the phone (the native side sends
 * them as per-call hints), so they are not listed. `add` merges aliases into an existing term case-insensitively.
 */
export type VocabularySource = 'user' | 'dossier' | 'projects' | 'boards' | 'habits';
export type VocabularyItem = {id: string; term: string; aliases?: string[]; source: VocabularySource};
export const SOURCE_LABEL: Record<VocabularySource, string> = {user: 'Мои слова', dossier: 'Досье', projects: 'Проекты', boards: 'Доски', habits: 'Привычки'};
export const AUTO_SOURCES: VocabularySource[] = ['dossier', 'projects', 'boards', 'habits'];
/** Removable: the owner's own entry (never an `auto:` id). */
export const removable = (item: VocabularyItem) => item.source === 'user' && !item.id.startsWith('auto:');

export const vocabulary = {
  list: () => call<VocabularyItem[] | null>('voice.vocabulary.list').then(items => items ?? []),
  add: (term: string, aliases: string[] = []) => call<VocabularyItem>('voice.vocabulary.add', {term: term.trim(), aliases: aliases.map(alias => alias.trim()).filter(Boolean)}, true),
  remove: (id: string) => call<void>('voice.vocabulary.remove', {id}, true),
};

/** The server has no vocabulary routes yet, or cannot be reached: the screen shows «Словарь появится после обновления сервера». */
export function vocabularyUnavailable(error: unknown): boolean {
  const code = errorCode(error);
  return OFFLINE.includes(code) || /NOT_FOUND|UNKNOWN|UNSUPPORTED|NOT_IMPLEMENTED|PROCEDURE|ROUTE|BAD_REQUEST|RPC_ERROR|DECODE/u.test(code);
}

/** A word or phrase the user typed over what was recognised: «Запомнить «term»» → vocabulary.add(term, [heard]). */
export type Correction = {term: string; heard: string};
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const words = (text: string) => text.match(WORD) ?? [];
const same = (a: string, b: string) => a.toLowerCase().replace(/ё/gu, 'е') === b.toLowerCase().replace(/ё/gu, 'е');

/**
 * Words of `edited` that differ from `recognised`, grouped into runs: each changed stretch of the edited text with the
 * stretch of recognised words it replaced (empty for a pure insertion). Punctuation and case changes are not corrections.
 */
export function corrections(recognised: string, edited: string, limit = 5): Correction[] {
  const a = words(recognised), b = words(edited);
  if (!a.length || !b.length) return [];
  // Longest common subsequence over words (case-insensitive) to find what was kept.
  const dp: number[][] = Array.from({length: a.length + 1}, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = same(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: Correction[] = [];
  let i = 0, j = 0, heard: string[] = [], term: string[] = [];
  const flush = () => {
    if (term.length) {
      const t = term.join(' '), h = heard.join(' ');
      if (!same(t, h) && !out.some(item => same(item.term, t))) out.push({term: t, heard: h});
    }
    heard = []; term = [];
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i], b[j])) {flush(); i++; j++; continue;}
    if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) term.push(b[j++]);
    else heard.push(a[i++]);
  }
  flush();
  return out.slice(0, limit);
}
