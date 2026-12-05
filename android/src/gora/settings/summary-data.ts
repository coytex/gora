import {useContext, useEffect, useRef, useState} from 'react';
import {AccountContext, errorCode} from '../../native';
import {procedureMissing, serverHas} from '../capabilities';
import {roleForbidden} from '../device-access';
import {rpc} from './rpc';
import {loadOverview} from './mcp';
import {devicesOf} from './devices';
import {isStatus} from './status';
import {providerName, modelsLine, shortModelName, serverLine, behaviorLine, extensionsLine, type Line} from './summary';
import {modelDisplayName} from '../model-config';
import {getAgentMode} from '../agent-mode';

/**
 * Each line of C00 loads on its own and is kept for 60 seconds (area spec C: no ten parallel calls at every opening). A role refusal
 * or a server without the procedure leaves the part out; any other failure says «Не удалось прочитать» for that line only.
 */
export const SUMMARY_TTL = 60_000;
type Entry = {at: number; line: Line | null};
const cache = new Map<string, Entry>(), inflight = new Map<string, Promise<Line | null>>();
export const resetSummary = () => {cache.clear(); inflight.clear();};
export const peekSummary = (key: string, now = Date.now()) => {const hit = cache.get(key); return hit && now - hit.at < SUMMARY_TTL ? hit : null;};

/** A part of a line: its value, or null when this server or role does not give it. */
export async function part<T>(run: () => Promise<T>): Promise<T | null> {
  try {return await run();}
  catch (error) {
    if (procedureMissing(error) || roleForbidden(error) || errorCode(error) === 'FORBIDDEN') return null;
    throw error;
  }
}
const count = (list: unknown) => Array.isArray(list) ? list.length : null;

export const LOADERS: Record<string, () => Promise<Line | null>> = {
  async server() {
    const [access, status] = await Promise.all([part(() => rpc('runtime.access.overview', {})), part(() => rpc('system.status', {})).catch(() => null)]);
    const devices = access ? devicesOf(access).active.length : null;
    return serverLine({linkOk: true, devices, status: isStatus(status) ? status : null});
  },
  async models() {
    const [status, config] = await Promise.all([part(() => rpc('providers.status', {})), part(() => rpc('models.config', {}))]);
    if (!status && !config) return null;
    const connected = Object.entries(status?.providers ?? {}).filter(([, value]) => value.available).map(([id]) => providerName(id)).filter((name): name is string => !!name);
    const choice = config?.config.default;
    return modelsLine({connected, defaultName: choice?.model ? shortModelName(modelDisplayName(choice.model)) : null});
  },
  async behavior() {
    const limit = await part(() => rpc('projectOrchestrator.concurrency', {}));
    return behaviorLine({mode: await getAgentMode(), limit: limit?.limit ?? null});
  },
  async extensions() {
    // The old server's list is a live discovery of every server (slow): the line leaves MCP out until the server has `mcp.overview`.
    const [overview, skills, agents] = await Promise.all([part(async () => {if (!serverHas('mcp.overview')) return null; const result = await loadOverview(undefined, {legacy: false}); return result.ok ? result.overview : null;}), part(() => rpc('skills.list', {})), part(() => rpc('agents.list', {}))]);
    const mcp = overview ? overview.servers.length : null;
    return extensionsLine({mcp, skills: count(skills), agents: count(agents)});
  },
};

/**
 * One line, loaded when the row is on screen. `loading`: show «…» of the width of a word; `error`: «Не удалось прочитать»; `ready` with
 * a null line: nothing to say (the row has no subtitle).
 */
export function useSummary(key: string, load: (() => Promise<Line | null>) | undefined, enabled = true): {state: 'loading' | 'ready' | 'error'; line: Line | null; reload: () => void} {
  const account = useContext(AccountContext), full = `${account}|${key}`;
  const first = load ? peekSummary(full) : null;
  const [state, setState] = useState<'loading' | 'ready' | 'error'>(first || !load ? 'ready' : 'loading'), [line, setLine] = useState<Line | null>(first?.line ?? null), [tick, setTick] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  useEffect(() => {
    if (!enabled || !load) return;
    const hit = tick === 0 ? peekSummary(full) : null;
    if (hit) {setLine(hit.line); setState('ready'); return;}
    let live = true;
    const run = inflight.get(full) ?? load().finally(() => inflight.delete(full));
    inflight.set(full, run);
    run.then(value => {cache.set(full, {at: Date.now(), line: value}); if (live && mounted.current) {setLine(value); setState('ready');}})
      .catch(() => {if (live && mounted.current) setState(cache.has(full) ? 'ready' : 'error');});
    return () => {live = false;};
  }, [enabled, full, load, tick]);
  return {state, line, reload: () => {cache.delete(full); setTick(value => value + 1);}};
}
