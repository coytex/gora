import {agentChatLine, agentChatRows, agentChatTarget, agentChatTitle, agentMoreTitle, AGENT_PREVIEW, shownAgentRows, startableAgents} from '../chat-list';
import {parseAgentChats, parseAgents, readAgentChats, startAgentChat, type AgentChat, type AgentInfo} from '../agent-chats';
import {PROCEDURE_MISSING, resetCapabilities, serverHas} from '../capabilities';

jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn()}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const agents: AgentInfo[] = [
  {id: 'a1', name: 'Архитектор', slug: 'architect', description: 'Проектирует', archived: false},
  {id: 'a2', name: 'QA Помощник', slug: 'qa', description: '', archived: false},
  {id: 'a3', name: 'Старый', slug: 'old', description: '', archived: true},
];
const chat = (id: string, agentId: string, minutesAgo: number, name: string | null = null, archived = false): AgentChat => ({id, name, agentId, createdAt: NOW - 1e9, updatedAt: NOW - minutesAgo * 60000, archived});

describe('the «Агенты» group: rows', () => {
  const chats = [chat('x1', 'a1', 60, 'Схема базы'), chat('x2', 'a2', 5, null), chat('x3', 'a1', 600, 'Старая', true), chat('x4', 'a9', 30, 'Чужой агент')];
  it('newest first, archived conversations are hidden, an unknown agent is just «Агент»', () => {
    const rows = agentChatRows(chats, agents);
    expect(rows.map(row => row.chat.id)).toEqual(['x2', 'x4', 'x1']);
    expect(rows.map(row => row.agentName)).toEqual(['QA Помощник', 'Агент', 'Архитектор']);
  });
  it('ids put away a moment ago are hidden too; nothing known gives no rows', () => {
    expect(agentChatRows(chats, agents, '', new Set(['x2'])).map(row => row.chat.id)).toEqual(['x4', 'x1']);
    expect(agentChatRows(null, null)).toEqual([]);
    expect(agentChatRows(undefined, agents)).toEqual([]);
  });
  it('a search looks in the conversation name and in the agent name', () => {
    expect(agentChatRows(chats, agents, 'схема').map(row => row.chat.id)).toEqual(['x1']);
    expect(agentChatRows(chats, agents, ' архитектор ').map(row => row.chat.id)).toEqual(['x1']);
    expect(agentChatRows(chats, agents, 'нет такого')).toEqual([]);
  });
  it('the line is the agent and the last activity; the title never is a raw id', () => {
    expect(agentChatLine({agentName: 'Архитектор', at: NOW - 3 * 3600000, now: NOW})).toBe('Архитектор · 3 ч назад');
    expect(agentChatLine({agentName: 'Архитектор', at: NOW - 3 * 3600000, answering: true, now: NOW})).toBe('Архитектор · идёт ответ');
    expect(agentChatLine({agentName: 'QA Помощник', at: 0})).toBe('QA Помощник');
    expect(agentChatTitle({name: null})).toBe('Беседа');
    expect(agentChatTitle({name: '  Схема  '})).toBe('Схема');
  });
  it('a few rows are drawn, the rest wait behind «Ещё N»; a search or an opened group shows all', () => {
    const rows = [1, 2, 3, 4, 5];
    expect(shownAgentRows(rows, false, false)).toHaveLength(AGENT_PREVIEW);
    expect(shownAgentRows(rows, true, false)).toHaveLength(5);
    expect(shownAgentRows(rows, false, true)).toHaveLength(5);
    expect(agentMoreTitle(2, false)).toBe('Ещё 2');
    expect(agentMoreTitle(2, true)).toBe('Свернуть');
  });
  it('a row opens as an ordinary chat (kind chat, the conversation id), a new one with its sub-chat', () => {
    expect(agentChatTarget({id: 'x1'})).toEqual({kind: 'chat', chatId: 'x1', subChatId: null});
    expect(agentChatTarget({id: 'x1'}, 's1')).toEqual({kind: 'chat', chatId: 'x1', subChatId: 's1'});
  });
  it('an archived agent keeps its old chats but is not offered for a new one', () => {
    expect(startableAgents(agents).map(agent => agent.id)).toEqual(['a1', 'a2']);
    expect(startableAgents(null)).toEqual([]);
  });
});

