import {ApiError} from '../contracts/errors';
import {resetCapabilities} from '../capabilities';
import type {GoalBoardView, McpServerRow} from '../contracts';

const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));
import {extractPlan, goalLine, goalDot, launchLabel, loadMcp, mcpGroups, mcpServerLine, mcpSheetSubtitle, mcpSummary, normalizeMcp, passportRows, passportValueLine, planAnswered, planSlice, planTitle, resultsLine, terminalLine, unansweredQuestions} from '../project-hub';

const plan = (text: string) => ({role: 'assistant', parts: [{type: 'text', text: 'Готово'}, {type: 'tool-ExitPlanMode', input: {plan: text}, output: {}}]});
describe('B18 lines', () => {
  it('Результаты: how many versions wait, «Всё решено», «Пока нет»', () => {
    expect(resultsLine(1, true)).toBe('1 версия ждёт решения');
    expect(resultsLine(2, true)).toBe('2 версии ждут решения');
    expect(resultsLine(5, true)).toBe('5 версий ждут решения');
    expect(resultsLine(0, true)).toBe('Всё решено');
    expect(resultsLine(0, false)).toBe('Пока нет');
  });
  it('Цель проекта: not set, inspecting, progress with who waits, all done', () => {
    const board = (patch: Partial<GoalBoardView>) => ({goal: 'g', phase: 'ready', chatId: null, questions: [], answered: true, items: [], total: 8, done: 3, needYou: 2, working: 1, startable: 4, ...patch}) as GoalBoardView;
    expect(goalLine(null)).toBe('Не задана');
    expect(goalLine(board({phase: 'none'}))).toBe('Не задана');
    expect(goalLine(board({phase: 'inspecting'}))).toBe('Агент осматривает проект');
    expect(goalLine(board({}))).toBe('3 из 8 · 2 ждут тебя');
    expect(goalLine(board({needYou: 1}))).toBe('3 из 8 · 1 ждёт тебя');
    expect(goalLine(board({needYou: 0}))).toBe('3 из 8');
    expect(goalLine(board({phase: 'clear'}))).toBe('Всё сделано');
    expect(launchLabel(board({}))).toBe('Запустить всё');
    expect(launchLabel(board({phase: 'launched'}))).toBe('Запустить оставшиеся 4');
    expect(launchLabel(board({startable: 0}))).toBeNull();
    expect(goalDot({problem: true, state: 'working'} as GoalBoardView['items'][number])).toBe('failed');
    expect(goalDot({problem: false, state: 'you'} as GoalBoardView['items'][number])).toBe('waiting');
    expect(unansweredQuestions({questions: [{id: 'a', label: '', hint: '', field: null, answer: ''}, {id: 'b', label: '', hint: '', field: null, answer: 'да'}]})).toHaveLength(1);
  });
  it('Терминал: a session or none', () => {
    expect(terminalLine([{paneId: 'mobile:p', cwd: '/p', lastActive: 1}])).toBe('Сеанс запущен');
    expect(terminalLine([])).toBe('Нет сеанса');
    expect(terminalLine(null)).toBe('Нет сеанса');
  });
});

describe('B19 the plan of a sub-chat', () => {
  it('takes the newest plan, from the JSON text too, and names it by its first line', () => {
    const messages = [plan('# Старый\nшаг'), {role: 'user', parts: []}, plan('## Новый план\n\n- шаг 1')];
    expect(extractPlan(messages)).toBe('## Новый план\n\n- шаг 1');
    expect(extractPlan(JSON.stringify(messages))).toBe('## Новый план\n\n- шаг 1');
    expect(extractPlan('не json')).toBeNull();
    expect(extractPlan([{role: 'assistant', parts: [{type: 'text', text: 'нет'}]}])).toBeNull();
    expect(planTitle('## Новый **план**\n\n- шаг')).toBe('Новый план');
    expect(planTitle(null)).toBe('План');
  });
  it('a plan answered by a later user message is «собран»; one still last is waiting', () => {
    expect(planAnswered([plan('p')])).toBe(false);
    expect(planAnswered([plan('p'), {role: 'user', parts: []}])).toBe(true);
    expect(planAnswered([])).toBe(false);
  });
  it('a big plan is shown in parts of sixty blocks, a small one whole', () => {
    expect(planSlice('коротко', 1)).toEqual({text: 'коротко', more: false});
    const big = Array.from({length: 130}, (_, index) => `блок ${index} ${'x'.repeat(1000)}`).join('\n\n');
    const first = planSlice(big, 1);
    expect(first.more).toBe(true);
    expect(first.text.split('\n\n')).toHaveLength(60);
    expect(planSlice(big, 3).more).toBe(false);
  });
});

