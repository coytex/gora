import type {InstallRecipe, LoginSessionView, ProviderOverview} from '../contracts';
import {rpc} from './rpc';

/**
 * C16 «Вход»: a sign-in or an install runs on the server in a hidden terminal; the phone shows what the owner has to do (open a link,
 * type a code) and polls the session. The session view carries no credential; the link is opened by the phone itself, and only an
 * https link from the session is ever opened.
 */
export type LoginTarget = {id: string; providerKey: string; /** «Claude» */ name: string; title: string; successText: string; kind: 'login' | 'install'; start: () => Promise<LoginSessionView>};

export const loginTargets = {
  claude: (): LoginTarget => ({id: 'claude', providerKey: 'claude', name: 'Claude', title: 'Вход в Claude', successText: 'Claude подключён', kind: 'login', start: () => rpc('providerConnect.startClaudeLogin', {})}),
  codex: (): LoginTarget => ({id: 'codex', providerKey: 'codex', name: 'Codex', title: 'Вход в Codex', successText: 'Codex подключён', kind: 'login', start: () => rpc('providerConnect.startCodexDeviceLogin', {})}),
  kimi: (): LoginTarget => ({id: 'kimi', providerKey: 'kimi', name: 'Kimi', title: 'Вход в Kimi', successText: 'Kimi подключён', kind: 'login', start: () => rpc('providerConnect.startKimiLogin', {})}),
  install: (target: string, recipeId: string, name: string): LoginTarget => ({id: `install:${target}`, providerKey: target, name, title: `Установка ${name}`, successText: `${name} установлен на сервере`, kind: 'install', start: () => rpc('providerConnect.startInstall', {target, recipeId})}),
  agent: (agent: string, methodId: string, name: string): LoginTarget => ({id: `agent:${agent}`, providerKey: agent, name, title: `Вход в ${name}`, successText: `${name} подключён`, kind: 'login', start: () => rpc('providerConnect.startAgentTerminalLogin', {agent, methodId})}),
};
/** The first install recipe the server offers for a provider (the owner picks nothing: the server lists them in its order of preference). */
export const firstRecipe = (recipes: InstallRecipe[] | undefined) => recipes?.[0] ?? null;
export const installTarget = (provider: 'kimi' | 'cursor', overview: ProviderOverview | null | undefined): LoginTarget | null => {
  const recipe = firstRecipe(overview?.[provider]?.installRecipes);
  return recipe ? loginTargets.install(provider, recipe.id, provider === 'kimi' ? 'Kimi' : 'Cursor') : null;
};

export const POLL_MS = 1500;
export const DONE_CLOSE_MS = 1200;
export const finished = (session: Pick<LoginSessionView, 'state'> | null | undefined) => !!session && session.state !== 'running';

/** The first https link of the session and its host (shown under the button); a link of another scheme is never offered. */
export function authLink(urls: string[] | undefined): {url: string; host: string} | null {
  for (const url of urls ?? []) {
    const match = /^https:\/\/([^/\s?#:]+)(?::\d+)?(?:[/?#]\S*)?$/i.exec(url.trim());
    if (match) return {url: url.trim(), host: match[1].toLowerCase()};
  }
  return null;
}
// eslint-disable-next-line no-control-regex
export const stripAnsi = (text: string) => text.replace(/\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, '').replace(/\r/g, '');
/** The last lines of the output without escape codes («Показать вывод»). */
export function tailLines(output: string | undefined, count = 12): string {
  const lines = stripAnsi(output ?? '').split('\n').map(line => line.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.slice(-count).join('\n');
}
/** The device code in groups so that it wraps at a dash at a large font: «ABCD-1234». */
export const codeGroups = (code: string) => code.trim().split(/(?<=-)/);
/** Claude shows a code to bring back after the browser; Codex and the installers do not take input. */
export const takesCode = (session: LoginSessionView | null) => !!session && session.state === 'running' && !session.deviceCode && /claude/i.test(`${session.kind} ${session.providerKey}`);
/** The text a session added after `before` says the code was not accepted. */
export const codeRejected = (before: string, after: string) => after.length > before.length && /invalid|incorrect|wrong|expired|неверн|не подошёл|недействител/i.test(after.slice(Math.max(0, before.length - 20)));
export const failureLine = (session: LoginSessionView | null) => {
  const text = (session?.error ?? '').split('\n')[0].trim();
  return session?.state === 'cancelled' ? 'Вход отменён' : text ? text.slice(0, 200) : 'Не удалось завершить';
};
/** A session of the provider that is still running: the row «Идёт вход… Продолжить» of C15. */
export const resumable = (session: LoginSessionView | null | undefined) => !!session && session.state === 'running';
/** The sheet for a session that is already running on the server (the provider's page offers it): its own title, no new session. */
export function loginForProvider(provider: string, session: LoginSessionView): LoginTarget {
  const name = ({claude: 'Claude', codex: 'Codex', kimi: 'Kimi', cursor: 'Cursor'} as Record<string, string>)[provider] ?? session.title;
  const install = /install/i.test(session.kind);
  return {id: `resume:${session.id}`, providerKey: provider, name, title: install ? `Установка ${name}` : `Вход в ${name}`, successText: install ? `${name} установлен на сервере` : `${name} подключён`, kind: install ? 'install' : 'login', start: async () => session};
}