describe('reading the agents', () => {
  beforeEach(() => resetCapabilities());
  const rows = {a1: [{id: 'x1', name: 'Схема', agentId: 'a1', createdAt: 1, updatedAt: 2, archived: false}], a2: [{id: 'x2', name: null, agentId: 'a2', createdAt: 3, updatedAt: 4, archived: false}]};
  const server = (overrides: Record<string, unknown> = {}) => jest.fn(async (path: string, input: unknown) => {
    if (path === 'goraAgents.list') return [{id: 'a1', name: 'Архитектор', slug: 'architect', archived: false}, {id: 'a2', name: 'QA', archived: false}];
    if (path === 'goraAgents.listChats') {
      const id = (input as {id: string}).id, value = overrides[id] ?? rows[id as 'a1'];
      if (value instanceof Error) throw value;
      return value;
    }
    throw new Error('unexpected ' + path);
  });

  it('joins the agents with their conversations (one list per agent) and sends includeArchived for the agents', async () => {
    const rpc = server();
    const data = await readAgentChats(rpc);
    expect(data?.agents.map(agent => agent.id)).toEqual(['a1', 'a2']);
    expect(data?.chats.map(item => item.id)).toEqual(['x1', 'x2']);
    expect(data?.partial).toBe(false);
    expect(rpc).toHaveBeenCalledWith('goraAgents.list', {includeArchived: true}, false);
    expect(rpc).toHaveBeenCalledWith('goraAgents.listChats', {id: 'a2'}, false);
  });
  it('an older server without the procedures answers null and is remembered (no group, no error)', async () => {
    const rpc = jest.fn().mockRejectedValue({code: PROCEDURE_MISSING});
    expect(await readAgentChats(rpc)).toBeNull();
    expect(serverHas('goraAgents.list')).toBe(false);
    expect(await readAgentChats(rpc)).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('a server that has the list but not the per-agent route degrades the same way', async () => {
    const rpc = jest.fn(async (path: string) => {if (path === 'goraAgents.list') return [{id: 'a1', name: 'А'}]; throw {code: PROCEDURE_MISSING};});
    expect(await readAgentChats(rpc)).toBeNull();
    expect(serverHas('goraAgents.listChats')).toBe(false);
  });
  it('one failed agent gives partial data; every agent failing is an error (the screen keeps what it had)', async () => {
    const partial = await readAgentChats(server({a2: new Error('x')}));
    expect(partial?.partial).toBe(true);
    expect(partial?.chats.map(item => item.id)).toEqual(['x1']);
    const failure = Object.assign(new Error('down'), {code: 'NETWORK_UNCERTAIN'});
    await expect(readAgentChats(server({a1: failure, a2: failure}))).rejects.toBe(failure);
  });
  it('the list of agents failing is an error with its code', async () => {
    const failure = {code: 'NETWORK_UNCERTAIN'};
    await expect(readAgentChats(jest.fn().mockRejectedValue(failure))).rejects.toBe(failure);
    expect(serverHas('goraAgents.list')).toBe(true);
  });
  it('never waits for ever: a read that does not answer fails with REQUEST_TIMEOUT', async () => {
    const rpc = jest.fn(() => new Promise(() => {}));
    await expect(readAgentChats(rpc, 20)).rejects.toMatchObject({code: 'REQUEST_TIMEOUT'});
  });
  it('rows of another shape are skipped, not fatal', () => {
    expect(parseAgents([{id: 'a', name: ' X '}, {name: 'no id'}, null, 5, {id: 'b'}])).toEqual([
      {id: 'a', name: 'X', slug: '', description: '', archived: false}, {id: 'b', name: 'Агент', slug: '', description: '', archived: false}]);
    expect(parseAgents({})).toEqual([]);
    expect(parseAgentChats([{id: 'c', updatedAt: 'x'}, {nope: 1}], 'a1')).toEqual([{id: 'c', name: null, agentId: 'a1', createdAt: 0, updatedAt: 0, archived: false}]);
  });
});

describe('a new conversation with an agent', () => {
  beforeEach(() => resetCapabilities());
  it('asks for a fresh one and gives the ids to open it', async () => {
    const rpc = jest.fn().mockResolvedValue({chatId: 'c1', subChatId: 's1', name: null, cwd: '/x', agentId: 'a1'});
    expect(await startAgentChat('a1', rpc)).toEqual({ok: true, chatId: 'c1', subChatId: 's1', name: null});
    expect(rpc).toHaveBeenCalledWith('goraAgents.openChat', {id: 'a1', fresh: true}, true);
  });
  it('an old server, a refusal and an answer without ids are told apart', async () => {
    expect(await startAgentChat('a1', jest.fn().mockRejectedValue({code: PROCEDURE_MISSING}))).toMatchObject({ok: false, missing: true});
    resetCapabilities();
    expect(await startAgentChat('a1', jest.fn().mockRejectedValue({code: 'FORBIDDEN'}))).toMatchObject({ok: false, missing: false});
    expect(await startAgentChat('a1', jest.fn().mockResolvedValue({}))).toMatchObject({ok: false, missing: false});
  });
});
