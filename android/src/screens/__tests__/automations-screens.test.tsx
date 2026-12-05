import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockToast = {show: jest.fn()};
const mockCreate = jest.fn();
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null, error: '', loading: false, refreshing: false, reload: jest.fn()})}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));
jest.mock('../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../gora/automations', () => ({...jest.requireActual('../../gora/automations'), get automationsApi() {return {create: mockCreate};}}));

import {AutomationsList} from '../automations/AutomationsScreen';
import {AutomationDetailView, CAPPED_TEXT} from '../automations/AutomationDetail';
import {TemplateSheet} from '../automations/TemplateSheet';
import {FIXTURE} from '../../../preview/kit-automations';
import {toRuns} from '../../gora/automations';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (trees.length) trees.pop()!.unmount();}); jest.useRealTimers();});
beforeEach(() => {jest.useFakeTimers(); mockCreate.mockReset(); mockToast.show.mockReset();});
const mount = (el: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(el); trees.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const same = (label: unknown, text: string) => typeof label === 'string' && (label === text || label.startsWith(text + '.'));
const press = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => same(node.props.accessibilityLabel, label) && (typeof node.props.onPress === 'function' || typeof node.props.onValueChange === 'function'))[0];
const has = (all: string[], ...words: string[]) => words.every(word => all.some(line => line === word || line.startsWith(word)));
const now = Date.now();

describe('P6 list', () => {
  it('rows show the name, when it runs next and the last result; paused ones sit under their own label', () => {
    const all = texts(mount(<AutomationsList items={FIXTURE} now={now} onOpen={jest.fn()}/>));
    expect(has(all, 'Утренняя сводка', 'На паузе', 'Работают')).toBe(true);
    expect(all.some(line => line.startsWith('Следующий запуск:') && line.includes('Готово ·'))).toBe(true);
    expect(has(all, 'Выполняется', 'Ошибка', 'Остановлена')).toBe(true);
  });
  it('a tap opens the automation', () => {
    const onOpen = jest.fn();
    const tree = mount(<AutomationsList items={FIXTURE} now={now} onOpen={onOpen}/>);
    act(() => press(tree, 'Утренняя сводка').props.onPress());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({id: 'a1'}));
  });
});

describe('P6 detail', () => {
  const runs = toRuns([{id: 'r1', status: 'done', startedAt: now - 3600000, durationMs: 95000, chatId: 'c1', result: 'Две встречи сегодня.'}, {id: 'r2', status: 'failed', startedAt: now - 86400000 * 2, durationMs: 8000, chatId: null, result: 'Лимит закончился.'}]);
  const view = (patch: object = {}) => mount(<AutomationDetailView item={FIXTURE[0]!} runs={runs} now={now} canWrite active busy={false} starting={false} onToggle={jest.fn()} onRunNow={jest.fn()} onDelete={jest.fn()} onOpenRun={jest.fn()} {...patch}/>);
  it('shows the schedule in words, the history, the switch, «Запустить сейчас» and delete for the owner', () => {
    const tree = view(), all = texts(tree);
    expect(has(all, 'Ежедневно в 7:30', 'Запуски', 'Две встречи сегодня.', 'Готово', 'Ошибка', 'Включена', 'Удалить автоматизацию')).toBe(true);
    expect(press(tree, 'Запустить сейчас')).toBeTruthy();
  });
  it('the switch, run now and delete call back; a run with a chat opens it, one without is not a button', () => {
    const onToggle = jest.fn(), onRunNow = jest.fn(), onOpenRun = jest.fn(), tree = view({onToggle, onRunNow, onOpenRun});
    act(() => press(tree, 'Включена').props.onPress());
    expect(onToggle).toHaveBeenCalledWith(false);
    act(() => press(tree, 'Запустить сейчас').props.onPress()); expect(onRunNow).toHaveBeenCalled();
    const byText = (word: string) => tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.includes(word) && node.props.accessibilityLabel.startsWith('сегодня') || (typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.includes(word) && node.props.accessibilityLabel.includes(' · ')));
    const withChat = byText('Две встречи').filter(node => typeof node.props.onPress === 'function'), noChat = byText('Лимит закончился').filter(node => typeof node.props.onPress === 'function');
    expect(noChat).toHaveLength(0); expect(withChat.length).toBeGreaterThan(0);
    act(() => withChat[0]!.props.onPress()); expect(onOpenRun).toHaveBeenCalledWith(expect.objectContaining({id: 'r1'}));
  });
  it('a reader sees the history and a locked line, but no switch, no run, no delete', () => {
    const tree = view({canWrite: false}), all = texts(tree);
    expect(all).toContain('Автоматизации меняет владелец'); expect(all).toContain('Две встречи сегодня.');
    expect(all).not.toContain('Включена'); expect(all).not.toContain('Удалить автоматизацию');
    expect(press(tree, 'Запустить сейчас')).toBeUndefined();
  });
  it('an automation that stopped itself says so and why', () => {
    const tree = mount(<AutomationDetailView item={FIXTURE[5]!} runs={[]} now={now} canWrite active={false} busy={false} starting={false} onToggle={jest.fn()} onRunNow={jest.fn()} onDelete={jest.fn()} onOpenRun={jest.fn()}/>), all = texts(tree);
    expect(all).toContain(CAPPED_TEXT); expect(all).toContain('Запусков ещё не было.');
    expect(all.some(line => line.includes('Заканчивается на …x7kq'))).toBe(true);
  });
  it('the history still loading is a quiet line, not an error', () => {
    expect(texts(view({runs: null}))).toContain('Загрузка…');
  });
});

describe('P6 template sheet', () => {
  it('lists the templates, a tap opens the few fields, «Создать» sends one automations.create', async () => {
    mockCreate.mockResolvedValue({ok: true, value: {id: 'new'}});
    const onCreated = jest.fn();
    const tree = mount(<TemplateSheet visible onClose={jest.fn()} onCreated={onCreated}/>);
    expect(has(texts(tree), 'Утренняя сводка', 'Итоги дня', 'Отчёт за неделю', 'Новые файлы в папке', 'Проверка с напоминанием')).toBe(true);
    act(() => press(tree, 'Утренняя сводка').props.onPress());
    expect(texts(tree)).toEqual(expect.arrayContaining(['Название', 'Что сделать', 'Время']));
    await act(async () => {press(tree, 'Создать').props.onPress();});
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({name: 'Утренняя сводка', target: {kind: 'hub'}, trigger: {kind: 'schedule', schedule: {kind: 'daily', time: '07:30'}}, engine: null});
    expect(onCreated).toHaveBeenCalledWith({id: 'new'});
  });
  it('an empty folder stops «Создать» and says why', async () => {
    const tree = mount(<TemplateSheet visible onClose={jest.fn()} onCreated={jest.fn()} initialId="watchFolder"/>);
    await act(async () => {press(tree, 'Создать').props.onPress();});
    expect(mockCreate).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('Укажите папку.');
  });
  it('a refusal stays on the sheet with a calm toast', async () => {
    mockCreate.mockResolvedValue({ok: false, missing: false, error: {code: 'FORBIDDEN'}});
    const onCreated = jest.fn(), tree = mount(<TemplateSheet visible onClose={jest.fn()} onCreated={onCreated} initialId="eveningReview"/>);
    await act(async () => {press(tree, 'Создать').props.onPress();});
    expect(onCreated).not.toHaveBeenCalled();
    expect(mockToast.show).toHaveBeenCalledWith('Менять автоматизации может только владелец', 'error');
  });
});
