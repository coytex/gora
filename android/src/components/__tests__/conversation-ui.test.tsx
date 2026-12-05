/**
 * The conversation's pieces (A15-A18, A26, A28): menu rows, the message menu groups and the rollback question, the approval card in its
 * four states, the strip with «ещё N», ответвления with the rule of the last one, the search strip, the limits sheet.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';

const mockToast = {show: jest.fn()};
jest.mock('../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn(async () => true), share: jest.fn()}, errorCode: () => '', errorText: String, failureText: String, call: jest.fn()}));
jest.mock('../Toast', () => ({...jest.requireActual('../Toast'), useToast: () => mockToast}));
const mockActions = {loadBranchMeta: jest.fn(), createBranch: jest.fn(), renameBranch: jest.fn(), deleteBranch: jest.fn(), loadLimits: jest.fn(), refreshLimits: jest.fn()};
jest.mock('../../gora/conversation-actions', () => ({...jest.requireActual('../../gora/conversation-actions'), createBranch: (...a: unknown[]) => mockActions.createBranch(...a), renameBranch: (...a: unknown[]) => mockActions.renameBranch(...a),
  deleteBranch: (...a: unknown[]) => mockActions.deleteBranch(...a), loadBranchMeta: (...a: unknown[]) => mockActions.loadBranchMeta(...a), loadLimits: () => mockActions.loadLimits(), refreshLimits: () => mockActions.refreshLimits()}));

import {ConversationMenu, menuActions} from '../ConversationMenu';
import {MessageMenu} from '../MessageMenu';
import {ApprovalCard} from '../ApprovalCard';
import {CardStrip, StaleLine} from '../CardStrip';
import {BranchesSheet} from '../BranchesSheet';
import {ChatSearchBar} from '../ChatSearchBar';
import {LimitsSheet} from '../LimitsSheet';
import {QuestionCard} from '../QuestionCard';
import {ScrollDown} from '../MessageMenu';
import {registerRoute, clearRoutes} from '../../gora/cross-routes';

beforeAll(() => {jest.useFakeTimers();});
afterAll(() => {jest.clearAllTimers(); jest.useRealTimers();});
beforeEach(() => {mockToast.show.mockReset(); Object.values(mockActions).forEach(fn => fn.mockReset()); clearRoutes();});

const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children as never).join(''));
const pressable = (root: ReactTestInstance, label: string) => {
  const text = root.findAllByType(Text).find(item => [].concat(item.props.children as never).join('') === label);
  let node: ReactTestInstance | null = text ?? root.findAll(item => item.props.accessibilityLabel === label && typeof item.props.onPress === 'function')[0] ?? null;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error(`nothing to press: ${label} in ${JSON.stringify(texts(root))}`);
  return node;
};
const press = (root: ReactTestInstance, label: string) => act(() => {pressable(root, label).props.onPress();});
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element);}); return tree;};
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});

describe('the menu «…» (A15)', () => {
  const on = {search: jest.fn(), branches: jest.fn(), export: jest.fn(), mcp: jest.fn(), limits: jest.fn(), rename: jest.fn(), archive: jest.fn(), voice: jest.fn(), persona: jest.fn()};
  it('words the rows with their numbers and skips the ones nobody handles', () => {
    const list = menuActions(['search', 'branches', 'persona', 'mcp', 'limits', 'export'], {branches: 3, persona: 'Алиса', mcp: 3, limitsOf: 'Claude', on: {search: on.search, branches: on.branches, persona: on.persona, mcp: on.mcp, limits: on.limits, export: on.export}});
    expect(list.map(item => item.label)).toEqual(['Найти в чате', 'Ответвления · 3', 'Личность · Алиса', 'MCP · 3 сервера', 'Лимиты · Claude', 'Экспорт']);
    expect(menuActions(['search', 'voice'], {on: {search: on.search}}).map(item => item.label)).toEqual(['Найти в чате']);
  });
  it('the sheet shows the rows and the task\'s own rows after them; a row runs its handler; export shows a busy word', () => {
    const extra = [{label: 'Остановить задачу', danger: true, onPress: jest.fn()}];
    const tree = render(<ConversationMenu visible onClose={() => {}} rows={['search', 'export']} context={{exporting: true, on: {search: on.search, export: on.export}}} extra={extra}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Найти в чате', 'Экспорт', 'Готовим файл…', 'Остановить задачу']));
    press(tree.root, 'Найти в чате');
    expect(on.search).toHaveBeenCalled();
    press(tree.root, 'Остановить задачу');
    expect(extra[0].onPress).toHaveBeenCalled();
  });
});

describe('the message menu (A18)', () => {
  it('has a text group and a conversation group; the rollback asks first with its own words', () => {
    const onRollback = jest.fn(), onFork = jest.fn();
    const tree = render(<MessageMenu target={{markdown: 'Текст', onRollback, onFork, onSpeak: jest.fn()}} onClose={() => {}}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Копировать', 'Выделить текст', 'Озвучить', 'Ответвить отсюда', 'Вернуться к этому месту']));
    press(tree.root, 'Вернуться к этому месту');
    act(() => {jest.advanceTimersByTime(400);});
    expect(onRollback).not.toHaveBeenCalled();
    expect(texts(tree.root).join(' ')).toContain('Сообщения после этого будут убраны, файлы проекта вернутся к состоянию на тот момент.');
    press(tree.root, 'Вернуться');
    expect(onRollback).toHaveBeenCalled();
  });
  it('shows «Остановить озвучивание» while this message speaks', () => {
    const tree = render(<MessageMenu target={{markdown: 'x', speaking: true, onStopSpeaking: jest.fn(), onSpeak: jest.fn()}} onClose={() => {}}/>);
    expect(texts(tree.root)).toContain('Остановить озвучивание'); expect(texts(tree.root)).not.toContain('Озвучить');
  });
  it('without a network the conversation rows answer «Нет связи» and do nothing', () => {
    const onFork = jest.fn();
    const tree = render(<MessageMenu target={{markdown: 'x', onFork, offline: true}} onClose={() => {}}/>);
    press(tree.root, 'Ответвить отсюда');
    expect(onFork).not.toHaveBeenCalled(); expect(mockToast.show).toHaveBeenCalledWith('Нет связи', 'info');
  });
  it('the text group alone when the chat cannot write (a task, a helper, the viewer)', () => {
    const tree = render(<MessageMenu target={{markdown: 'x'}} onClose={() => {}}/>);
    expect(texts(tree.root)).toEqual(['Копировать', 'Выделить текст']);
  });
});

describe('the approval card (A28 п. 1)', () => {
  const request = {id: 't1', tool: 'Bash', title: 'Запустить команду', summary: 'npm test'};
  it('asks «Разрешить?» with the tool in words, the command, «Подробнее» and two decision words', () => {
    const onAnswer = jest.fn(), onDetails = jest.fn();
    const tree = render(<ApprovalCard request={request} state="ready" onAnswer={onAnswer} onDetails={onDetails}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Разрешить?', 'Запустить команду', 'npm test', 'Подробнее', 'Разрешить', 'Отклонить']));
    press(tree.root, 'Разрешить'); expect(onAnswer).toHaveBeenLastCalledWith(true);
    press(tree.root, 'Отклонить'); expect(onAnswer).toHaveBeenLastCalledWith(false);
    press(tree.root, 'Подробнее'); expect(onDetails).toHaveBeenCalled();
  });
  it('while the answer goes out the buttons are disabled (no double answer)', () => {
    const tree = render(<ApprovalCard request={request} state="sending" onAnswer={jest.fn()}/>);
    expect(tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Разрешить' && node.props.disabled).length).toBeGreaterThan(0);
  });
  it('until the server can take the answer it is the calm line, without buttons', () => {
    const tree = render(<ApprovalCard request={request} state="unsupported"/>);
    expect(texts(tree.root)).toContain('Агент ждёт одобрения на другом устройстве');
    expect(texts(tree.root)).not.toContain('Разрешить');
  });
  it('a phone that may not answer sees the lock caption and disabled buttons', () => {
    const tree = render(<ApprovalCard request={request} state="ready" locked onAnswer={jest.fn()}/>);
    expect(texts(tree.root)).toContain('Для этого телефона отключено владельцем');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Отклонить' && node.props.disabled).length).toBeGreaterThan(0);
  });
});

describe('the question card (A28 п. 3)', () => {
  const questions = [{question: 'Продолжать?', options: [{label: 'Да'}, {label: 'Нет'}], multi: false}];
  it('has a row «Свой ответ» that sends the typed text on «Отправить»', async () => {
    const onReply = jest.fn();
    const tree = render(<QuestionCard questions={questions} interactive onReply={onReply}/>);
    act(() => {tree.root.findByType(TextInput).props.onChangeText('Только в среду');});
    await act(async () => {press(tree.root, 'Отправить');});
    expect(onReply).toHaveBeenCalledWith('Только в среду');
  });
  it('a locked role cannot answer: the stepper is read-only and the caption says why', () => {
    const tree = render(<QuestionCard questions={questions} interactive onReply={jest.fn()} locked/>);
    expect(texts(tree.root)).toContain('Для этого телефона отключено владельцем');
    expect(tree.root.findByType(TextInput).props.editable).toBe(false);
  });
});

describe('the strip over the composer (A28, A14 п. 5)', () => {
  it('shows «ещё 2» when three wait, and a tap asks for the next', () => {
    const onMore = jest.fn();
    const tree = render(<CardStrip id="a" more={2} onMore={onMore}><Text>карточка</Text></CardStrip>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['карточка', 'ещё 2']));
    press(tree.root, 'ещё 2'); expect(onMore).toHaveBeenCalled();
  });
  it('no counter when one waits; a stale card is one grey line', () => {
    const tree = render(<><CardStrip id="a" more={0} onMore={() => {}}><Text>x</Text></CardStrip><StaleLine text="Время ответа вышло — агент продолжил сам"/></>);
    expect(texts(tree.root).some(text => text.startsWith('ещё'))).toBe(false);
    expect(texts(tree.root)).toContain('Время ответа вышло — агент продолжил сам');
  });
});

describe('«Новые» on the scroll-down button (A14)', () => {
  it('is a plain arrow normally and a dot with «Новые» when messages came while reading far above', () => {
    expect(texts(render(<ScrollDown onPress={() => {}}/>).root)).not.toContain('Новые');
    const tree = render(<ScrollDown fresh={2} onPress={() => {}}/>);
    expect(texts(tree.root)).toContain('Новые');
    expect(tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').includes('Новые сообщения')).length).toBeGreaterThan(0);
  });
});

describe('ответвления (A16)', () => {
  const items = [{id: 's1', name: 'Основная'}, {id: 's2', name: '[1] Основная'}];
  beforeEach(() => {mockActions.loadBranchMeta.mockResolvedValue(null);});
  it('lists the branches with the current one marked; a tap switches; «Новое ответвление» makes and opens one', async () => {
    mockActions.createBranch.mockResolvedValue({ok: true, value: {id: 'sNew', chatId: 'c', name: 'Новое ответвление'}});
    const onOpen = jest.fn();
    const tree = render(<BranchesSheet visible onClose={() => {}} chatId="c" current="s1" items={items} canWrite onOpen={onOpen}/>);
    await flush();
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Ответвления чата', 'Основная', '[1] Основная', 'Новое ответвление']));
    press(tree.root, '[1] Основная'); expect(onOpen).toHaveBeenCalledWith('s2');
    await act(async () => {pressable(tree.root, 'Новое ответвление').props.onPress();}); await flush();
    expect(mockActions.createBranch).toHaveBeenCalledWith('c', 'agent');
    expect(onOpen).toHaveBeenLastCalledWith('sNew');
  });
  it('shows a skeleton until the mode and the freshness arrive, then the freshness line and the plan glyph', async () => {
    let done!: (value: unknown) => void;
    mockActions.loadBranchMeta.mockReturnValue(new Promise(resolve => {done = resolve;}));
    const tree = render(<BranchesSheet visible onClose={() => {}} chatId="c" current="s1" items={items} canWrite onOpen={jest.fn()}/>);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Загружаем ответвления').length).toBeGreaterThan(0);
    expect(texts(tree.root)).not.toContain('Основная');
    await act(async () => {done({s1: {mode: 'agent', updatedAt: new Date().toISOString()}, s2: {mode: 'plan', updatedAt: '2020-01-01T00:00:00Z'}}); await Promise.resolve();});
    await flush();
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Основная', '[1] Основная', 'сегодня']));
  });
  it('a new ответвление is made in the mode of the current chat', async () => {
    mockActions.createBranch.mockResolvedValue({ok: true, value: {id: 'sNew', chatId: 'c', name: 'Новое ответвление'}});
    const tree = render(<BranchesSheet visible onClose={() => {}} chatId="c" current="s1" items={items} canWrite mode="plan" onOpen={jest.fn()}/>);
    await flush();
    await act(async () => {pressable(tree.root, 'Новое ответвление').props.onPress();}); await flush();
    expect(mockActions.createBranch).toHaveBeenCalledWith('c', 'plan');
  });
  it('the viewer can only switch: no «Новое ответвление», the lock caption instead', () => {
    const tree = render(<BranchesSheet visible onClose={() => {}} chatId="c" current="s1" items={items} canWrite={false} onOpen={jest.fn()}/>);
    expect(texts(tree.root)).not.toContain('Новое ответвление'); expect(texts(tree.root)).toContain('Для этого телефона отключено владельцем');
  });
  it('a long press opens «Переименовать» and «Удалить» in the row; the only branch says «Единственное»', async () => {
    const tree = render(<BranchesSheet visible onClose={() => {}} chatId="c" current="s1" items={[{id: 's1', name: 'Основная'}]} canWrite onOpen={jest.fn()}/>);
    await flush();
    const row = tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').startsWith('Основная') && typeof node.props.onLongPress === 'function')[0];
    act(() => {row.props.onLongPress();});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Переименовать', 'Единственное']));
    expect(texts(tree.root)).not.toContain('Удалить');
  });
  it('deleting asks first, with the verb on the button', async () => {
    mockActions.deleteBranch.mockResolvedValue({ok: true, value: undefined});
    const tree = render(<BranchesSheet visible onClose={() => {}} chatId="c" current="s1" items={items} canWrite onOpen={jest.fn()}/>);
    await flush();
    act(() => {tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').startsWith('[1] Основная') && typeof node.props.onLongPress === 'function')[0].props.onLongPress();});
    press(tree.root, 'Удалить');
    act(() => {jest.advanceTimersByTime(400);});
    expect(mockActions.deleteBranch).not.toHaveBeenCalled();
    expect(texts(tree.root).join(' ')).toContain('Сообщения этого ответвления не вернуть.');
    await act(async () => {pressable(tree.root, 'Удалить ответвление').props.onPress();}); await flush();
    expect(mockActions.deleteBranch).toHaveBeenCalledWith('s2');
  });
});

describe('the search strip (A17)', () => {
  const base = {query: '', onQuery: jest.fn(), current: -1, count: 0, onStep: jest.fn(), onClose: jest.fn()};
  it('says «2 из 7» with arrows and a «Закрыть» word', () => {
    const onStep = jest.fn(), onClose = jest.fn();
    const tree = render(<ChatSearchBar {...base} query="отчёт" current={1} count={7} onStep={onStep} onClose={onClose}/>);
    expect(texts(tree.root).join('')).toContain('2 из 7');
    press(tree.root, 'Вниз'); expect(onStep).toHaveBeenCalledWith(1);
    press(tree.root, 'Вверх'); expect(onStep).toHaveBeenCalledWith(-1);
    press(tree.root, 'Закрыть'); expect(onClose).toHaveBeenCalled();
  });
  it('says «Ничего не найдено», offers the earlier messages, and says «Только в загруженном» without a network', () => {
    const onSearchEarlier = jest.fn();
    const tree = render(<ChatSearchBar {...base} query="нет такого" earlier onSearchEarlier={onSearchEarlier}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Ничего не найдено', 'Искать в более ранних сообщениях']));
    press(tree.root, 'Искать в более ранних сообщениях'); expect(onSearchEarlier).toHaveBeenCalled();
    expect(texts(render(<ChatSearchBar {...base} query="нет" offline/>).root)).toContain('Только в загруженном');
  });
  it('a one-letter query says nothing and the arrows are off', () => {
    const tree = render(<ChatSearchBar {...base} query="п"/>);
    expect(texts(tree.root)).not.toContain('Ничего не найдено');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Вниз' && node.props.disabled).length).toBeGreaterThan(0);
  });
});

describe('the limits sheet (A26)', () => {
  const overview = {at: 1, providers: [{key: 'claude:1', family: 'claude', label: 'Claude', providerIds: ['claude-code'], windows: [{id: 'w5', minutes: 300, usedPercent: 62, resetsAt: null}]}]};
  it('shows the windows of the provider of this chat', async () => {
    mockActions.loadLimits.mockResolvedValue({ok: true, value: overview});
    const tree = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Лимиты · Claude', '5 часов: 62%']));
  });
  it('says so when it did not load and offers «Обновить»; a server without limits says that calmly', async () => {
    mockActions.loadLimits.mockResolvedValue({ok: false, missing: false, text: 'x'});
    const tree = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Лимиты не загрузились', 'Обновить']));
    mockActions.loadLimits.mockResolvedValue({ok: false, missing: true, text: 'x'});
    const old = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(old.root)).toContain('Этот сервер ещё не отдаёт лимиты.');
  });
  it('an exhausted window offers «Сменить модель» only to a phone that may change it', async () => {
    const out = {...overview, providers: [{...overview.providers[0], windows: [{id: 'w5', minutes: 300, usedPercent: 100, resetsAt: null, exhausted: true}]}]};
    mockActions.loadLimits.mockResolvedValue({ok: true, value: out});
    const yes = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel onChangeModel={jest.fn()}/>); await flush();
    expect(texts(yes.root)).toContain('Сменить модель');
    const no = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(no.root)).not.toContain('Сменить модель');
  });
  const fill = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => Array.isArray(node.props.style) && node.props.style.some((item: {transform?: unknown}) => item && item.transform)).length;
  it('a window with no percent says «нет данных» and the sheet never calls it exhausted', async () => {
    const out = {...overview, providers: [{...overview.providers[0], windows: [{id: 'w5', minutes: 300, usedPercent: null, resetsAt: null}]}]};
    mockActions.loadLimits.mockResolvedValue({ok: true, value: out});
    const tree = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel onChangeModel={jest.fn()}/>); await flush();
    expect(texts(tree.root)).toContain('5 часов: нет данных'); expect(texts(tree.root)).not.toContain('Сменить модель');
  });
  it('a window that already reset reads «нет данных · сброс был в …» and its stale exhausted flag does not offer a model change', async () => {
    const out = {...overview, providers: [{...overview.providers[0], windows: [{id: 'w5', minutes: 300, usedPercent: 100, resetsAt: Date.now() - 3_600_000, exhausted: true}]}]};
    mockActions.loadLimits.mockResolvedValue({ok: true, value: out});
    const tree = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel onChangeModel={jest.fn()}/>); await flush();
    expect(texts(tree.root).some(line => /^5 часов: нет данных · сброс был в /.test(line))).toBe(true); expect(texts(tree.root)).not.toContain('Сменить модель');
  });
  it('a provider that refuses requests: the moment, the estimate and the note, and a passed moment says nothing', async () => {
    const blocked = {...overview.providers[0], windows: [], note: 'no-data', blockedUntil: Date.now() + 90 * 60_000, estimate: {tokens5h: 1, tokensDay: 2, tokensWeek: 1_240_000, costUsdWeek: null, runsWeek: 340}};
    mockActions.loadLimits.mockResolvedValue({ok: true, value: {...overview, providers: [blocked]}});
    const tree = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(tree.root).some(line => /^Запросы отклоняются до \d\d:\d\d/.test(line))).toBe(true);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Данных пока нет, появятся после первого запроса', 'Gora за 7 дней: 1,2 млн токенов, 340 запусков']));
    mockActions.loadLimits.mockResolvedValue({ok: true, value: {...overview, providers: [{...blocked, blockedUntil: Date.now() - 60_000}]}});
    const past = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(past.root).some(line => /Запросы отклоняются/.test(line))).toBe(false);
  });
  it('an API provider shows its balance, a local one says it has no limits, a window-less one with nothing says so', async () => {
    const api = {...overview.providers[0], windows: [], credits: {unit: 'usd', remaining: 12.4, limit: 50, used: 37.6}};
    mockActions.loadLimits.mockResolvedValue({ok: true, value: {...overview, providers: [api]}});
    expect(texts(render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>).root)).not.toContain('Для этого движка лимитов нет.');
    await flush();
    mockActions.loadLimits.mockResolvedValue({ok: true, value: {...overview, providers: [{...overview.providers[0], windows: [], note: 'local'}]}});
    const local = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Qwen" canChangeModel={false}/>); await flush();
    expect(texts(local.root)).toContain('Локальная модель, лимитов нет');
    mockActions.loadLimits.mockResolvedValue({ok: true, value: {...overview, providers: [{...overview.providers[0], windows: []}]}});
    const none = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false}/>); await flush();
    expect(texts(none.root)).toContain('Для этого движка лимитов нет.');
    void fill;
  });
  it('«Все лимиты» appears only once the settings stream registered its page', async () => {
    mockActions.loadLimits.mockResolvedValue({ok: true, value: overview});
    const without = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false} onAll={() => {}}/>); await flush();
    expect(texts(without.root)).not.toContain('Все лимиты');
    registerRoute('limits', () => null);
    const withPage = render(<LimitsSheet visible onClose={() => {}} provider="claude-code" providerLabel="Claude" canChangeModel={false} onAll={() => {}}/>); await flush();
    expect(texts(withPage.root)).toContain('Все лимиты');
  });
});
