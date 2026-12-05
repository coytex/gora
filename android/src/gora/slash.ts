import {call} from '../native';
import {callOptional} from './capabilities';
import type {ConversationKind} from './conversation';

/**
 * A21 slash commands: the pure rules (when the popup opens, what it lists, how a typed «/name args» becomes the command's text) and
 * the two calls (`commands.list`, `commands.getContent`). The phone's own commands work without any server call; the user's commands
 * come from the server and are hidden for a role that cannot read files (their text lives in files).
 */
export type SlashAction = 'plan' | 'agent' | 'compact' | 'clear' | 'prompt' | 'file';
export type SlashItem = {
  id: string; name: string; hint: string; action: SlashAction;
  /** «своя»: the command comes from the owner's files (user, project or plugin) */
  own: boolean;
  /** the command takes an argument: a tap puts «/name » into the field instead of running it */
  argument: boolean;
  /** a ready text a phone-side command sends (`prompt`) */
  prompt?: string;
  /** server path of a file command (`commands.getContent`) */
  path?: string;
  /** the text of the command as the list gave it, when the file cannot be read again */
  content?: string;
};

/** What the phone knows without asking: modes switch at once, `/compact` and `/clear` are chat actions, the rest send a prepared text. */
export const BUILTIN_COMMANDS: SlashItem[] = [
  {id: 'b:plan', name: 'plan', hint: 'Режим плана: сначала шаги', action: 'plan', own: false, argument: false},
  {id: 'b:agent', name: 'agent', hint: 'Режим агента: меняет файлы и запускает команды', action: 'agent', own: false, argument: false},
  {id: 'b:compact', name: 'compact', hint: 'Сжать историю', action: 'compact', own: false, argument: false},
  {id: 'b:clear', name: 'clear', hint: 'Начать с чистого листа', action: 'clear', own: false, argument: false},
  {id: 'b:review', name: 'review', hint: 'Проверить изменения', action: 'prompt', own: false, argument: true,
    prompt: 'Please review the code in the current context and provide feedback on code quality, potential bugs, and improvements.'},
];
/**
 * The desktop's own prompt commands (the texts are the desktop's `BUILTIN_COMMAND_PROMPTS`). A server that answers
 * `commands.list { includeBuiltin }` sends them itself and wins; an older one gets these.
 */
export const DESKTOP_FALLBACK: SlashItem[] = [
  {id: 'f:pr-comments', name: 'pr-comments', hint: 'Комментарии к изменениям для pull request', action: 'prompt', own: false, argument: false, prompt: 'Generate detailed PR review comments for the changes in the current context.'},
  {id: 'f:release-notes', name: 'release-notes', hint: 'Заметки о релизе по изменениям', action: 'prompt', own: false, argument: false, prompt: 'Generate release notes summarizing the changes in this codebase.'},
  {id: 'f:security-review', name: 'security-review', hint: 'Проверить код на уязвимости', action: 'prompt', own: false, argument: false,
    prompt: 'Perform a security audit of the code in the current context. Identify vulnerabilities, security risks, and suggest fixes.'},
  {id: 'f:commit', name: 'commit', hint: 'Закоммитить изменения', action: 'prompt', own: false, argument: false,
    prompt: 'Закоммить это аккуратно, не трогая больше ничего. Сделай коммит только для staged изменений, не добавляй никакие другие файлы и не вноси дополнительных изменений.'},
];

