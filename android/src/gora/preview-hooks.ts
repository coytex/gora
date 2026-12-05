import {useCallback, useEffect, useMemo, useState} from 'react';
import {AppState} from 'react-native';
import {useResource} from '../api';
import {bridge, errorCode, rpcPath} from '../native';
import {isBusy, paneKind, pickPort, statusChip, statusPath, type Scope} from './preview';
import type {PreviewPortEntry, PreviewPorts, PreviewRunnerStatus} from './contracts';

/**
 * The loopback proxy of the app, for as long as the pane lives (leaving the project unmounts it: the proxy and its secret are closed).
 * The lease is 60 s; it is renewed every 30 s while the app is on screen and on every return to it. A new secret (the proxy was closed by a
 * lock, or the lease ran out in the background) is a new `base`: the windows are rebuilt on it. `error` is the code of the refusal (LOCKED,
 * NOT_ENROLLED, TUNNEL_CLOSED), never raw text.
 */
/** Panes of several projects can be mounted in the stack at once and the native proxy is one: it closes when the last pane goes. */
let proxyUsers = 0;
export function usePreviewProxy(enabled: boolean): {base: string | null; error: string | null; retry: () => void} {
  const [state, setState] = useState<{base: string | null; error: string | null}>({base: null, error: null}), [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const open = async () => {
      try {
        const answer = await bridge.previewProxyOpen();
        const base = typeof answer?.base === 'string' ? answer.base : '';
        if (alive) setState(previous => previous.base === base && !previous.error ? previous : {base: base || null, error: base ? null : 'TUNNEL_CLOSED'});
      } catch (failure) {if (alive) setState({base: null, error: errorCode(failure)});}
    };
    void open();
    const timer = setInterval(() => {if (AppState.currentState === 'active') void open();}, 30000);
    const resume = AppState.addEventListener('change', next => {if (next === 'active') void open();});
    return () => {alive = false; clearInterval(timer); resume.remove();};
  }, [enabled, tick]);
  useEffect(() => {
    proxyUsers += 1;
    return () => {
      proxyUsers = Math.max(0, proxyUsers - 1);
      if (proxyUsers === 0) {try {void Promise.resolve(bridge.previewProxyClose()).catch(() => {});} catch {/* a build without the proxy */}}
    };
  }, []);
  const retry = useCallback(() => setTick(value => value + 1), []);
  return {...state, retry};
}

/** What one site of the pane (the main one or a task's copy) knows: the runner, the ports, the port that is open and the state of the pane. */
export function useSite(scope: Scope, options: {enabled: boolean; active: boolean; chosen: number | null; ask?: number | null; withPorts: boolean; sharedPorts?: ReadonlyArray<PreviewPortEntry> | null; mainOnly?: boolean}) {
  const {enabled, active, chosen, ask = null, withPorts, sharedPorts = null, mainOnly = false} = options;
  const [fast, setFast] = useState(false);
  const status = useResource<PreviewRunnerStatus>(enabled ? rpcPath(...statusPath(scope)) : null, {active, poll: fast ? 2500 : 15000, cache: false});
  const ports = useResource<PreviewPorts>(enabled && withPorts ? rpcPath('preview.ports', {projectId: scope.projectId}) : null, {active, poll: 20000, topics: [], cache: false});
  const statusData = status.data, busy = isBusy(statusData) || (statusData?.phase === 'running' && !statusData.port);
  useEffect(() => {setFast(busy);}, [busy]);
  const denied = !!status.forbidden, own = useMemo(() => ports.data?.ports ?? [], [ports.data]);
  // a task's copy does not read the ports again: it takes the main site's list and looks for its own page in it
  const list = withPorts ? own : sharedPorts ?? own;
  const port = useMemo(() => pickPort({status: statusData, ports: list, chosen, ask, chatId: scope.chatId ?? null, mainOnly}), [statusData, list, chosen, ask, scope.chatId, mainOnly]);
  const kind = paneKind({status: statusData, statusError: !!status.error && !statusData, statusLoading: status.loading, denied, ports: withPorts ? (ports.data ? list : null) : [], port});
  const chip = statusChip(statusData, port);
  const reload = useCallback(async () => {await Promise.all([status.reload(), withPorts ? ports.reload() : Promise.resolve()]);}, [status, ports, withPorts]);
  return {status: statusData, statusError: status.error, statusCode: status.code ?? '', denied, ports: list, portsLoaded: !!ports.data, port, kind, chip, reload, busy, forbidden: status.forbidden ?? null};
}
export type Site = ReturnType<typeof useSite>;
