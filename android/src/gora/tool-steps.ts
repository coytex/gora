import type {MessageDetail} from './contracts';
import {t} from '../ai-text';
import {plural} from '../format';

/**
 * The agent action log: one chat answer's tool calls as typed steps (what the phone shows in ToolStep.tsx).
 * The native owner ships each tool as `{label, state, part, parent, text:"Вход: …\nРезультат: …\nОшибка: …"}` (MessageDetails.kt);
 * Nesting: the server (94c9102) stores a subagent tool's parent as `parentToolCallId` on the stored part, and in `providerMetadata.custom.parentToolCallId` on a live
 * `tool-input-available` chunk (MessageDetails.kt reads both; also `parentToolUseId`, `parent_tool_use_id`). Older data has none, so those steps stay flat.
 * everything here is a pure function of that, so it is unit-tested without a screen.
 */
export type ToolKind = 'shell' | 'read' | 'edit' | 'search' | 'web' | 'agent' | 'todo' | 'question' | 'plan' | 'image' | 'other';
export type StepStatus = 'running' | 'done' | 'error' | 'interrupted';
export type TodoItem = {text: string; status: 'pending' | 'in_progress' | 'completed'};
export type QuestionOption = {label: string; description?: string};
export type QuestionItem = {question: string; header?: string; options: QuestionOption[]; multi: boolean};
/** CONTRACT C1: a field the server cut (compact history) — the head is all the phone has until it fetches the part. */
export type Truncation = {__goraTruncated: true; bytes: number; head: string};
export const isTruncation = (value: unknown): value is Truncation => !!value && typeof value === 'object' && (value as {__goraTruncated?: unknown}).__goraTruncated === true;

export type ToolStep = {
  id: string; name: string; label: string; brief?: string; ok?: boolean; scope?: string;
  /** Position among this answer's tool calls. */
  index: number; kind: ToolKind; status: StepStatus; state: string;
  input: unknown; output: unknown; error: string | null;
  /** Part index inside its message (for `chats.getSubChatToolPart`), -1 while streaming. */
  part: number;
  /** Tool call id of the subagent step this one ran under. */
  parent?: string;
  /** The native cap cut this value (`[детали ограничены]`). */
  capped?: boolean;
  todos?: TodoItem[]; questions?: QuestionItem[]; plan?: string;
};

const TOOL_NAMES: Record<string, string> = {
  device_action: 'Действие на телефоне', bash: 'Команда', read: 'Чтение файла', edit: 'Правка файла', multiedit: 'Правка файла', write: 'Запись файла', notebookedit: 'Правка блокнота',
  grep: 'Поиск по коду', glob: 'Поиск файлов', ls: 'Список файлов', websearch: 'Поиск в интернете', webfetch: 'Открытие страницы', task: 'Подзадача', agent: 'Подзадача',
  todowrite: 'План работы', show_image: 'Изображение', send_file: 'Отправка файла', screenshot: 'Снимок экрана', exec_command: 'Команда', apply_patch: 'Правка файлов', shell: 'Команда',
  // Kimi / Codex names
  editing: 'Правка файла', reading: 'Чтение файла', running: 'Команда', fetchurl: 'Открытие страницы', todolist: 'План работы', readmediafile: 'Чтение файла', toolsearch: 'Поиск инструмента',
  readfile: 'Чтение файла', writefile: 'Запись файла', strreplacefile: 'Правка файла', settodolist: 'План работы', askuserquestion: 'Вопрос', exitplanmode: 'План', skill: 'Навык', killshell: 'Остановка команды', bashoutput: 'Вывод команды',
};
const baseName = (name: string) => name.split('__').pop() || name;
const key = (name: string) => baseName(name).toLowerCase().replace(/[\s-]+/gu, '_');
/** "mcp__gora__show_image" → "Изображение"; unknown names are shown with underscores turned into spaces. */
export function toolTitle(name: string): string {
  const base = baseName(name), k = key(name);
  return TOOL_NAMES[k] ?? TOOL_NAMES[k.replace(/_/gu, '')] ?? base.replace(/[_-]+/gu, ' ').replace(/^./u, c => c.toUpperCase());
}

