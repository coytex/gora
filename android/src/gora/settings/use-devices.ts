import {useCallback, useEffect, useRef, useState} from 'react';
import {useResource} from '../../api';
import {bridge, rpcPath} from '../../native';
import type {AccessDevice, AccessOverview, EnrollmentInfo} from '../contracts';
import {useSession} from '../session';
import {PROCEDURE_MISSING} from '../capabilities';
import {devicesOf, type Devices} from './devices';
import type {StateSource} from '../../components/StateView';

/**
 * The devices of the server for C01, C06, C07, C08: `runtime.access.overview`, and when this server does not have it the bare
 * `runtime.listDevices` (no roles: the pages then only show, never change). Reloaded every 15 s while the page is on screen and
 * after any write (`invalidate('devices')`). `source` is the shape the shared state views read.
 */
export function useDevices(enabled: boolean, active = true): {devices: Devices | null; source: StateSource<Devices>; refreshing: boolean; missing: boolean} {
  const session = useSession(), selfId = session.identity?.deviceId ?? null;
  const overview = useResource<AccessOverview>(enabled ? rpcPath('runtime.access.overview', {}) : null, {active, poll: 15_000, topics: ['devices']});
  const missing = overview.code === PROCEDURE_MISSING || overview.code === 'NOT_IMPLEMENTED' || overview.code === 'METHOD_NOT_SUPPORTED';
  const fallback = useResource<AccessDevice[]>(enabled && missing ? rpcPath('runtime.listDevices', {}) : null, {active, topics: ['devices']});
  const use = missing ? fallback : overview;
  const raw = (missing ? fallback.data : overview.data) as AccessOverview | AccessDevice[] | null;
  const devices = raw ? devicesOf(raw, selfId) : null;
  const reload = useCallback(async () => {await (missing ? fallback.reload() : overview.reload());}, [missing, fallback, overview]);
  return {devices, missing, refreshing: use.refreshing, source: {data: devices, error: use.error, code: use.code, status: use.status, forbidden: use.forbidden, loading: use.loading || (missing && fallback.loading && !fallback.data), stale: use.stale, reload}};
}

/** The saved connections of this phone (native). Reading them never drops the live session. */
export function useEnrollments(active = true): {list: EnrollmentInfo[] | null; state: 'loading' | 'ready' | 'error'; reload: () => Promise<void>} {
  const [list, setList] = useState<EnrollmentInfo[] | null>(null), [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const reload = useCallback(async () => {
    try {const next = await bridge.listEnrollments(); if (mounted.current) {setList(next); setState('ready');}}
    catch {if (mounted.current) setState(list ? 'ready' : 'error');}
  }, [list]);
  useEffect(() => {if (active) void reload();}, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  return {list, state, reload};
}
