import {resetCapabilities} from '../capabilities';
import {windowCurrent, branchLine, createBranch, deleteBranch, exportMarkdown, forkFrom, hasWorktree, limitChip, limitLines, limitsFor, orderBranches, renameBranch, resetText, respondApproval, respondQuestion, rollbackTo, sdkUuidAt, setBranchMode, shareExport, toneOf} from '../conversation-actions';
import type {LimitsOverview} from '../contracts';

const missing = Object.assign(new Error('No procedure found on path "x"'), {code: 'PROCEDURE_MISSING'});
beforeEach(() => resetCapabilities());

describe('ответвления (A16)', () => {
  it('puts the current one first, then the newest, and never lists the lock-screen sub-chat', () => {
    const list = orderBranches([{id: 'a', name: 'Основная'}, {id: 'b', name: 'Экран блокировки'}, {id: 'c', name: '[1] Основная'}, {id: 'd', name: null}], 'a');
    expect(list.map(item => item.id)).toEqual(['a', 'd', 'c']);
    expect(list.find(item => item.id === 'd')?.name).toBe('Без названия');
  });
  it('says «12 сообщений · вчера» only from fields the server really sent', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    expect(branchLine({id: 'a', name: 'x'}, now)).toBe('');
    expect(branchLine({id: 'a', name: 'x', messages: 12, updatedAt: '2026-11-19T10:00:00Z'}, now)).toBe('12 сообщений · вчера');
    expect(branchLine({id: 'a', name: 'x', messages: 1}, now)).toBe('1 сообщение');
    expect(branchLine({id: 'a', name: 'x', messages: 3, updatedAt: now}, now)).toBe('3 сообщения · сегодня');
  });
  it('creates, renames, deletes, forks and sets the mode with the server\'s inputs', async () => {
    const rpc = jest.fn(async (_path: string, _input: unknown, _mutation: boolean): Promise<unknown> => ({id: 'new', chatId: 'c', name: 'Новое ответвление'}));
    expect(await createBranch('c', 'plan', rpc)).toEqual({ok: true, value: {id: 'new', chatId: 'c', name: 'Новое ответвление'}});
    await renameBranch('s1', '  Идея  ', rpc); await deleteBranch('s1', rpc); await forkFrom('s1', {id: 'm9', index: 4}, rpc); await setBranchMode('s1', 'agent', rpc);
    expect(rpc.mock.calls).toEqual([
      ['chats.createSubChat', {chatId: 'c', name: 'Новое ответвление', mode: 'plan'}, true],
      ['chats.renameSubChat', {id: 's1', name: 'Идея'}, true],
      ['chats.deleteSubChat', {id: 's1', deleteFiles: false}, true],
      ['chats.forkSubChat', {subChatId: 's1', messageId: 'm9', messageIndex: 4}, true],
      ['chats.updateSubChatMode', {id: 's1', mode: 'agent'}, true],
    ]);
  });
  it('an older server without the procedure answers calmly: missing, a sentence, no raw error', async () => {
    const rpc = jest.fn(async () => {throw missing;});
    const result = await forkFrom('s1', {id: 'm', index: -1}, rpc);
    expect(result).toEqual({ok: false, missing: true, text: 'Этот сервер ещё не умеет это. Обновите Gora на сервере.'});
    expect(rpc).toHaveBeenCalledWith('chats.forkSubChat', {subChatId: 's1', messageId: 'm'}, true);   // no index when unknown
    await forkFrom('s1', {id: 'm', index: -1}, rpc);
    expect(rpc).toHaveBeenCalledTimes(1);                                                               // remembered: not asked again
  });
});

describe('export (A15)', () => {
  it('asks for Markdown of this sub-chat and hands it to the system «Поделиться»', async () => {
    const rpc = jest.fn(async () => ({format: 'markdown', content: '# Беседа\n\nТекст', filename: 'Беседа-1.md'}));
    const result = await exportMarkdown('c1', 's1', rpc);
    expect(rpc).toHaveBeenCalledWith('chats.exportChat', {chatId: 'c1', subChatId: 's1', format: 'markdown'}, false);
    const share = jest.fn(async (_text: string) => true);
    if (result.ok) await shareExport(result.value, share);
    expect(share).toHaveBeenCalledWith('# Беседа\n\nТекст');
    await shareExport({filename: 'План.md', content: 'без заголовка'}, share);
    expect(share).toHaveBeenLastCalledWith('# План\n\nбез заголовка');
  });
});

