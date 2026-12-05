import {call, errorCode, failureText, rpcPath, serverMessage} from '../native';

/**
 * 2.0.0-beta.38 «Новый проект» (server new-projects: projects.createNew / createStatus / newProjectTarget / missingPaths).
 * An empty project usually finishes inside `createNew`'s wait; a git clone answers `running` and is polled about once a second
 * until `done`. Validation errors (empty or bad name, folder exists, bad address) come back at once as Russian server messages.
 */
export type CreateSource = {kind: 'empty'} | {kind: 'git'; url: string};
export type CreateStage = 'preparing' | 'cloning' | 'extracting' | 'registering';
export type CreateRunning = {opId: string; status: 'running'; stage: CreateStage; message: string; percent: number | null};
export type CreateDone = {opId: string; status: 'done'; project: {id: string; name: string; path: string}; path: string; folderName: string};
export type CreateStatus = CreateRunning | CreateDone;
export type ProjectTarget = {folderName: string | null; path: string | null; rootLabel: string; exists: boolean; error: string | null};

type Rpc = (procedure: string, input: unknown, mutation?: boolean) => Promise<unknown>;
const defaultRpc: Rpc = (procedure, input, mutation) => call(procedure, input, mutation);
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The wait the server holds `createNew` before answering `running` (ms). */
export const CREATE_WAIT_MS = 8000;
/** The server's clone timeout is 15 min; the phone gives up polling a little later and says the project will still appear. */
export const POLL_LIMIT_MS = 17 * 60_000;

export class StillRunning extends Error {constructor(readonly last: CreateRunning) {super('Проект ещё создаётся на сервере — он появится в списке, когда будет готов.');}}

/**
 * Starts the creation and resolves with the finished project. `onProgress` gets every `running` status; `cancelled()` stops the
 * polling (the server keeps working). A failure later is thrown by `createStatus` as a Russian error.
 */
export async function createProject(input: {name?: string; source: CreateSource}, options: {onProgress?: (status: CreateRunning) => void; cancelled?: () => boolean; rpc?: Rpc; wait?: (ms: number) => Promise<void>; now?: () => number} = {}): Promise<CreateDone> {
  const rpc = options.rpc ?? defaultRpc, wait = options.wait ?? sleep, now = options.now ?? Date.now;
  const name = input.name?.trim();
  const source = input.source.kind === 'git' ? {kind: 'git' as const, url: input.source.url.trim()} : input.source;
  let status = await rpc('projects.createNew', {...(name ? {name} : {}), source, waitMs: CREATE_WAIT_MS}, true) as CreateStatus;
  const started = now();
  while (status.status === 'running') {
    options.onProgress?.(status);
    if (options.cancelled?.()) throw new StillRunning(status);
    if (now() - started > POLL_LIMIT_MS) throw new StillRunning(status);
    await wait(1000);
    if (options.cancelled?.()) throw new StillRunning(status);
    status = await rpc('projects.createStatus', {opId: status.opId}) as CreateStatus;
  }
  return status;
}

/** What `createNew` would make of the name (folder, taken or not); null on an older server. */
export async function projectTarget(name: string, rpc: Rpc = defaultRpc): Promise<ProjectTarget | null> {
  try {return await rpc('projects.newProjectTarget', {name}) as ProjectTarget;} catch {return null;}
}
export const MISSING_PATHS = rpcPath('projects.missingPaths');

/** The folder a clone gets when no name is given: the address's last part without `.git` (a placeholder only; the server decides). */
export function repoName(url: string): string {
  const clean = url.trim().replace(/[?#].*$/u, '').replace(/\/+$/u, '').replace(/\.git$/iu, '');
  const last = clean.split(/[/:]/u).filter(Boolean).pop() ?? '';
  return /^[\w.\-а-яё ]+$/iu.test(last) ? last : '';
}
/** https://…, ssh://…, git@host:owner/repo(.git), or GitHub's short owner/repo — the forms the server takes. */
export function looksLikeGitUrl(url: string): boolean {
  const text = url.trim();
  return /^(https?|ssh|git):\/\/[^\s/]+\/\S+$/iu.test(text) || /^[\w.-]+@[\w.-]+:[\w./-]+$/u.test(text) || /^[\w.-]+\/[\w.-]+$/u.test(text);
}
const STAGES: Record<CreateStage, string> = {preparing: 'Готовлю папку', cloning: 'Клонирую репозиторий', extracting: 'Распаковываю', registering: 'Добавляю проект'};
/** The progress line: the server's Russian message, else the stage name, with the percent when known. */
export function progressText(status: CreateRunning): string {
  const text = status.message?.trim() || STAGES[status.stage] || 'Создаю проект';
  return status.percent != null ? `${text} · ${Math.round(status.percent)} %` : text;
}
/** Error text for the sheet: the server's message when it sent one, a hint for an older server, else the generic one. */
export function createFailureText(failure: unknown): string {
  if (serverMessage(failure)) return serverMessage(failure)!;
  const code = errorCode(failure);
  if (code === 'HTTP_404' || code === 'ITEM_NOT_FOUND') return 'Сервер ещё не умеет создавать проекты — обновите Gora на сервере.';
  return failureText(failure);
}
/** A clone that failed for lack of rights (a private repository, a missing key): the sheet then says «Нужен доступ к репозиторию» and points to the server's keys. */
export function repoAccessProblem(failure: unknown): boolean {
  const text = `${(failure as {message?: unknown} | null)?.message ?? ''} ${(failure as {code?: unknown} | null)?.code ?? ''}`;
  return /доступ|authentication failed|permission denied|could not read username|access denied|repository not found|HTTP_40[13]/i.test(text);
}
