import {useCallback, useEffect, useRef, useState} from 'react';
import {errorCode, errorText} from '../../native';
import {OFFLINE_CODES} from '../contracts/errors';
import type {LoginSessionView} from '../contracts';
import {roleForbidden} from '../device-access';
import {codeRejected, DONE_CLOSE_MS, finished, loginTargets, POLL_MS, type LoginTarget} from './login';
import {rpc} from './rpc';

export type LoginPhase = 'starting' | 'running' | 'success' | 'error' | 'offline';
export type LoginState = {phase: LoginPhase; session: LoginSessionView | null; error: string; /** counts up each time the code was refused (the field shakes) */ rejected: number; sending: boolean};
const START: LoginState = {phase: 'starting', session: null, error: '', rejected: 0, sending: false};
const isOffline = (error: unknown) => (OFFLINE_CODES as string[]).includes(errorCode(error));

/**
 * The life of one session (C16): start it (or take the running one), poll `getSession` every 1.5 s, send the code of the browser,
 * cancel, try again. Without a link it waits and keeps polling; the session lives on the server and survives the sheet closing.
 * `onDone` runs 1.2 s after a success so the check can be seen.
 */
export function useLoginSession(target: LoginTarget | null, resume: LoginSessionView | null, onDone: (target: LoginTarget) => void) {
  const [state, setState] = useState<LoginState>(START);
  const alive = useRef(true), run = useRef(0), done = useRef(onDone), id = useRef<string | null>(null);
  done.current = onDone;
  useEffect(() => {alive.current = true; return () => {alive.current = false; run.current++;};}, []);
  const patch = (next: Partial<LoginState>) => alive.current && setState(previous => ({...previous, ...next}));

  const poll = useCallback(async (mine: number, sessionId: string, current: LoginTarget) => {
    let last = '';
    while (alive.current && run.current === mine) {
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
      if (!alive.current || run.current !== mine) return;
      try {
        const view = await rpc('providerConnect.getSession', {id: sessionId});
        if (run.current !== mine) return;
        if (!view) {patch({phase: 'error', error: 'Сеанс входа не найден. Начните заново'}); return;}
        patch({session: view, phase: view.state === 'running' ? 'running' : view.state === 'success' ? 'success' : 'error', error: view.state === 'success' ? '' : view.error ?? ''});
        last = view.output;
        if (view.state === 'success') {setTimeout(() => {if (alive.current) done.current(current);}, DONE_CLOSE_MS); return;}
        if (finished(view)) return;
      } catch (error) {
        if (roleForbidden(error)) {patch({phase: 'error', error: errorText(error)}); return;}
        if (isOffline(error)) patch({phase: 'offline'});
      }
      void last;
    }
  }, []);

  const begin = useCallback(async (current: LoginTarget, existing: LoginSessionView | null) => {
    const mine = ++run.current;
    setState(START);
    try {
      const view = existing && existing.state === 'running' ? existing : await current.start();
      if (run.current !== mine) return;
      id.current = view.id;
      patch({session: view, phase: view.state === 'success' ? 'success' : view.state === 'running' ? 'running' : 'error', error: view.error ?? ''});
      if (view.state === 'success') {setTimeout(() => {if (alive.current) done.current(current);}, DONE_CLOSE_MS); return;}
      if (view.state === 'running') void poll(mine, view.id, current);
    } catch (error) {
      if (run.current !== mine) return;
      patch({phase: isOffline(error) ? 'offline' : 'error', error: isOffline(error) ? '' : errorText(error)});
    }
  }, [poll]);

  useEffect(() => {if (target) void begin(target, resume); else {run.current++; id.current = null; setState(START);}}, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const sendCode = useCallback(async (text: string): Promise<boolean> => {
    const sessionId = id.current;
    if (!sessionId || !text.trim()) return false;
    patch({sending: true});
    const before = state.session?.output ?? '';
    try {
      const answer = await rpc('providerConnect.sendInput', {id: sessionId, text: text.trim(), submit: true});
      if (!answer.sent) {patch({sending: false, rejected: state.rejected + 1}); return false;}
      await new Promise(resolve => setTimeout(resolve, 900));
      const view = await rpc('providerConnect.getSession', {id: sessionId}).catch(() => null);
      if (view) patch({session: view});
      const refused = !!view && view.state === 'running' && codeRejected(before, view.output);
      patch({sending: false, rejected: refused ? state.rejected + 1 : state.rejected});
      return !refused;
    } catch (error) {
      patch({sending: false, error: errorText(error), rejected: state.rejected + 1});
      return false;
    }
  }, [state.session, state.rejected]);
  const cancel = useCallback(async () => {
    const sessionId = id.current;
    run.current++;
    if (sessionId) await rpc('providerConnect.cancelSession', {id: sessionId}).catch(() => undefined);
  }, []);
  const retry = useCallback(() => {if (target) void begin(target, null);}, [begin, target]);
  return {...state, sendCode, cancel, retry};
}
export {loginTargets};