describe('rollback (A18)', () => {
  const sub = {messages: JSON.stringify([{role: 'user'}, {role: 'assistant', metadata: {sdkMessageUuid: 'uuid-2'}}])};
  it('is offered only for a conversation with a project copy', async () => {
    expect(await hasWorktree('c', async () => ({hasWorktree: true, uncommittedCount: 0}))).toBe(true);
    expect(await hasWorktree('c', async () => ({hasWorktree: false, uncommittedCount: 0}))).toBe(false);
    expect(await hasWorktree('c', async () => {throw missing;})).toBe(false);
  });
  it('reads the SDK id of the message from the stored transcript and rolls back to it', async () => {
    const rpc = jest.fn(async (path: string): Promise<unknown> => path === 'chats.getSubChat' ? sub : {success: true, messages: []});
    expect(await sdkUuidAt('s1', 1, rpc)).toBe('uuid-2');
    expect(await sdkUuidAt('s1', 0, rpc)).toBeNull();
    expect(await rollbackTo('s1', 1, rpc)).toEqual({ok: true, value: undefined});
    expect(rpc).toHaveBeenLastCalledWith('chats.rollbackToMessage', {subChatId: 's1', sdkMessageUuid: 'uuid-2'}, true);
  });
  it('says so when the message has no SDK id or the server refuses', async () => {
    expect(await rollbackTo('s1', 0, async () => sub)).toEqual({ok: false, missing: false, text: 'К этому сообщению вернуться нельзя'});
    const refused = jest.fn(async (path: string): Promise<unknown> => path === 'chats.getSubChat' ? sub : {success: false, error: 'changed'});
    expect(await rollbackTo('s1', 1, refused)).toEqual({ok: false, missing: false, text: 'Не удалось вернуться к этому месту'});
  });
});

describe('answering a question the agent waits on', () => {
  it('hands the engine the questions in its own shape and the answers by question text', async () => {
    const rpc = jest.fn(async (): Promise<unknown> => ({ok: true}));
    const questions = [{question: 'Формат?', header: 'Формат', multi: true, options: [{label: 'A', description: 'a'}, {label: 'B'}]}];
    expect(await respondQuestion('t9', questions, {'Формат?': 'A, Other: свой'}, rpc)).toBe('done');
    expect(rpc).toHaveBeenCalledWith('claude.respondToolApproval', {toolUseId: 't9', approved: true, updatedInput: {
      questions: [{question: 'Формат?', header: 'Формат', multiSelect: true, options: [{label: 'A', description: 'a'}, {label: 'B'}]}], answers: {'Формат?': 'A, Other: свой'}}}, true);
  });
  it('ok:false is «gone» (the caller sends a message instead), a missing procedure is «unsupported»', async () => {
    const q = [{question: 'Q?', multi: false, options: []}];
    expect(await respondQuestion('t', q, {'Q?': 'x'}, async () => ({ok: false}))).toBe('gone');
    expect(await respondQuestion('t', q, {'Q?': 'x'}, async () => {throw missing;})).toBe('unsupported');
  });
});

describe('tool approval (A28 п. 1)', () => {
  it('answers through claude.respondToolApproval; ok:false means nothing waits any more', async () => {
    const rpc = jest.fn(async (): Promise<unknown> => ({ok: true}));
    expect(await respondApproval('t1', true, rpc)).toBe('done');
    expect(rpc).toHaveBeenCalledWith('claude.respondToolApproval', {toolUseId: 't1', approved: true}, true);
    expect(await respondApproval('t1', false, async () => ({ok: false}))).toBe('gone');
  });
  it('a server without it is «unsupported» (the card becomes the calm line), another failure is its words', async () => {
    expect(await respondApproval('t1', true, async () => {throw missing;})).toBe('unsupported');
    resetCapabilities();
    const offline = await respondApproval('t1', true, async () => {throw Object.assign(new Error('x'), {code: 'NETWORK_UNCERTAIN'});});
    expect(offline).toEqual({error: 'Нет связи. Попробуйте, когда связь вернётся'});
  });
});