const KINDS: [ToolKind, RegExp][] = [
  ['question', /^(askuserquestion|ask_user_question|request_user_input)$/u],
  ['plan', /^(exitplanmode|exit_plan_mode)$/u],
  ['todo', /^(todowrite|todo_write|todolist|todo_list|update_plan|settodolist|set_todo_list)$/u],
  ['agent', /^(task|agent|subagent|spawn_agent)$/u],
  ['shell', /^(bash|exec_command|shell|running|run|execute|local_shell|bashoutput|bash_output|killshell|kill_shell)$/u],
  ['edit', /^(edit|multiedit|multi_edit|write|notebookedit|notebook_edit|apply_patch|editing|writing|str_replace|str_replace_editor|create_file|writefile|write_file|strreplacefile|str_replace_file)$/u],
  ['read', /^(read|reading|readfile|readmediafile|read_media_file|read_file|view|ls|list|list_files|listdir)$/u],
  ['search', /^(grep|glob|search|find|toolsearch|tool_search|skill)$/u],
  ['web', /^(websearch|web_search|webfetch|web_fetch|fetchurl|fetch_url|fetch)$/u],
  ['image', /^(show_image|view_image|send_file|screenshot)$/u],
];
export function toolKind(name: string): ToolKind {
  const k = key(name);
  return KINDS.find(([, pattern]) => pattern.test(k))?.[0] ?? 'other';
}
/** Steps that only look at things; consecutive ones fold into one «Изучено …» row. */
export const READ_ONLY: ReadonlySet<ToolKind> = new Set<ToolKind>(['read', 'search', 'web']);

const asObject = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asString = (value: unknown): string => typeof value === 'string' ? value : '';
const pretty = (value: unknown): string => {
  if (typeof value === 'string') return value;
  try {return JSON.stringify(value, null, 2) ?? '';} catch {return String(value);}
};

// ---------- the flattened detail text ----------
const SECTION = /^(Вход|Результат|Ошибка): ?/u;
const CAP_NOTE = '[детали ограничены]';
function parseValue(raw: string): {value: unknown; capped: boolean} {
  let text = raw, capped = false;
  if (text.endsWith(CAP_NOTE)) {capped = true; text = text.slice(0, -CAP_NOTE.length).replace(/\n$/u, '');}
  text = text.trim();
  try {return {value: JSON.parse(text) as unknown, capped};} catch {return {value: text, capped};}
}
type Parsed = {input?: unknown; output?: unknown; error: string | null; capped: boolean};
// A streaming answer re-reads all its steps on every token: unchanged detail texts are parsed once (results are never mutated).
const parsedCache = new Map<string, Parsed>();
export function parseDetailText(text: string): Parsed {
  const hit = parsedCache.get(text);
  if (hit) return hit;
  const parsed = parseDetailTextUncached(text);
  if (parsedCache.size >= 400) parsedCache.delete(parsedCache.keys().next().value as string);
  parsedCache.set(text, parsed);
  return parsed;
}
/** "Вход: {...}\nРезультат: {...}\nОшибка: ..." → typed parts (JSON values are decoded; broken/cut JSON stays text). */
function parseDetailTextUncached(text: string): Parsed {
  const raw: Record<string, string> = {};
  let current: string | null = null;
  for (const line of text.split('\n')) {
    const match = SECTION.exec(line);
    if (match) {current = match[1]; raw[current] = line.slice(match[0].length);}
    else if (current && !line.startsWith('Ожидается подтверждение')) raw[current] += '\n' + line;
  }
  const input = raw['Вход'] !== undefined ? parseValue(raw['Вход']) : undefined;
  const output = raw['Результат'] !== undefined ? parseValue(raw['Результат']) : undefined;
  const error = raw['Ошибка'] !== undefined ? parseValue(raw['Ошибка']) : undefined;
  return {input: input?.value, output: output?.value, error: error ? pretty(error.value) || 'Ошибка' : null, capped: !!(input?.capped || output?.capped || error?.capped)};
}

