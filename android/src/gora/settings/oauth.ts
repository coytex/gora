import {errorCode} from '../../native';
import type {McpCredentialTarget, McpOAuthFlow} from '../contracts';

/**
 * C28 «Вход OAuth для MCP»: the server fixes the return address to `http://127.0.0.1:21321/callback`. On the phone the browser comes
 * back to a one-shot loopback receiver (N2) that lives only while the sheet is open; without it (port taken, an older app) the owner
 * pastes the address from the browser's bar and the phone reads `code` and `state` from it. One run = one flow, five minutes at most.
 */
export const CALLBACK_PORT = 21321;
export const CALLBACK_PATH = '/callback';
export const OAUTH_TIMEOUT_MS = 5 * 60_000;
export const FLOW_POLL_MS = 1000;
export const NOT_A_RETURN = 'Это не адрес возврата входа';

export type Returned = {kind: 'ok'; code: string; state: string} | {kind: 'denied'; error: string; state: string | null} | {kind: 'bad'};
/** Reads the pasted address; only the loopback return of this flow's shape counts (host 127.0.0.1 or localhost, port 21321, /callback). */
export function parseReturnUrl(text: string): Returned {
  const match = /^(?:https?:\/\/)?(127\.0\.0\.1|localhost)(?::(\d+))?(\/[^?#\s]*)?\?([^#\s]*)/i.exec(text.trim());
  if (!match) return {kind: 'bad'};
  const port = match[2] ? Number(match[2]) : 80;
  if (port !== CALLBACK_PORT || (match[3] ?? '') !== CALLBACK_PATH) return {kind: 'bad'};
  const query = new Map<string, string>();
  for (const pair of match[4].split('&')) {
    const at = pair.indexOf('=');
    if (at < 0) continue;
    try {query.set(decodeURIComponent(pair.slice(0, at)), decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' ')));} catch {/* a broken escape is ignored */}
  }
  const code = query.get('code'), state = query.get('state'), error = query.get('error');
  if (error) return {kind: 'denied', error, state: state ?? null};
  return code && state ? {kind: 'ok', code, state} : {kind: 'bad'};
}
/** Only https links are opened; the host is shown under the button. */
export const safeAuthUrl = (url: string | undefined) => {const match = url ? /^https:\/\/([^/\s?#:]+)(?::\d+)?(?:[/?#]\S*)?$/i.exec(url.trim()) : null; return match ? {url: url!.trim(), host: match[1].toLowerCase()} : null;};
/** A refusal in the browser in words (the code of the provider is shown only as a hint). */
export const deniedText = (error: string) => /access_denied/i.test(error) ? 'Вход отклонён в браузере' : `Вход не завершён: ${error.slice(0, 120)}`;

export type OAuthPhase = 'preparing' | 'waiting' | 'success' | 'error' | 'cancelled';
export type OAuthSnapshot = {phase: OAuthPhase; error: string; host: string | null; /** the receiver is up (no paste needed, though it does no harm) */ listening: boolean; portBusy: boolean};
export type OAuthInput = {serverName: string; projectPath: string; credential?: McpCredentialTarget};
export interface OAuthDeps {
  begin(input: OAuthInput): Promise<{success: true; authUrl: string; state: string} | {success: false; error: string}>;
  complete(code: string, state: string): Promise<{accepted: boolean}>;
  flow(state: string): Promise<McpOAuthFlow>;
  listen: {start(): Promise<boolean>; wait(timeoutMs: number): Promise<{code: string | null; state: string | null; error: string | null} | null>; stop(): void};
  open(url: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
}
/** One sign-in. `onChange` gets every snapshot; `cancel` ends everything and closes the receiver. */
export class McpOAuthRun {
  private snap: OAuthSnapshot = {phase: 'preparing', error: '', host: null, listening: false, portBusy: false};
  private state = '';
  private over = false;
  /** the link of the sign-in page (https only), for «Открыть страницу входа» to open again */
  openUrl: string | null = null;
  constructor(private readonly deps: OAuthDeps, private readonly input: OAuthInput, private readonly onChange: (snapshot: OAuthSnapshot) => void) {}
  get snapshot() {return this.snap;}
  private set(patch: Partial<OAuthSnapshot>) {if (this.over && patch.phase !== 'cancelled') return; this.snap = {...this.snap, ...patch}; this.onChange(this.snap);}
  private finish(patch: Partial<OAuthSnapshot>) {this.set(patch); this.over = true; this.deps.listen.stop();}
  cancel() {if (this.over) return; this.over = true; this.deps.listen.stop(); this.snap = {...this.snap, phase: 'cancelled'}; this.onChange(this.snap);}

  async start(): Promise<void> {
    const started = this.deps.now();
    let begun;
    try {begun = await this.deps.begin(this.input);} catch (error) {this.finish({phase: 'error', error: errorCode(error) === 'DEVICE_ROLE_FORBIDDEN' ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : 'Не удалось начать вход. Проверьте связь и попробуйте снова'}); return;}
    if (this.over) return;
    if (!begun.success) {this.finish({phase: 'error', error: begun.error || 'Сервер не смог начать вход'}); return;}
    const link = safeAuthUrl(begun.authUrl);
    if (!link) {this.finish({phase: 'error', error: 'Сервер дал небезопасную ссылку: вход остановлен'}); return;}
    this.state = begun.state; this.openUrl = link.url;
    let listening = false, portBusy = false;
    try {listening = await this.deps.listen.start();} catch (error) {portBusy = errorCode(error) === 'PORT_BUSY';}
    if (this.over) {this.deps.listen.stop(); return;}
    this.set({phase: 'waiting', host: link.host, listening, portBusy});
    try {await this.deps.open(link.url);} catch {this.finish({phase: 'error', error: 'Не удалось открыть браузер'}); return;}
    const deadline = started + OAUTH_TIMEOUT_MS;
    void Promise.all([this.pollFlow(deadline), listening ? this.receive(deadline) : Promise.resolve()]);
  }
  private async receive(deadline: number) {
    while (!this.over && this.deps.now() < deadline) {
      let answer;
      try {answer = await this.deps.listen.wait(Math.max(1000, deadline - this.deps.now()));} catch {return;}
      if (this.over) return;
      if (!answer) return;
      if (answer.error) {this.finish({phase: 'error', error: deniedText(answer.error)}); return;}
      if (answer.code && answer.state === this.state) {await this.send(answer.code, answer.state); return;}
    }
  }
  private async send(code: string, state: string) {
    try {
      const result = await this.deps.complete(code, state);
      if (!result.accepted && !this.over) this.finish({phase: 'error', error: 'Сервер не ждёт этот вход: возможно, он уже завершён. Попробуйте снова'});
    } catch {if (!this.over) this.finish({phase: 'error', error: 'Не удалось передать ответ серверу. Попробуйте снова'});}
  }
  private async pollFlow(deadline: number) {
    let unknown = 0;
    while (!this.over) {
      await this.deps.sleep(FLOW_POLL_MS);
      if (this.over) return;
      if (this.deps.now() >= deadline) {this.finish({phase: 'error', error: 'Время ожидания вышло (5 минут). Попробуйте снова'}); return;}
      try {
        const flow = await this.deps.flow(this.state);
        if (this.over) return;
        if (flow.status === 'success') {this.finish({phase: 'success', error: ''}); return;}
        if (flow.status === 'error') {this.finish({phase: 'error', error: flow.error || 'Сервер отклонил вход'}); return;}
        unknown = flow.status === 'unknown' ? unknown + 1 : 0;
        if (unknown >= 5) {this.finish({phase: 'error', error: 'Сервер потерял этот вход. Попробуйте снова'}); return;}
      } catch {/* the link is down for a moment: keep waiting until the deadline */}
    }
  }
  /** The pasted return address: `null` when taken, otherwise the red line to show. */
  async submitPasted(text: string): Promise<string | null> {
    const returned = parseReturnUrl(text);
    if (returned.kind === 'bad' || (returned.state !== null && returned.state !== this.state) || !this.state) return NOT_A_RETURN;
    if (returned.kind === 'denied') {this.finish({phase: 'error', error: deniedText(returned.error)}); return null;}
    await this.send(returned.code, returned.state);
    return null;
  }
}
