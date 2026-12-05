import {ApiError} from '../src/gora/contracts/errors';

/**
 * Fixtures of «Превью» (B05–B10): the runner of the site, its ports, the copies tasks made and the version status. The screen id (`?screen=`)
 * says which case is asked for (`pv-*`). Fictional data; the window itself is a made-up page in an iframe (`preview/preview-site.tsx`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
export function previewCase(screenId: string) {
  const is = (re: RegExp) => re.test(screenId);
  return {
    stopped: is(/^pv-(stopped|run-sheet-stopped)/), untrusted: is(/^pv-untrusted/), starting: is(/^pv-(starting|run-sheet-starting)/), failed: is(/^pv-(failed|run-sheet-failed)/), nosite: is(/^pv-nosite/),
    error: is(/^pv-error/), nostatus: is(/^pv-viewer-nostatus/), noports: is(/^pv-run-sheet-noports/), proxyError: is(/^pv-proxy-error/), problem: is(/^pv-problem/),
    copies: is(/^pv-(version|conflict|maindirty|madeup|rework|reject|accept|diff|copies)/) ? (is(/^pv-copies/) ? 2 : 1) : 0, madeup: is(/^pv-madeup/), working: is(/^pv-version-working/),
    conflict: is(/^pv-conflict/), dirty: is(/^pv-maindirty/), oldServer: is(/^pv-old/), tablet: is(/^pv-tablet/), laptop: is(/^pv-laptop/), landscape: is(/^pv-landscape/),
    rejectedBefore: is(/^pv-rejected/), offline: is(/^pv-run-sheet-offline/), noreopen: is(/^pv-reject-old/),
  };
}
const base = (over: Row = {}): Row => ({projectId: 'p1', phase: 'running', steps: [], port: 5173, previewPath: '/preview/5173/', url: 'http://localhost:5173/', command: 'npm run dev', source: 'stack', failure: null, nothing: null, stoppedReason: null,
  logTail: ['> studio-site@1.0.0 dev', '> vite', '  VITE v6.0.1  ready in 312 ms', '  ➜  Local:   http://localhost:5173/'], trusted: true, aiAvailable: true, aiTried: false, aiRunning: false, ...over});
export function previewHandlers(screenId: string): Record<string, (i: Row) => unknown> {
  const C = previewCase(screenId);
  let started = false;
  const status = (i: Row) => {
    if (C.error) throw new ApiError('RPC_ERROR', 'preview.runnerStatus');
    if (C.offline) throw new ApiError('NETWORK_UNCERTAIN', 'preview.runnerStatus');
    if (C.nostatus) throw new ApiError('DEVICE_ROLE_FORBIDDEN', 'preview.runnerStatus', 'area=projects;reason=access;role=viewer');
    if (C.oldServer) throw new ApiError('PROCEDURE_MISSING', 'preview.runnerStatus');
    if (i.chatId && String(i.chatId).startsWith('ch-r')) return base({port: 5301, previewPath: '/preview/5301/', url: 'http://localhost:5301/', command: 'npm run dev -- --port 5301'});
    if (C.nosite) return base({phase: 'nothing', port: null, previewPath: null, url: null, command: null, nothing: {reason: 'unknown'}});
    if (C.starting && !started) return base({phase: 'installing', port: null, previewPath: null, url: null, steps: [{code: 'detect', state: 'done'}, {code: 'install', params: {manager: 'npm'}, state: 'active'}, {code: 'start', params: {label: 'npm run dev'}, state: 'active'}, {code: 'wait', params: {port: 5173}, state: 'active'}], logTail: ['added 312 packages in 14s']});
    if (C.failed) return base({phase: 'failed', port: null, previewPath: null, url: null, failure: {code: 'crashed', message: 'exit 1'}, steps: [{code: 'detect', state: 'done'}, {code: 'start', params: {label: 'npm run dev'}, state: 'failed'}], logTail: ['> vite', 'Error: Cannot find module "@vitejs/plugin-react"', '    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)']});
    if (C.stopped || C.untrusted) return base({phase: 'stopped', port: null, previewPath: null, url: null, trusted: !C.untrusted, stoppedReason: C.stopped && screenId === 'pv-stopped-idle' ? 'idle' : null, logTail: []});
    return base();
  };
  const ports = () => ({projectId: 'p1', supported: true, ports: C.noports || C.nosite || C.stopped || C.untrusted || C.failed || C.starting ? [] : [{port: 5173, detected: true, manual: false, listening: true, label: 'vite'}, {port: 3000, detected: true, manual: false, listening: true, label: 'node'}, {port: 8080, detected: false, manual: true, listening: false, label: null}]});
  const version = (i: Row) => {
    const rejected = C.rejectedBefore;
    return {state: rejected ? 'rejected' : 'version', hasCopy: true, added: i.chatId === 'ch-r4' ? 80 : 42, removed: i.chatId === 'ch-r4' ? 20 : 11, files: 3, fileList: ['src/App.tsx'], behind: C.dirty ? 2 : 0, mainBranch: 'main', fingerprint: C.working && !started ? 'f1' : 'f2', working: C.working};
  };
  return {
    'preview.runnerStatus': status,
    'preview.ports': ports,
    'preview.project': () => ({projectId: 'p1'}),
    'preview.runnerLogs': () => ({lines: base().logTail}),
    'preview.runnerStart': () => {started = true; return {ok: true};},
    'preview.runnerRestart': () => {started = true; return {ok: true};},
    'preview.runnerStop': () => ({ok: true}),
    'preview.runnerAskAi': () => ({ok: true}),
    'preview.addPort': i => ({ports: [...ports().ports, {port: i.port, detected: false, manual: true, listening: false, label: null}]}),
    'preview.removePort': () => ({ports: ports().ports.filter(entry => !entry.manual)}),
    'previewVersion.status': version,
    'previewVersion.accept': () => C.conflict ? {ok: false, code: 'conflict', conflicts: ['src/App.tsx']} : C.dirty ? {ok: false, code: 'main-dirty'} : C.madeup ? {ok: false, code: 'made-up'} : {ok: true, commit: null, files: 3},
    'previewVersion.reject': () => ({state: 'rejected', hasCopy: true}),
    'previewVersion.reopen': () => {if (C.noreopen) throw new ApiError('PROCEDURE_MISSING', 'previewVersion.reopen'); return {ok: true};},
    'waiting.rework': () => ({ok: true}),
  };
}