// ---------- reading a result ----------
export type OutputText = {text: string; exit?: number; failed: boolean};
/** Any tool result (string, {stdout,stderr}, MCP content blocks, {file:{content}}, …) as the text a person reads. */
export function outputText(output: unknown): OutputText {
  if (output === undefined || output === null) return {text: '', failed: false};
  if (typeof output === 'string') return {text: output, failed: false};
  if (Array.isArray(output)) {
    const blocks = output.map(item => typeof item === 'string' ? item : asString(asObject(item).text) || (asObject(item).type === 'image' ? '[изображение]' : '')).filter(Boolean);
    return {text: blocks.length ? blocks.join('\n') : pretty(output), failed: false};
  }
  const o = asObject(output);
  const exitRaw = o.exitCode ?? o.exit_code ?? asObject(o.metadata).exit_code;
  const exit = typeof exitRaw === 'number' ? exitRaw : undefined;
  const failed = o.is_error === true || o.isError === true || o.success === false || (exit !== undefined && exit !== 0);
  if (typeof o.stdout === 'string' || typeof o.stderr === 'string') {
    const out = asString(o.stdout), err = asString(o.stderr);
    return {text: [out, err].filter(Boolean).join("\n"), exit, failed};
  }
  // Gora's own API-agent tools: Glob answers `{filenames, truncated}`, Write and Edit `{ok, path, bytes|replacements}`.
  if (Array.isArray(o.filenames)) {
    const names = o.filenames.map(String);
    return {text: names.length ? names.join('\n') + (o.truncated === true ? '\n…' : '') : 'Ничего не найдено', exit, failed};
  }
  if (o.ok === true && typeof o.path === 'string') {
    const extra = typeof o.replacements === 'number' ? ` · замен: ${o.replacements}` : typeof o.bytes === 'number' ? ` · ${o.bytes} Б` : '';
    return {text: o.path + extra, exit, failed};
  }
  const file = asObject(o.file);
  if (typeof file.content === 'string') return {text: file.content, exit, failed};
  if (Array.isArray(o.content)) {const inner = outputText(o.content); return {...inner, exit, failed: failed || inner.failed};}
  for (const field of ['output', 'text', 'content', 'result', 'message', 'stdout']) if (typeof o[field] === 'string') return {text: o[field] as string, exit, failed};
  return {text: pretty(output), exit, failed};
}

const clip = (text: string, max = 90) => text.length > max ? text.slice(0, max - 1) + '…' : text;
const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();
export function shortPath(path: string): string {
  const parts = path.replace(/\/+$/u, '').split('/').filter(Boolean);
  return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : path;
}
const commandOf = (v: Record<string, unknown>): string => {
  const raw = v.command ?? v.cmd ?? v.script;
  if (Array.isArray(raw)) {const list = raw.map(String); return list.length >= 3 && /^(ba|z)?sh$/u.test(list[0]) && /^-\w*c$/u.test(list[1]) ? list.slice(2).join(' ') : list.join(' ');}
  return typeof raw === 'string' ? raw : '';
};
const patchFiles = (text: string): string[] => [...text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gmu)].map(match => match[1].trim());
const patchText = (input: unknown): string => typeof input === 'string' ? input : asString(asObject(input).input) || asString(asObject(input).patch) || asString(asObject(input).diff);
const pathOf = (v: Record<string, unknown>) => asString(v.file_path ?? v.filePath ?? v.path ?? v.notebook_path ?? v.file);

