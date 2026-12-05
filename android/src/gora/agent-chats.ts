import {useCallback, useContext, useEffect, useRef, useState} from 'react';
import {AccountContext, call, errorCode} from '../native';
import {useInvalidation} from '../api';
import {callOptional, useServerHas} from './capabilities';
import {withDeadline} from './deadline';
import {roleForbidden} from './device-access';

/**
 * Direct conversations with the system agents (`chats.kind = "agent"`, the desktop's «Агенты»), read for the «Чаты» list (2026-12-02).
 * `chats.list` never carries them: the server lists them per agent (`goraAgents.list`, then `goraAgents.listChats {id}` for each), so the
 * phone reads both and joins them. Opening one needs nothing special: it is a plain chat (`ChatTarget {kind:'chat'}`); the server gives its
 * sub-chat the agent's own engine and model, its folder is the agent's own, and the native layer already treats `kind: "agent"` as a workspace chat.
 *
 * Every read is bounded (a hard deadline for the whole fan-out), keeps what it read last when a refresh fails, and a server without the
 * procedures (or a role that may not read them) simply has no group: nothing is shown, nothing fails.
 */
export const AGENT_LIST = 'goraAgents.list', AGENT_CHATS = 'goraAgents.listChats', AGENT_OPEN = 'goraAgents.openChat';
export type AgentInfo = {id: string; name: string; slug: string; description: string; archived: boolean};
/** `goraAgents.listChats` rows: dates are epoch milliseconds. */
export type AgentChat = {id: string; name: string | null; agentId: string; createdAt: number; updatedAt: number; archived: boolean};
export type AgentChatsData = {agents: AgentInfo[]; chats: AgentChat[]; /** some agents' conversations could not be read this time */ partial: boolean};

/** The whole fan-out (the list of agents, then one list per agent) must answer within this, else the read fails with REQUEST_TIMEOUT. */
export const AGENTS_READ_MS = 15_000;
/** Agents are asked this many at a time (the tunnel allows a handful of calls at once, and the list is read in the background). */
const BATCH = 5;
/** Re-read while the tab is open. */
export const AGENTS_POLL_MS = 90_000;

type Rpc = (path: string, input: unknown, mutation: boolean) => Promise<unknown>;
const defaultRpc: Rpc = (path, input, mutation) => call(path, input, mutation);
const text = (value: unknown) => typeof value === 'string' ? value : '';
const millis = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const records = (raw: unknown): Record<string, unknown>[] => Array.isArray(raw) ? raw.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : [];

/** One unreadable row is skipped, never the list (a newer server may add fields or rows of another shape). */
export function parseAgents(raw: unknown): AgentInfo[] {
  return records(raw).flatMap(row => {
    const id = text(row.id).trim(), name = text(row.name).trim();
    return id ? [{id, name: name || 'Агент', slug: text(row.slug), description: text(row.description).trim(), archived: row.archived === true}] : [];
  });
}
export function parseAgentChats(raw: unknown, agentId: string): AgentChat[] {
  return records(raw).flatMap(row => {
    const id = text(row.id).trim();
    return id ? [{id, name: text(row.name).trim() || null, agentId: text(row.agentId) || agentId, createdAt: millis(row.createdAt), updatedAt: millis(row.updatedAt), archived: row.archived === true}] : [];
  });
}

/**
 * Reads the agents and their conversations. `null`: this server has no such procedures (an older one). Throws the first failure when nothing
 * could be read (the code says offline / timeout / refused); a few failed agents give `partial` data instead.
 */
export async function readAgentChats(rpc: Rpc = defaultRpc, limitMs = AGENTS_READ_MS): Promise<AgentChatsData | null> {
  const run = async (): Promise<AgentChatsData | null> => {
    const list = await callOptional(rpc, AGENT_LIST, {includeArchived: true}, false);
    if (!list.ok) {if (list.missing) return null; throw list.error;}
    const agents = parseAgents(list.value), chats: AgentChat[] = [];
    let failed = 0, firstError: unknown = null;
    for (let at = 0; at < agents.length; at += BATCH) {
      const batch = agents.slice(at, at + BATCH);
      const answers = await Promise.all(batch.map(agent => callOptional(rpc, AGENT_CHATS, {id: agent.id}, false)));
      for (let index = 0; index < answers.length; index++) {
        const answer = answers[index];
        if (answer.ok) chats.push(...parseAgentChats(answer.value, batch[index].id));
        else if (answer.missing) return null;
        else {failed++; firstError ??= answer.error;}
      }
    }
    if (agents.length && failed === agents.length) throw firstError;
    return {agents, chats, partial: failed > 0};
  };
  return withDeadline(run(), limitMs, AGENT_LIST);
}

