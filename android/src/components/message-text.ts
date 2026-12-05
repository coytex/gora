import {count} from '../format';
import {formatToken} from '../gora/secrets-token';

/** A Markdown answer as plain text (what «Копировать» puts on the clipboard; «Копировать как Markdown» keeps the source). */
export function plainText(markdown: string): string {
  return markdown.replace(/\r/gu, '')
    .replace(/^```[^\n]*\n?/gmu, '').replace(/^```$/gmu, '')
    .replace(/!\[([^\]\n]*)\]\([^)\s]+\)/gu, '$1')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/gu, '$1 ($2)')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/\*\*([^*\n]+)\*\*/gu, '$1').replace(/(^|[^*])\*([^*\s][^*\n]*)\*/gu, '$1$2')
    .replace(/`([^`\n]+)`/gu, '$1')
    .replace(/^\s*>\s?/gmu, '')
    .replace(/^\s*[-*•]\s+/gmu, '• ')
    .replace(/\n{3,}/gu, '\n\n').trim();
}

/** Column widths follow the longest cell (clamped), so a narrow column isn't as wide as a long one. */
export function columnWidths(rows: string[][]): number[] {
  const columns = Math.max(0, ...rows.map(row => row.length));
  return Array.from({length: columns}, (_, c) => Math.min(260, Math.max(72, Math.max(...rows.map(row => (row[c] ?? '').length)) * 8 + 20)));
}

/**
 * Engine service text that rides inside a user message and is not the person's words:
 * «[Your previous turn was interrupted only to deliver this message … applying this:] …» (an interrupting follow-up) and the
 * «## Delivery … call the `task_report` tool …» tail of a task brief. The real message stays; an empty rest hides the bubble.
 */
const INTERRUPT_WRAPPER = /^\s*\[(?:Correction from the project's main chat\.\s*)?Your previous turn was interrupted[^\]]*\]\s*/u;
const DELIVERY_TAIL = /\n*^#{1,3}\s*Delivery\s*\n[\s\S]*?task_report[\s\S]*$/mu;
export function stripServiceWrappers(text: string): string {
  let out = text;
  while (INTERRUPT_WRAPPER.test(out)) out = out.replace(INTERRUPT_WRAPPER, '');
  if (/task_report/u.test(out)) out = out.replace(DELIVERY_TAIL, '');
  return out.trim() === text.trim() ? text : out.trim();
}

/** A long message as its first lines («Показать полностью» opens the rest). */
export function collapseMessage(text: string, maxLines = 12, maxChars = 700): {text: string; cut: boolean} {
  const lines = text.split('\n');
  if (lines.length <= maxLines && text.length <= maxChars) return {text, cut: false};
  let head = lines.slice(0, maxLines).join('\n');
  if (head.length > maxChars) head = head.slice(0, maxChars).replace(/\s+\S*$/u, '');
  return {text: head.trimEnd(), cut: true};
}

/** `@[chatHistory:…|/path/pasted.txt]` mention tokens the desktop puts into prompts → readable chips. */
const MENTION = /@\[([^\]|]+)\|([^\]]+)\]/gu;
/** The assistant overlay prefixes a question with the phone screen's text («Что на экране?»): show it as a chip. */
const SCREEN = /^Что сейчас на экране телефона \(текст экрана\):\n[\s\S]*?\n\nВопрос: /u;
/** The person's own words for «Повторить»: engine wrapper and the phone's screen text dropped, `@[…]` file tokens kept. */
export function personText(raw: string): string {
  let text = stripServiceWrappers(raw);
  if (SCREEN.test(text)) text = text.replace(SCREEN, '');
  else text = text.replace(/\n\n\(К сообщению приложен снимок экрана телефона\.\)$/u, '');
  return text.trim() ? text : raw;
}
/** `{{secret:NAME}}` and the desktop editor's `@[secret:NAME]`. */
const SECRET_TOKEN = /\{\{secret:([A-Z][A-Z0-9_]{1,63})\}\}|@\[secret:([A-Z][A-Z0-9_]{1,63})\]/gu;
/** A message's text with its secret tokens put back (the stripped text of `splitMentions` for «Повторить»). */
export const withSecretTokens = (split: {text: string; secrets: string[]}): string => [split.text, ...split.secrets.map(formatToken)].filter(Boolean).join(' ');
/** `paths[i]` is the server path of `mentions[i]` when it is an attached file, else null. */
export function splitMentions(raw: string): {text: string; mentions: string[]; paths: (string | null)[]; secrets: string[]} {
  const mentions: string[] = [], paths: (string | null)[] = [];
  let text = stripServiceWrappers(raw);
  if (SCREEN.test(text)) {mentions.push('Экран телефона'); paths.push(null); text = text.replace(SCREEN, '');}
  else if (text.endsWith('\n\n(К сообщению приложен снимок экрана телефона.)')) {mentions.push('Экран телефона'); paths.push(null); text = text.replace(/\n\n\(К сообщению приложен снимок экрана телефона\.\)$/u, '');}
  const clean = text.replace(MENTION, (_all, ref: string, path: string) => {
    const kind = ref.split(':')[0];
    const title = ref.split(':').slice(2).join(':');
    mentions.push(kind === 'chatHistory' ? `История беседы${title ? ` «${title}»` : ''}` : path.split('/').pop() || ref);
    paths.push(kind === 'file' && path.startsWith('/') ? path : null);
    return '';
  }).replace(/^\s+/u, '');
  const secrets: string[] = [];
  const bare = clean.replace(SECRET_TOKEN, (_all, a: string | undefined, b: string | undefined) => {const name = a ?? b!; if (!secrets.includes(name)) secrets.push(name); return '';}).replace(/^\s+/u, '');
  return {text: bare, mentions, paths, secrets};
}

/**
 * The one grey line a run of steps folds into: «Выполнено 3 команды», «Прочитано 4 файла», «Изменено 2 файла»;
 * steps of several kinds (and anything else) are «Шаги · N». (Exported from ToolStep.tsx too.)
 */
export function toolSummary(steps: {kind: string}[]): string {
  const n = steps.length;
  if (!n) return '';
  const kind = steps[0].kind;
  if (steps.every(step => step.kind === kind)) {
    if (kind === 'shell') return `Выполнено ${count(n, 'команда', 'команды', 'команд')}`;
    if (kind === 'read') return `Прочитано ${count(n, 'файл', 'файла', 'файлов')}`;
    if (kind === 'edit') return `Изменено ${count(n, 'файл', 'файла', 'файлов')}`;
  }
  return `Шаги · ${n}`;
}