const ENVELOPE_ID = ['toolCallId', 'toolCallID', 'tool_call_id', 'toolUseId', 'tool_use_id'];
const decoded = (value: unknown): unknown => {
  if (typeof value !== 'string' || !/^\s*[{[]/u.test(value)) return value;
  try {return JSON.parse(value) as unknown;} catch {return value;}
};
/**
 * Some engines (Kimi) ship a tool call as the engine's own envelope `{toolCallId, toolName: "Running: git status…", args: {command, cwd, timeout}}`.
 * The phone shows what the call did, not the envelope: the input is the args; a command missing from them falls back to the «Running: …» name.
 */
export function unwrapInput(input: unknown): unknown {
  const o = asObject(input);
  if (!ENVELOPE_ID.some(id => id in o)) return input;
  const inner = decoded(o.args ?? o.arguments ?? o.parameters ?? o.input);
  if (inner === undefined) return input;
  const args = asObject(inner);
  const running = /^Running:\s*(.+)$/u.exec(asString(o.toolName))?.[1];
  if (running && args.command === undefined && args.cmd === undefined) return {...args, command: running};
  return inner;
}
/** The same envelope around a result: `{toolCallId, toolName, result|output}` → the result. */
export function unwrapOutput(output: unknown): unknown {
  const o = asObject(output);
  if (!ENVELOPE_ID.some(id => id in o)) return output;
  const inner = o.result ?? o.output ?? o.content;
  return inner === undefined ? output : decoded(inner);
}
const firstLine = (text: string): string => text.split('\n').map(line => line.trim()).find(Boolean) ?? '';
const lastLine = (text: string): string => [...text.split('\n')].reverse().map(line => line.trim()).find(Boolean) ?? '';

/** The most telling input field of a tool call (command, file, pattern, url…), one line. */
export function targetOf(kind: ToolKind, name: string, input: unknown, plan?: string, questions?: QuestionItem[], todos?: TodoItem[]): string | undefined {
  const v = asObject(input);
  let value = '';
  switch (kind) {
    case 'shell': value = asString(v.description) || firstLine(commandOf(v)); break;
    case 'read': value = shortPath(pathOf(v)) || asString(v.pattern); break;
    case 'edit': {const files = pathOf(v) ? [pathOf(v)] : patchFiles(patchText(input)); value = files.length ? shortPath(files[0]) + (files.length > 1 ? ` +${files.length - 1}` : '') : ''; break;}
    case 'search': value = asString(v.pattern ?? v.query ?? v.name ?? v.skill) + (v.path && v.pattern ? ` · ${shortPath(asString(v.path))}` : ''); break;
    case 'web': value = (asString(v.url) || asString(v.query)).replace(/^https?:\/\//u, ''); break;
    case 'agent': value = asString(v.description) || asString(v.prompt) || asString(v.message); break;
    case 'todo': value = todos?.length ? `${todos.filter(item => item.status === 'completed').length}/${todos.length}` : ''; break;
    case 'question': value = questions?.[0]?.question ?? ''; break;
    case 'plan': value = (plan ?? '').split('\n').find(line => line.trim())?.replace(/^#+\s*/u, '') ?? ''; break;
    default: {
      const pick = ['description', 'command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'paths'].map(k => v[k]).find(x => x !== undefined && x !== null && x !== '');
      value = pick === undefined ? (typeof input === 'string' ? input : '') : Array.isArray(pick) ? pick.join(', ') : String(pick);
    }
  }
  const text = oneLine(value);
  return text ? clip(text) : undefined;
}

// ---------- typed items ----------
export function todosOf(input: unknown): TodoItem[] | undefined {
  const raw = asObject(input).todos ?? asObject(input).items ?? asObject(input).plan;
  if (!Array.isArray(raw)) return undefined;
  const items = raw.map((item): TodoItem | null => {
    const o = asObject(item), text = asString(o.content ?? o.text ?? o.title ?? o.step ?? (typeof item === 'string' ? item : ''));
    if (!text) return null;
    const status = asString(o.status).toLowerCase();
    return {text, status: /complete|done/u.test(status) ? 'completed' : /progress|active|running/u.test(status) ? 'in_progress' : 'pending'};
  }).filter((item): item is TodoItem => !!item);
  return items.length ? items : undefined;
}
export function questionsOf(input: unknown): QuestionItem[] | undefined {
  const o = asObject(input);
  const raw = Array.isArray(o.questions) ? o.questions : o.question ? [o] : null;
  if (!raw) return undefined;
  const items = raw.map((item): QuestionItem | null => {
    const q = asObject(item), question = asString(q.question ?? q.text ?? q.prompt);
    if (!question) return null;
    const options = (Array.isArray(q.options) ? q.options : []).map((option): QuestionOption | null => {
      if (typeof option === 'string') return option ? {label: option} : null;
      const p = asObject(option), label = asString(p.label ?? p.title ?? p.value ?? p.text);
      return label ? {label, description: asString(p.description) || undefined} : null;
    }).filter((option): option is QuestionOption => !!option);
    return {question, header: asString(q.header) || undefined, options, multi: q.multiSelect === true || q.multi_select === true || q.multiple === true};
  }).filter((item): item is QuestionItem => !!item);
  return items.length ? items : undefined;
}
export const planOf = (input: unknown): string | undefined => asString(asObject(input).plan ?? asObject(input).text).trim() || undefined;

// ---------- the step list ----------
const failedState = (state: string) => /error|denied|fail/iu.test(state);
const doneState = (state: string) => /output-available|complete|done|result|success|finished/iu.test(state);
// ---------- the ACP library's proxy tool (steps stored before the server unwrapped them) ----------
/** `acp.acp_provider_agent_dynamic_tool`: the ACP library reports every tool an agent runs by itself as this ONE tool (server src/shared/acp-tool-unwrap.ts). */
export const isAcpProxyName = (name: string): boolean => /(^|[.:_])acp_provider_agent_dynamic_tool$/u.test(name.replace(/^tool-/u, ''));
const ACP_NAMES: Record<string, string> = {
  read: 'Read', readfile: 'Read', reading: 'Read', view: 'Read', cat: 'Read', readmanyfiles: 'Read',
  bash: 'Bash', shell: 'Bash', run: 'Bash', running: 'Bash', execute: 'Bash', exec: 'Bash', terminal: 'Bash', runcommand: 'Bash', runshellcommand: 'Bash',
  edit: 'Edit', editing: 'Edit', replace: 'Edit', patch: 'Edit', applypatch: 'Edit', multiedit: 'Edit', strreplace: 'Edit',
  write: 'Write', writefile: 'Write', writing: 'Write', create: 'Write', createfile: 'Write',
  grep: 'Grep', searchtext: 'Grep', searchfilecontent: 'Grep', search: 'Grep', codesearch: 'Grep',
  glob: 'Glob', findfiles: 'Glob', find: 'Glob', ls: 'Glob', list: 'Glob', listdirectory: 'Glob', listfiles: 'Glob',
  webfetch: 'WebFetch', fetch: 'WebFetch', fetchurl: 'WebFetch', websearch: 'WebSearch', googlesearch: 'WebSearch',
  todowrite: 'TodoWrite', todolist: 'TodoWrite', todo: 'TodoWrite', updatetodolist: 'TodoWrite',
};
/** The tool a proxied call's ACP title names («read», «Shell: ls», «ReadFile: a.ts»); a command or a sentence names none. */
export function acpToolFromTitle(title: string): string | null {
  const text = title.trim(), colon = text.indexOf(':'), head = colon > 0 ? text.slice(0, colon) : text;
  if (!/^[A-Za-z][A-Za-z_ ]{0,30}$/u.test(head) || (colon < 0 && head.trim().split(/\s+/u).length > 2)) return null;
  return ACP_NAMES[head.toLowerCase().replace(/[^a-z]/gu, '')] ?? null;
}
/** What a proxied call really is: its tool name, from the title or the shape of its args (`{command}` → Bash, `{pattern}` → Grep, a path → Read); the proxy name when nothing says. */
export function acpProxyName(input: unknown, fallback: string): string {
  const o = asObject(input), args = asObject(decoded(o.args ?? o.arguments)), title = asString(o.toolName);
  const named = acpToolFromTitle(title);
  if (named) return named;
  if (args.command !== undefined || args.cmd !== undefined) return 'Bash';
  if (asString(args.old_string) || asString(args.oldString)) return 'Edit';
  if (typeof args.content === 'string' && pathOf(args)) return 'Write';
  if (asString(args.pattern)) return 'Grep';
  if (asString(args.url)) return 'WebFetch';
  if (pathOf(args)) return 'Read';
  return title && !isCodexLike(title) ? title : fallback;
}
const isCodexLike = (title: string) => /^(MCP|Tool):/u.test(title);

/**
 * Live/persisted tool details → typed steps. `live` = the answer is still being produced: an unfinished tool is «running»;
 * in a finished answer it is «interrupted» (never a green check).
 */
export function stepsOf(details: MessageDetail[], live = false): ToolStep[] {
  return details.filter(detail => detail.kind === 'tool' || detail.kind === 'note').map((detail, index): ToolStep => {
    // A part type this phone does not know (a newer engine): a quiet generic row, never a failure and never a green check.
    if (detail.kind === 'note') return {id: detail.id, name: detail.label, label: detail.label, brief: detail.text ? clip(oneLine(detail.text)) : undefined, index, kind: 'other', status: 'done', state: 'complete', ok: true, scope: 'main',
      input: undefined, output: undefined, error: null, part: typeof detail.part === 'number' ? detail.part : -1};
    const raw = parseDetailText(detail.text);
    // A step stored while the ACP library's proxy tool was still wrapped: named by what it did, as the server names it today.
    const name = isAcpProxyName(detail.label) ? acpProxyName(raw.input, detail.label) : detail.label, kind = toolKind(name);
    const parsed = {...raw, input: unwrapInput(raw.input), output: unwrapOutput(raw.output)};
    const todos = kind === 'todo' ? todosOf(parsed.input) : undefined, questions = kind === 'question' ? questionsOf(parsed.input) : undefined, plan = kind === 'plan' ? planOf(parsed.input) : undefined;
    const out = parsed.output === undefined ? undefined : outputText(parsed.output);
    const hasError = failedState(detail.state) || !!parsed.error || !!out?.failed;
    // Asking a question or proposing a plan is not a failure even if the phone-less run answered it with an error.
    const status: StepStatus = kind === 'question' || kind === 'plan' ? (parsed.output !== undefined || doneState(detail.state) || hasError ? 'done' : live ? 'running' : 'interrupted')
      : hasError ? 'error' : doneState(detail.state) || parsed.output !== undefined ? 'done' : live ? 'running' : 'interrupted';
    const parent = detail.parent || undefined;
    return {id: detail.id, name, label: toolTitle(name), brief: targetOf(kind, name, parsed.input, plan, questions, todos), index, kind, status, state: detail.state,
      ok: status === 'done' ? true : status === 'running' ? undefined : false, scope: parent ? 'sub' : 'main', parent,
      input: parsed.input, output: parsed.output, error: parsed.error, part: typeof detail.part === 'number' ? detail.part : -1, capped: parsed.capped || undefined, todos, questions, plan};
  });
}
export const reasoningOf = (details: MessageDetail[]) => details.filter(detail => detail.kind === 'reasoning').map(detail => detail.text).join('\n\n').trim();

// ---------- what failed / what a group holds ----------
const jsonText = (value: string): string => {const parsed = decoded(value); return typeof parsed === 'string' ? parsed : outputText(parsed).text;};
/** Why a step failed in one short line: its error, else the last line of a failed command's output, plus the exit code. */
export function failureReason(step: ToolStep): string {
  if (step.status === 'interrupted') return t('tool.status.interrupted');
  const out = step.output === undefined || isTruncation(step.output) ? null : outputText(step.output);
  const own = step.error ? firstLine(jsonText(step.error)) : '';
  const tail = out && (out.failed || out.exit) ? lastLine(out.text) : '';
  const exit = out?.exit !== undefined && out.exit !== 0 ? t('tool.exit', {code: out.exit}) : '';
  const reason = clip(own || tail, 120);
  return [reason, exit].filter(Boolean).join(' · ') || t('tool.status.error');
}
/** «Команда · npm test — Код выхода 1»: the first step that failed (or was cut off) and why, for the line under the trail. */
export function failureNote(steps: ToolStep[]): string {
  const bad = steps.find(step => step.status === 'error') ?? steps.find(step => step.status === 'interrupted');
  if (!bad) return '';
  return `${bad.label}${bad.brief ? ` · ${clip(bad.brief, 60)}` : ''} — ${failureReason(bad)}`;
}
/** The first files/targets a folded group holds («a.ts, b.ts и ещё 3») so the collapsed row says what was looked at. */
export function groupBrief(steps: ToolStep[], shown = 3): string {
  const names = steps.map(step => (step.brief ?? '').split('/').pop() || step.label).filter((name, index, all) => all.indexOf(name) === index);
  if (!names.length) return '';
  return names.slice(0, shown).join(', ') + (names.length > shown ? ` и ещё ${names.length - shown}` : '');
}
/** First `max` lines of a long text and how many were left out (the sheet shows the rest on demand, never in a nested scroller). */
export function clipLines(text: string, max: number): {text: string; hidden: number} {
  const all = text.split('\n');
  return all.length > max ? {text: all.slice(0, max).join('\n'), hidden: all.length - max} : {text, hidden: 0};
}
const SERVICE_KEYS = new Set([...ENVELOPE_ID, 'toolName']);
/** Input fields as label/value rows for the sheet of a tool without its own view; service ids and redacted values are left out. */
export function inputFields(input: unknown): {key: string; value: string; long: boolean}[] {
  const o = asObject(input);
  return Object.entries(o).filter(([k, v]) => !SERVICE_KEYS.has(k) && v !== undefined && v !== null && v !== '' && v !== '[скрыто]').map(([key, v]) => {
    const value = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : pretty(v);
    return {key, value, long: value.includes('\n') || value.length > 100};
  });
}

// ---------- grouping ----------
export type LogNode = {kind: 'step'; step: ToolStep; children: ToolStep[]} | {kind: 'group'; key: string; steps: ToolStep[]};
/** Steps shown as rows (todo lists and questions/plans have their own cards). */
export const isRow = (step: ToolStep) => step.kind !== 'todo' && step.kind !== 'question' && step.kind !== 'plan';
/**
 * Rows in order: subagent steps nested under their parent, runs of two or more read-only steps folded into one group
 * (a failed or interrupted step always stays its own row so it can't hide inside a group).
 */
export function buildLog(steps: ToolStep[]): LogNode[] {
  const rows = steps.filter(isRow), ids = new Set(rows.map(step => step.id));
  const children = new Map<string, ToolStep[]>();
  const top: ToolStep[] = [];
  for (const step of rows) {
    if (step.parent && step.parent !== step.id && ids.has(step.parent)) children.set(step.parent, [...(children.get(step.parent) ?? []), step]);
    else top.push(step);
  }
  const nodes: LogNode[] = [];
  let run: ToolStep[] = [];
  const flush = () => {
    if (run.length > 1) nodes.push({kind: 'group', key: `g:${run[0].id}`, steps: run});
    else if (run.length === 1) nodes.push({kind: 'step', step: run[0], children: []});
    run = [];
  };
  for (const step of top) {
    if (READ_ONLY.has(step.kind) && step.status === 'done' && !children.has(step.id)) run.push(step);
    else {flush(); nodes.push({kind: 'step', step, children: children.get(step.id) ?? []});}
  }
  flush();
  return nodes;
}

/** «Изучено 5 файлов · Правок 2 · Команд 3». `short`: only files, edits and commands (what the one-line trail shows). */
export function summaryParts(steps: ToolStep[], short = false): string[] {
  const count = (kinds: ToolKind[]) => steps.filter(step => kinds.includes(step.kind)).length;
  const reads = count(['read']), searches = count(['search']), webs = count(['web']), edits = count(['edit']), commands = count(['shell']), agents = count(['agent']), others = count(['other', 'image']);
  const parts: string[] = [];
  if (reads) parts.push(t(plural(reads, 'tool.sum.read.one', 'tool.sum.read.few', 'tool.sum.read.many') as 'tool.sum.read.one', {count: reads}));
  if (searches) parts.push(t('tool.sum.search', {count: searches}));
  if (webs) parts.push(t('tool.sum.web', {count: webs}));
  if (edits) parts.push(t('tool.sum.edit', {count: edits}));
  if (commands) parts.push(t('tool.sum.shell', {count: commands}));
  if (agents) parts.push(t('tool.sum.agent', {count: agents}));
  if (others) parts.push(t('tool.sum.other', {count: others}));
  if (short) {const main = [parts.find(part => part.startsWith('Изучено')), edits ? t('tool.sum.edit', {count: edits}) : '', commands ? t('tool.sum.shell', {count: commands}) : ''].filter(Boolean) as string[]; if (main.length) return main;}
  return parts;
}

// ---------- diffs ----------
export type DiffLine = {type: 'add' | 'del' | 'ctx' | 'hunk' | 'file'; text: string};
const lines = (text: string) => text.replace(/\r/gu, '').split('\n');
/** Old/new text as a small diff: the common head and tail collapse to up to two context lines each. */
export function diffText(before: string, after: string, context = 2): DiffLine[] {
  const a = before ? lines(before) : [], b = after ? lines(after) : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const out: DiffLine[] = [];
  if (head > context) out.push({type: 'hunk', text: `… ${head - context} ${t('tool.diff.same')}`});
  a.slice(Math.max(0, head - context), head).forEach(text => out.push({type: 'ctx', text}));
  a.slice(head, a.length - tail).forEach(text => out.push({type: 'del', text}));
  b.slice(head, b.length - tail).forEach(text => out.push({type: 'add', text}));
  b.slice(b.length - tail, b.length - tail + context).forEach(text => out.push({type: 'ctx', text}));
  if (tail > context) out.push({type: 'hunk', text: `… ${tail - context} ${t('tool.diff.same')}`});
  return out;
}
/** A patch text (apply_patch envelope or unified diff) as coloured lines. */
export function patchLines(text: string): DiffLine[] {
  return lines(text).filter(line => !/^\*\*\* (Begin|End) Patch/u.test(line)).map((line): DiffLine => {
    if (/^\*\*\* (Update|Add|Delete) File: /u.test(line)) return {type: 'file', text: line.replace(/^\*\*\* /u, '')};
    if (/^(\+\+\+|---) /u.test(line)) return {type: 'file', text: line};
    if (line.startsWith('@@')) return {type: 'hunk', text: line};
    if (line.startsWith('+')) return {type: 'add', text: line.slice(1)};
    if (line.startsWith('-')) return {type: 'del', text: line.slice(1)};
    return {type: 'ctx', text: line.startsWith(' ') ? line.slice(1) : line};
  });
}
/** What an edit-kind call changed, from its input alone; null when the shape is unknown (the raw input is shown then). */
export function diffOf(name: string, input: unknown): DiffLine[] | null {
  if (isTruncation(input)) return null;
  const v = asObject(input), k = key(name), path = pathOf(v);
  const file = (): DiffLine[] => path ? [{type: 'file', text: path}] : [];
  const single = (o: Record<string, unknown>) => {
    const oldText = o.old_string ?? o.oldString ?? o.old_text ?? o.old, newText = o.new_string ?? o.newString ?? o.new_text ?? o.new;
    return typeof newText === 'string' || typeof oldText === 'string' ? diffText(asString(oldText), asString(newText)) : null;
  };
  if (k === 'multiedit' || k === 'multi_edit') {
    const edits = Array.isArray(v.edits) ? v.edits : [];
    const parts = edits.map(edit => single(asObject(edit))).filter((part): part is DiffLine[] => !!part);
    return parts.length ? [...file(), ...parts.flatMap((part, i) => i ? [{type: 'hunk' as const, text: '⋯'}, ...part] : part)] : null;
  }
  if (k === 'write' || k === 'create_file' || k === 'writing') {
    const content = v.content ?? v.text ?? v.file_text;
    return typeof content === 'string' ? [...file(), ...lines(content).map((text): DiffLine => ({type: 'add', text}))] : null;
  }
  if (k === 'notebookedit' || k === 'notebook_edit') return typeof v.new_source === 'string' ? [...file(), ...lines(v.new_source).map((text): DiffLine => ({type: 'add', text}))] : null;
  const patch = patchText(input);
  if (patch && /^(\*\*\*|@@|---|\+\+\+|[+-])/mu.test(patch)) return patchLines(patch);
  const direct = single(v);
  if (direct) return [...file(), ...direct];
  const nested = single(asObject(v.edit));
  return nested ? [...file(), ...nested] : null;
}

// ---------- links ----------
/** http(s) links in a web tool's input and result (WebSearch hits, WebFetch url), de-duplicated. */
export function linksOf(input: unknown, output: unknown): string[] {
  const found: string[] = [];
  const add = (text: string) => {for (const match of text.matchAll(/https?:\/\/[^\s"'<>)\]}]+/gu)) found.push(match[0].replace(/[.,;]+$/u, ''));};
  add(asString(asObject(input).url));
  add(outputText(output).text);
  return [...new Set(found)].slice(0, 30);
}

/** «Загрузить полностью» is offered when a field is a server cut marker and the step knows where it lives. */
export const truncatedField = (step: ToolStep): Truncation | null => isTruncation(step.output) ? step.output : isTruncation(step.input) ? step.input : null;