/** A fresh conversation with an agent (the server reuses a blank one): the ids to open it with. */
export type StartedAgentChat = {ok: true; chatId: string; subChatId: string | null; name: string | null} | {ok: false; missing: boolean; error: unknown};
export async function startAgentChat(agentId: string, rpc: Rpc = defaultRpc): Promise<StartedAgentChat> {
  const result = await callOptional(rpc, AGENT_OPEN, {id: agentId, fresh: true}, true);
  if (!result.ok) return {ok: false, missing: result.missing, error: result.error};
  const value = (result.value ?? {}) as Record<string, unknown>, chatId = text(value.chatId).trim();
  if (!chatId) return {ok: false, missing: false, error: new Error('AGENT_CHAT_MISSING')};
  return {ok: true, chatId, subChatId: text(value.subChatId).trim() || null, name: text(value.name).trim() || null};
}
/* ───────────── the screen's read ───────────── */
/** What was read last per account: a revisit shows it at once and refreshes behind it. */
const memory = new Map<string, AgentChatsData>();
export const resetAgentChatsMemory = () => memory.clear();

export type AgentChatsState = {
  /** the last good read (stays when a refresh fails) */
  data: AgentChatsData | null;
  loading: boolean;
  /** the last refresh failed ('' when it did not); `code` is its error code */
  error: string;
  code: string;
  /** this server cannot list agent chats (older server) or this phone's role may not: the group is not drawn at all */
  unavailable: boolean;
  reload: () => Promise<void>;
};
const IDLE = {loading: false, error: '', code: '', denied: false};

/** Reads the agents' conversations while the screen is `active`; one read at a time, `poll` ms apart, again when «chats» change. */
export function useAgentChats(active: boolean, poll: number = AGENTS_POLL_MS): AgentChatsState {
  const account = useContext(AccountContext);
  const [state, setState] = useState(() => ({data: memory.get(account) ?? null, ...IDLE}));
  const flight = useRef<Promise<void> | null>(null), mounted = useRef(true), current = useRef({account, active});
  current.current = {account, active};
  const listProvided = useServerHas(AGENT_LIST), chatsProvided = useServerHas(AGENT_CHATS);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  // Another account: its own memory (never the previous account's agents).
  useEffect(() => {setState({data: memory.get(account) ?? null, ...IDLE});}, [account]);

  const reload = useCallback((): Promise<void> => {
    if (flight.current) return flight.current;
    const mine = account, alive = () => mounted.current && current.current.account === mine;
    setState(previous => ({...previous, loading: true}));
    const run = readAgentChats().then(data => {
      if (data) memory.set(mine, data);
      if (alive()) setState({data: data ?? memory.get(mine) ?? null, ...IDLE});
    }, failure => {
      if (alive()) setState(previous => ({...previous, loading: false, error: 'failed', code: errorCode(failure), denied: !!roleForbidden(failure)}));
    }).finally(() => {flight.current = null;});
    flight.current = run;
    return run;
  }, [account]);

  const stop = !listProvided || !chatsProvided || state.denied;
  useEffect(() => {
    if (!active || stop) return;
    void reload();
    const timer = setInterval(() => void reload(), poll);
    return () => clearInterval(timer);
  }, [active, stop, reload, poll]);
  // The chats topic moves when conversations are made, archived or answered somewhere: one quiet re-read, not one per event.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useInvalidation(['chats'], () => {
    if (!current.current.active || stop || pending.current) return;
    pending.current = setTimeout(() => {pending.current = null; void reload();}, 1500);
  });
  useEffect(() => () => {if (pending.current) clearTimeout(pending.current);}, []);

  return {data: state.data, loading: state.loading, error: state.error, code: state.code, unavailable: stop, reload};
}
