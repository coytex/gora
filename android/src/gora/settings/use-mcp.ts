import {useCallback, useContext, useEffect, useRef, useState} from 'react';
import {useInvalidation} from '../../api';
import {AccountContext, errorCode, errorText} from '../../native';
import {OFFLINE_CODES} from '../contracts/errors';
import type {McpOverview, McpServerInfo} from '../contracts';
import {noteForbidden, roleForbidden, type RoleForbidden} from '../device-access';
import {loadOverview, MCP_OLD_SERVER} from './mcp';

/** The last good list per account (memory only): the page paints it at once on a revisit and keeps it while the link is down. */
const last = new Map<string, {overview: McpOverview; via: 's1' | 'legacy'; at: number}>();
export const resetMcpMemory = () => last.clear();

export type McpState = {
  phase: 'loading' | 'ready' | 'old-server' | 'forbidden' | 'error'; overview: McpOverview | null; via: 's1' | 'legacy' | null;
  /** the list on screen is older than the failed refresh */ stale: boolean; error: string; forbidden: RoleForbidden | null; offline: boolean; refreshing: boolean;
  reload: () => Promise<void>; servers: McpServerInfo[]; message: string;
};
/**
 * C23's data: S1, or the owner's fallback (see mcp.ts). Reloads on return to the page, on `invalidate('mcp')` (after a write) and by
 * pull-to-refresh. A refresh that fails keeps the list that is already there (the page says so in one thin line).
 */
export function useMcpOverview(active = true, projectPath?: string | null): McpState {
  const account = useContext(AccountContext), key = `${account}|${projectPath ?? ''}`;
  const cached = last.get(key);
  const [state, setState] = useState<Pick<McpState, 'phase' | 'overview' | 'via' | 'stale' | 'error' | 'forbidden' | 'offline'>>({
    phase: cached ? 'ready' : 'loading', overview: cached?.overview ?? null, via: cached?.via ?? null, stale: false, error: '', forbidden: null, offline: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const alive = useRef(true), ticket = useRef(0);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  const load = useCallback(async (manual = false) => {
    const mine = ++ticket.current;
    if (manual) setRefreshing(true);
    const result = await loadOverview(projectPath ?? undefined).catch(error => ({ok: false as const, reason: 'error' as const, error}));
    if (!alive.current || mine !== ticket.current) return;
    setRefreshing(false);
    if (result.ok) {
      last.set(key, {overview: result.overview, via: result.via, at: Date.now()});
      setState({phase: 'ready', overview: result.overview, via: result.via, stale: false, error: '', forbidden: null, offline: false});
      return;
    }
    const had = last.get(key);
    const code = errorCode(result.error), offline = (OFFLINE_CODES as string[]).includes(code);
    if (result.reason === 'old-server' && !had) {setState({phase: 'old-server', overview: null, via: null, stale: false, error: '', forbidden: null, offline: false}); return;}
    if (result.reason === 'forbidden' || roleForbidden(result.error)) {
      const refusal = roleForbidden(result.error) ?? {area: 'settings', reason: 'area', role: null}; noteForbidden(refusal);
      setState({phase: 'forbidden', overview: null, via: null, stale: false, error: '', forbidden: refusal, offline: false}); return;
    }
    if (had) {setState({phase: 'ready', overview: had.overview, via: had.via, stale: true, error: errorText(result.error), forbidden: null, offline}); return;}
    setState({phase: 'error', overview: null, via: null, stale: false, error: errorText(result.error), forbidden: null, offline});
  }, [key, projectPath]);
  useEffect(() => {if (active) void load();}, [active, load]);
  useInvalidation(['mcp'], () => void load());
  const reload = useCallback(() => load(true), [load]);
  return {...state, refreshing, reload, servers: state.overview?.servers ?? [], message: state.phase === 'old-server' ? MCP_OLD_SERVER : state.error};
}
