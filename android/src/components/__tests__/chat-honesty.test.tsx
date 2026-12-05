import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';
import {AgentNoteRow} from '../AgentNoteRow';
import {ContextMeter} from '../ContextMeter';
import {RunFailure} from '../RunFailure';
import {agentNoteOf} from '../../gora/agent-origin';
import {providerFailureOf} from '../../gora/chat-status';
import {contextMeterOf} from '../../gora/context-usage';

jest.mock('../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn(async () => true)}, errorCode: () => '', errorText: String, failureText: String}));
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => {jest.useFakeTimers();});
afterAll(() => {jest.clearAllTimers(); jest.useRealTimers();});

const flat = (node: unknown): string => Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const texts = (root: ReactTestInstance) => root.findAllByType(Text).map(node => flat(node.props.children)).join('|');
const buttons = (root: ReactTestInstance) => root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function');
const labelOf = (node: ReactTestInstance) => node.findAllByType(Text).map(item => flat(item.props.children)).join('');
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element);}); return tree;};

const jobNote = (status: string, extra: Record<string, unknown> = {}) => agentNoteOf({role: 'assistant', text: '[Gora] Background job: Разбор (finished)', metadata: {gora: 'service-job', serviceJob: {runId: 'r', kind: 'k', title: 'Разбор шагов', status, ...extra}}})!;

describe('AgentNoteRow for a background job', () => {
  it.each([['running', 'Работает'], ['done', 'Готово'], ['failed', 'Ошибка'], ['stopped', 'Остановлена']])('%s: one quiet line with its chip', (status, chip) => {
    const tree = mount(<AgentNoteRow note={jobNote(status)}/>);
    const all = texts(tree.root);
    expect(all).toContain('Фоновая задача');
    expect(all).toContain('Разбор шагов');
    expect(all).toContain(chip);
    expect(all).not.toMatch(/Background|\[Gora\]/);
  });
  it('a tap shows the summary and the reason', () => {
    const tree = mount(<AgentNoteRow note={jobNote('failed', {reason: 'не хватило места', summary: 'Успел 2 группы'})}/>);
    expect(texts(tree.root)).not.toContain('не хватило места');
    act(() => {buttons(tree.root)[0]!.props.onPress();});
    expect(texts(tree.root)).toContain('Успел 2 группы');
    expect(texts(tree.root)).toContain('Причина: не хватило места');
  });
  it('a note with nothing to open adds no empty block under it', () => {
    const tree = mount(<AgentNoteRow note={jobNote('running')}/>);
    const before = tree.root.findAllByType(Text).length;
    act(() => {buttons(tree.root)[0]!.props.onPress();});
    expect(tree.root.findAllByType(Text).length).toBe(before);
  });
});

describe('RunFailure for a provider error', () => {
  const credit = providerFailureOf('[Outrun code: 402] Insufficient credits: the minimum for this request is $0.04, currently available $0.02.')!;
  it('shows one Russian reason with the amounts and «Сменить модель»; the raw English is behind «Подробнее»', () => {
    const tree = mount(<RunFailure reason={credit.failure.reason} details={credit.details} onRetry={jest.fn()} onChangeModel={jest.fn()}/>);
    expect(texts(tree.root)).toContain('нужно $0.04, доступно $0.02');
    expect(texts(tree.root)).toContain('Сменить модель');
    expect(texts(tree.root)).not.toContain('Insufficient');
    act(() => {buttons(tree.root).find(node => labelOf(node) === 'Подробнее')!.props.onPress();});
    expect(texts(tree.root)).toContain('Insufficient credits');
  });
  it('a bad key offers «Открыть Провайдеры»; a rate limit offers «Повторить позже»', () => {
    const open = jest.fn(), retry = jest.fn();
    const auth = mount(<RunFailure reason="Провайдер не принял ключ API." onOpenProviders={open}/>);
    act(() => {buttons(auth.root).find(node => labelOf(node) === 'Открыть Провайдеры')!.props.onPress();});
    expect(open).toHaveBeenCalled();
    const rate = mount(<RunFailure reason="Подождите." onRetry={retry} retryLabel="Повторить позже"/>);
    expect(texts(rate.root)).toContain('Повторить позже');
  });
});

describe('ContextMeter', () => {
  const meter = (tokens: number) => contextMeterOf([{role: 'assistant', metadata: {contextTokens: tokens, modelContextWindow: 200_000} as never}], 'claude-code')!;
  it('is a small percent; a tap opens the sheet with the tokens', () => {
    const tree = mount(<ContextMeter value={meter(84_000)}/>);
    expect(texts(tree.root)).toContain('42%');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Контекст беседы заполнен на 42 процентов').length).toBeGreaterThan(0);
    act(() => {buttons(tree.root)[0]!.props.onPress();});
    expect(texts(tree.root)).toContain('Занято 84 тыс. из 200 тыс. токенов, 42%.');
  });
  it('turns to advice near the limit and when full', () => {
    expect(texts(mount(<ContextMeter value={meter(170_000)} initiallyOpen/>).root)).toContain('Беседа заполняется');
    expect(texts(mount(<ContextMeter value={meter(196_000)} initiallyOpen/>).root)).toContain('Места почти нет');
  });
  it('says «около» when the window is a guess', () => {
    const guess = contextMeterOf([{role: 'assistant', metadata: {inputTokens: 100_000} as never}], 'claude-code')!;
    expect(texts(mount(<ContextMeter value={guess} initiallyOpen/>).root)).toContain('Занято около 100 тыс. из 200 тыс.');
  });
});