export type ServerCommand = {name: string; description?: string; argumentHint?: string; source?: 'user' | 'project' | 'plugin' | 'builtin'; path: string; content?: string; kind?: 'prompt' | 'action'};
export function fromServer(list: ServerCommand[] | null | undefined): SlashItem[] {
  const seen = new Set<string>();
  return (Array.isArray(list) ? list : []).filter(item => item?.name && (item.path || (item.source === 'builtin' && item.kind === 'prompt' && item.content)) && !seen.has(item.name) && !!seen.add(item.name)).map(item => item.source === 'builtin' ? ({
    id: `s:${item.name}`, name: item.name, hint: item.description?.trim() || 'Команда Gora', action: 'prompt' as const, own: false, argument: item.name === 'review', prompt: item.content,
  }) : ({
    id: `c:${item.path}`, name: item.name, hint: item.description?.trim() || (item.source === 'project' ? 'Команда проекта' : 'Своя команда'),
    action: 'file' as const, own: true, argument: !!item.argumentHint?.trim() || /\$ARGUMENTS/u.test(item.content ?? ''), path: item.path, content: item.content,
  }));
}
/** The phone's commands and the server's together: a server command with the name of a phone one is dropped (the phone's wins). */
export function allCommands(server: SlashItem[], opts: {withOwn: boolean; /** the chat has a mode (Агент | План); without one /plan and /agent do nothing visible */ withModes?: boolean}): SlashItem[] {
  const phone = new Set(BUILTIN_COMMANDS.map(item => item.name));
  const builtin = BUILTIN_COMMANDS.filter(item => opts.withModes !== false || (item.action !== 'plan' && item.action !== 'agent'));
  const fromDesktop = server.filter(item => !item.own && !phone.has(item.name));
  const own = opts.withOwn ? server.filter(item => item.own && !phone.has(item.name)) : [];
  const names = new Set([...builtin, ...fromDesktop, ...own].map(item => item.name));
  return [...builtin, ...fromDesktop, ...own, ...DESKTOP_FALLBACK.filter(item => !names.has(item.name))];
}

/** Where the popup is open: the last «/word» of the text when the «/» is first or follows a space or a line break; `query` is the word after it. */
export function slashQuery(text: string): {query: string; start: number} | null {
  const match = /(^|\s)\/([^\s/]*)$/u.exec(text);
  return match ? {query: match[2], start: text.length - match[2].length - 1} : null;
}
/** Commands that match what is typed: names that start with it first, then names and hints that contain it. */
export function filterCommands(items: SlashItem[], query: string): SlashItem[] {
  const needle = query.trim().toLocaleLowerCase('ru-RU');
  if (!needle) return items;
  const starts = items.filter(item => item.name.toLocaleLowerCase('ru-RU').startsWith(needle));
  const rest = items.filter(item => !starts.includes(item) && (item.name.toLocaleLowerCase('ru-RU').includes(needle) || item.hint.toLocaleLowerCase('ru-RU').includes(needle)));
  return [...starts, ...rest];
}
/** The popup shows this many rows and scrolls. */
export const POPUP_ROWS = 5;
/** Slash commands are off for a task (its follow-ups go through the server), a helper and a document, and for a reader. */
export const slashAvailable = (kind: ConversationKind, writable: boolean, sendOverride: boolean) => writable && !sendOverride && (kind === 'hub' || kind === 'free' || kind === 'project');

export type SlashRpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
const rpc: SlashRpc = (path, input, mutation) => call(path, input, mutation);
export type ListResult = {ok: true; items: SlashItem[]} | {ok: false; missing: boolean};
export async function loadServerCommands(projectPath: string | null | undefined, run: SlashRpc = rpc): Promise<ListResult> {
  const result = await callOptional(run, 'commands.list', {includeBuiltin: true, ...(projectPath ? {projectPath} : {})}, false);
  return result.ok ? {ok: true, items: fromServer(result.value as ServerCommand[])} : {ok: false, missing: result.missing};
}
/** The text of a file command with `$ARGUMENTS` replaced (or the arguments appended); null when it cannot be read. */
export async function commandText(item: SlashItem, args: string, projectPath: string | null | undefined, run: SlashRpc = rpc): Promise<string | null> {
  let body: string | null = null;
  if (item.path) {
    const got = await callOptional(run, 'commands.getContent', {path: item.path, ...(projectPath ? {projectPath} : {})}, false);
    body = got.ok ? (got.value as {content?: string} | null)?.content ?? null : null;
  }
  body ??= item.content ?? item.prompt ?? null;
  if (body === null) return null;
  const rest = args.trim();
  return /\$ARGUMENTS/u.test(body) ? body.replace(/\$ARGUMENTS/gu, rest) : rest ? `${body}\n\n${rest}` : body;
}
/** «/review fix the login» → the command named `review` and its arguments; null when the text is not a command of the list. */
export function parseTyped(text: string, items: SlashItem[]): {item: SlashItem; args: string} | null {
  const match = /^\s*\/([^\s/]+)(?:\s+([\s\S]*))?$/u.exec(text);
  if (!match) return null;
  const item = items.find(entry => entry.name === match[1]);
  return item ? {item, args: match[2] ?? ''} : null;
}
export const NO_COMMAND = 'Нет такой команды';
export const LIST_FAILED = 'Список команд не загрузился';
