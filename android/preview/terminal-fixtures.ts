import {ApiError} from '../src/gora/contracts/errors';

/**
 * Fixtures of «Терминал» (B23): the screen id (`?screen=term-*`) says which case is asked for. The server side is made up: a shell with colours, a
 * history that scrolls, and an echo of what is typed. Fictional data.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
const params = new URLSearchParams(globalThis.location?.search ?? '');
const screenId = params.get('screen') || 'home';
const is = (re: RegExp) => re.test(screenId);
export const TX = {
  hold: is(/^term-connecting/), ended: is(/^term-ended/), none: is(/^term-none/), error: is(/^term-error/), old: is(/^term-old/), offline: is(/^term-offline/), noaccess: is(/^term-noaccess/),
  /** the phone's role may read the terminal but not write (and `term-noaccess` is refused the stream by the server that changed its mind) */
  read: is(/^term-(readonly|none|noaccess|menu-readonly)/),
};

const ESC = '\x1b[';
const prompt = `${ESC}1;32mdemo@gora${ESC}0m:${ESC}1;34m~/site${ESC}0m$ `;
const swatch = (from: number) => Array.from({length: 8}, (_v, n) => `${ESC}${from + n}m██${ESC}0m`).join(' ');
const history = (): string => {
  const lines = [
    `${prompt}git status`, `On branch ${ESC}1mfeature/changes${ESC}0m`, 'Changes not staged for commit:', `\t${ESC}31mmodified:   src/screens/ProjectScreen.tsx${ESC}0m`, `\t${ESC}31mmodified:   src/gora/project-hub.ts${ESC}0m`,
    'Untracked files:', `\t${ESC}31msrc/gora/terminal.ts${ESC}0m`, '', `${prompt}ls`, `${ESC}1;34msrc${ESC}0m  ${ESC}1;34massets${ESC}0m  ${ESC}1;34mdocs${ESC}0m  package.json  README.md`, '',
    `${prompt}npm run dev`, '', '> site@1.0.0 dev', '> vite', '', `  ${ESC}32m➜${ESC}0m  ${ESC}1mLocal${ESC}0m:   ${ESC}36mhttp://localhost:5173/${ESC}0m`, `  ${ESC}2m➜  Network: use --host to expose${ESC}0m`, '',
    ...Array.from({length: 24}, (_v, n) => `${ESC}2m[${String(10 + n).padStart(2, '0')}:41]${ESC}0m hmr update /src/App.tsx ${n % 5 === 0 ? `${ESC}33m(slow)${ESC}0m` : ''}`),
    `${ESC}33mwarning${ESC}0m  Unused variable 'draft' in src/App.tsx:41`, `${ESC}31merror${ESC}0m    Cannot find module './missing' ${ESC}1m(src/index.ts:3)${ESC}0m`, '',
    swatch(30), swatch(90), '',
  ];
  return lines.join('\r\n') + `\r\n${prompt}`;
};
const SCROLLBACK = history();
let written = SCROLLBACK.length;
const sinks = new Set<(data: unknown) => void>();
let attaches = 0;

/** What the stream plays after the phone subscribed: `at` is the delay in ms. */
export function terminalStream(): {refuse: ApiError | null; events: Array<{at: number; data?: unknown; close?: string}>} {
  if (TX.noaccess) return {refuse: new ApiError('DEVICE_ROLE_FORBIDDEN', 'terminal.stream', 'area=terminal;reason=access;role=custom'), events: []};
  if (TX.none) return {refuse: null, events: [{at: 0, data: {type: 'gone'}}]};
  const events: Array<{at: number; data?: unknown; close?: string}> = [];
  if (TX.read) events.push({at: 120, data: {type: 'data', data: history(), end: written}});
  if (TX.ended) events.push({at: 900, data: {type: 'exit', exitCode: 0}});
  if (TX.offline) events.push({at: 900, close: 'STREAM_CLOSED'});
  return {refuse: null, events};
}
/** The preview bridge registers the subscription here so what is typed comes back as output. */
export function registerTerminalSink(emit: (data: unknown) => void): () => void {sinks.add(emit); return () => {sinks.delete(emit);};}
const echo = (data: string) => {
  const text = data.replace(/\r/g, '\r\n').replace(/\x7f/g, '\b \b').replace(/\x03/g, '^C\r\n' + prompt).replace(/\x1b\[[A-D]|\x1b/g, '');
  const reply = /\r/.test(data) ? text + prompt : text;
  written += reply.length;
  setTimeout(() => sinks.forEach(emit => emit({type: 'data', data: reply, end: written})), 30);
};

export function terminalHandlers(): Record<string, (i: Row) => unknown> {
  return {
    'terminal.listSessionsByScopeKey': () => (TX.none ? [] : [{paneId: 'mobile:p1', cwd: '/srv/files/workspaces/app', lastActive: Date.now() - 120000}]),
    'terminal.getWorkspaceCwd': () => null,
    'terminal.createOrAttach': () => {
      if (TX.old) throw new ApiError('PROCEDURE_MISSING', 'terminal.createOrAttach');
      if (TX.error) throw new ApiError('RPC_ERROR', 'terminal.createOrAttach');
      attaches += 1;
      if (TX.offline && attaches > 1) throw new ApiError('NETWORK_UNCERTAIN', 'terminal.createOrAttach');
      return {paneId: 'mobile:p1', isNew: false, scrollback: SCROLLBACK, offset: SCROLLBACK.length};
    },
    'terminal.write': (i) => {echo(String(i.data ?? '')); return null;},
    'terminal.resize': () => null, 'terminal.signal': () => {echo('\x03'); return null;}, 'terminal.kill': () => null, 'terminal.clearScrollback': () => null, 'terminal.ack': () => null,
  };
}