describe('limits (A26)', () => {
  const at = (day: string) => Date.parse(day);
  const overview = (percent: number | null, extra: Record<string, unknown> = {}): LimitsOverview => ({at: 1, providers: [
    {key: 'claude:1', family: 'claude', label: 'Claude', providerIds: ['claude-code'], windows: [
      {id: 'w5', minutes: 300, usedPercent: percent, resetsAt: at('2026-11-20T18:20:00'), ...extra}, {id: 'wk', kind: 'weekly', usedPercent: 31, resetsAt: at('2026-11-23T09:00:00')}]},
    {key: 'local', family: 'local', label: 'Локальные', providerIds: ['openai:x'], windows: []}]});
  it('finds the limits of the provider of this chat', () => {
    expect(limitsFor(overview(10), 'claude-code')?.label).toBe('Claude');
    expect(limitsFor(overview(10), 'kimi')).toBeNull();
    expect(limitsFor(null, 'claude-code')).toBeNull();
  });
  it('writes the windows as «5 часов: 62% · сброс в 18:20» and «Неделя: 31% · сброс в пн»', () => {
    const now = at('2026-11-20T10:00:00');
    expect(limitLines(limitsFor(overview(62), 'claude-code'), now).map(line => line.text)).toEqual(['5 часов: 62% · сброс в 18:20', 'Неделя: 31% · сброс в пн']);
    expect(resetText(null)).toBe('');
  });
  it('the bar is accent, warning from 90%, danger when exhausted', () => {
    expect(toneOf(62)).toBe('accent'); expect(toneOf(90)).toBe('warning'); expect(toneOf(100)).toBe('danger'); expect(toneOf(10, true)).toBe('danger');
  });
  it('the header chip shows only from 80% (or exhausted) and never below', () => {
    const now = at('2026-11-20T10:00:00');
    expect(limitChip(limitsFor(overview(62), 'claude-code'), now)).toBeNull();
    expect(limitChip(limitsFor(overview(92), 'claude-code'), now)).toEqual({text: 'Лимит 92%', tone: 'warning'});
    expect(limitChip(limitsFor(overview(null, {exhausted: true}), 'claude-code'), now)).toEqual({text: 'Лимит 100%', tone: 'danger'});
    expect(limitChip(null)).toBeNull();
  });
  it('a window with no percent says «нет данных» and draws an empty bar, never a full one', () => {
    const now = at('2026-11-20T10:00:00');
    const [five, week] = limitLines(limitsFor(overview(null), 'claude-code'), now);
    expect(five).toMatchObject({text: '5 часов: нет данных · сброс в 18:20', percent: null, fill: 0, state: 'unknown', tone: 'accent'});
    expect(week).toMatchObject({fill: 31, state: 'value'});
    expect(limitLines(limitsFor(overview(null, {exhausted: true}), 'claude-code'), now)[0]).toMatchObject({text: '5 часов: исчерпан · сброс в 18:20', fill: 100, state: 'exhausted', tone: 'danger'});
  });
  it('a window whose reset has passed is not 0 and not a stale bar: «нет данных» and when it reset', () => {
    const later = at('2026-11-20T19:00:00');
    const [five] = limitLines(limitsFor(overview(92, {exhausted: true}), 'claude-code'), later);
    expect(five).toMatchObject({text: '5 часов: нет данных · сброс был в 18:20', percent: null, fill: 0, state: 'expired'});
    // the chip does not follow a window that already reset, nor a window with no data
    expect(limitChip(limitsFor(overview(92, {exhausted: true}), 'claude-code'), later)).toBeNull();
    expect(limitChip(limitsFor(overview(null), 'claude-code'), at('2026-11-20T10:00:00'))).toBeNull();
  });
  it('the chip follows a provider that refuses requests until a moment in the future', () => {
    const now = at('2026-11-20T10:00:00'), info = {...limitsFor(overview(null), 'claude-code')!, blockedUntil: at('2026-11-20T11:30:00')};
    expect(limitChip(info, now)).toEqual({text: 'Лимит 100%', tone: 'danger'});
    expect(limitChip({...info, blockedUntil: at('2026-11-20T09:00:00')}, now)).toBeNull();
  });
  it('windowCurrent: no reset time or one ahead is current', () => {
    expect(windowCurrent({resetsAt: null}, 5)).toBe(true); expect(windowCurrent({resetsAt: 10}, 5)).toBe(true); expect(windowCurrent({resetsAt: 5}, 5)).toBe(false);
  });
});