describe('B25 the passport is drawn by the schema of the server', () => {
  it('with a schema: its labels and its order, a field it does not name is not drawn', () => {
    const rows = passportRows({schema: {fields: [{key: 'b', label: 'Второе', hint: 'пояснение'}, {key: 'a', label: 'Первое'}]}, a: 'x', b: 'y', hidden: 'z', updatedAt: 5});
    expect(rows).toEqual([{key: 'b', label: 'Второе', value: 'y', hint: 'пояснение'}, {key: 'a', label: 'Первое', value: 'x', hint: undefined}]);
  });
  it('without a schema: the answer\'s own string fields in their order, never updatedAt; the phone has no field of its own', () => {
    const rows = passportRows({alpha_beta: 'v', gamma: '', updatedAt: 9, nested: {a: 1}});
    expect(rows.map(row => row.key)).toEqual(['alpha_beta', 'gamma']);
    expect(rows[0].label).toBe('Alpha beta');
    expect(passportRows(null)).toEqual([]);
    expect(passportValueLine('')).toBe('Не указано');
    expect(passportValueLine('  а\n\nб  ')).toBe('а б');
  });
});

const server = (patch: Partial<McpServerRow>): McpServerRow => ({transport: 'stdio', ref: {engine: 'claude', origin: '__global__', name: 'blender'}, source: 'global', status: 'connected', ...patch});
describe('B20 / S1 mcp.overview', () => {
  beforeEach(() => {mockCall.mockReset(); resetCapabilities();});
  it('keeps only what the phone draws: no env, no url, no args, no credentials survive the normalising', () => {
    const raw = {servers: [{ref: {engine: 'codex', origin: '/p', name: 'db'}, source: 'project', status: 'needs-auth', toolsCount: 12, env: {TOKEN: 'secret-value'}, url: 'https://x.invalid/?t=secret', args: ['--key', 'secret'], credentials: [{mask: '••••'}], envNames: ['TOKEN']}, {ref: {name: ''}}, {status: 'connected'}], pendingPluginApprovals: [{a: 1}]};
    const overview = normalizeMcp(raw);
    expect(overview.servers).toHaveLength(1);
    expect(JSON.stringify(overview)).not.toMatch(/secret|TOKEN|x\.invalid/u);
    expect(overview.servers[0]).toMatchObject({status: 'needs-auth', source: 'project', toolsCount: 12, ref: {engine: 'codex', name: 'db'}});
    expect(normalizeMcp({servers: [{ref: {name: 'x'}, status: 'weird'}]}).servers[0].status).toBe('unknown');
    expect(normalizeMcp(undefined).servers).toEqual([]);
  });
  it('the row of the hub: «3 сервера · 1 требует входа», the worst dot, «Не подключено» for none', () => {
    expect(mcpSummary([])).toMatchObject({line: 'Не подключено', dot: null});
    expect(mcpSummary([server({}), server({status: 'needs-auth'}), server({status: 'connected'})])).toMatchObject({line: '3 сервера · 1 требует входа', dot: 'auth'});
    expect(mcpSummary([server({status: 'failed'}), server({})]).dot).toBe('failed');
    expect(mcpSummary([server({status: 'disabled'})]).dot).toBe('off');
    expect(mcpSummary([server({})]).dot).toBeNull();
    expect(mcpSheetSubtitle([server({}), server({status: 'needs-auth'})])).toBe('2 сервера · 1 требует входа · по настройкам');
  });
  it('a row says «Нужен вход» / «Не отвечает» / «Выключен», else tools and whose it is (the sheet never claims «работает»)', () => {
    expect(mcpServerLine(server({status: 'needs-auth'}))).toBe('Нужен вход');
    expect(mcpServerLine(server({status: 'failed'}))).toBe('Не отвечает');
    expect(mcpServerLine(server({status: 'disabled'}))).toBe('Выключен');
    expect(mcpServerLine(server({toolsCount: 12}))).toBe('12 инструментов · общий');
    expect(mcpServerLine(server({source: 'project', toolsCount: 1}))).toBe('1 инструмент · этого проекта');
    expect(mcpServerLine(server({source: 'plugin', pluginName: 'Superpowers'}))).toBe('из плагина Superpowers');
    expect(mcpServerLine(server({status: 'unknown'}))).not.toMatch(/работает|подключ/iu);
  });
  it('groups by origin, in a fixed order, empty groups left out', () => {
    const groups = mcpGroups([server({source: 'plugin'}), server({source: 'project'}), server({})]);
    expect(groups.map(group => group.title)).toEqual(['Этого проекта', 'Общие', 'Из плагинов']);
  });
  it('a server without the procedure is a calm «missing», a refusal is «forbidden», anything else an error; no secret is requested as a fallback', async () => {
    mockCall.mockRejectedValueOnce(new ApiError('PROCEDURE_MISSING', 'mcp.overview'));
    expect(await loadMcp('p1')).toEqual({state: 'missing'});
    mockCall.mockRejectedValueOnce(new ApiError('DEVICE_ROLE_FORBIDDEN', 'mcp.overview', 'area=settings'));
    expect(await loadMcp('p1')).toEqual({state: 'forbidden'});
    mockCall.mockRejectedValueOnce(new ApiError('NETWORK_UNCERTAIN'));
    expect(await loadMcp('p1')).toEqual({state: 'error', code: 'NETWORK_UNCERTAIN'});
    mockCall.mockResolvedValueOnce({servers: [{ref: {name: 'a'}, status: 'connected'}]});
    expect((await loadMcp('p1')).state).toBe('ok');
    expect(mockCall.mock.calls.every(callArgs => callArgs[0] === 'mcp.overview')).toBe(true);
  });
});
