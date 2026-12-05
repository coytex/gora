/**
 * mobile/agent-log, readable steps: the sheet scrolls by itself (no nested scrollers), shows the command and not the engine envelope,
 * a long text is cut with «Показать полностью», a failed run names its error, a long user prompt folds.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {ScrollView, Text} from 'react-native';
import type {MessageDetail} from '../../gora/contracts';
import {stepsOf, type ToolStep} from '../../gora/tool-steps';

jest.mock('../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn(async () => true)}, errorCode: () => '', errorText: String, failureText: String}));

import {ToolLog, ToolSheet} from '../ToolStep';
import {AnswerCard, UserBubble} from '../AnswerCard';
import {t} from '../../ai-text';

beforeAll(() => {jest.useFakeTimers();});
afterAll(() => {jest.clearAllTimers(); jest.useRealTimers();});

const tool = (id: string, label: string, input: unknown, output?: unknown, extra: Partial<MessageDetail> = {}): MessageDetail => ({
  id, kind: 'tool', label, state: extra.state ?? (output !== undefined ? 'output-available' : 'input-available'), part: extra.part ?? 0, parent: extra.parent,
  text: [`Вход: ${JSON.stringify(input)}`, output !== undefined ? `Результат: ${JSON.stringify(output)}` : ''].filter(Boolean).join('\n'),
});
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children as never).join(''));
const press = (root: ReactTestInstance, label: string) => {
  const text = root.findAllByType(Text).find(item => [].concat(item.props.children as never).join('') === label);
  if (!text) throw new Error('no text ' + label + ' in ' + JSON.stringify(texts(root)));
  let node: ReactTestInstance | null = text;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  act(() => {node!.props.onPress();});
};
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element);}); return tree;};
const one = (detail: MessageDetail) => stepsOf([detail])[0] as ToolStep;
const sheet = (step: ToolStep) => render(<ToolSheet step={step} visible onClose={() => {}}/>);

describe('the step sheet scrolls', () => {
  it('only the sheet itself is a scroller: no vertical or horizontal ScrollView inside the code blocks', () => {
    const tree = sheet(one(tool('a', 'Bash', {command: 'cat big'}, {stdout: Array.from({length: 300}, (_, i) => 'line ' + i).join('\n'), exitCode: 0})));
    const scrollers = tree.root.findAllByType(ScrollView);
    expect(scrollers).toHaveLength(1);
    expect(scrollers.some(node => node.props.horizontal)).toBe(false);
  });
  it('a long output shows its first lines and «Показать полностью» opens the rest in place', () => {
    const all = Array.from({length: 300}, (_, i) => 'line ' + i).join('\n');
    const tree = sheet(one(tool('a', 'Bash', {command: 'cat big'}, {stdout: all, exitCode: 0})));
    const joined = () => texts(tree.root).join('\n');
    expect(joined()).toContain('line 59'); expect(joined()).not.toContain('line 60\n');
    press(tree.root, `${t('tool.showAll')} · ${t('tool.more', {count: 240})}`);
    expect(joined()).toContain('line 299');
  });
  it('a long diff is cut the same way', () => {
    const content = Array.from({length: 400}, (_, i) => 'row ' + i).join('\n');
    const tree = sheet(one(tool('a', 'Write', {file_path: 'a.txt', content}, 'ok')));
    expect(texts(tree.root).join('\n')).not.toContain('row 399');
    expect(texts(tree.root).some(item => item.startsWith(t('tool.showAll')))).toBe(true);
  });
});

describe('the step sheet reads like a person', () => {
  const envelope = {toolCallId: '1:tool_1Zk53bXYZ', toolName: 'Running: git status --short', args: {command: 'git status --short --branch', cwd: '[скрыто]', timeout: 30}};
  it('an engine envelope shows the command, the output and the exit code — no ids, no JSON', () => {
    const tree = sheet(one(tool('a', 'Running', envelope, {stdout: 'M a.ts', exitCode: 0})));
    const all = texts(tree.root), joined = all.join('\n');
    expect(all).toEqual(expect.arrayContaining([t('tool.sheet.command'), 'git status --short --branch', t('tool.sheet.output'), 'M a.ts', t('tool.exit', {code: 0})]));
    expect(joined).not.toMatch(/toolCallId|toolName|1:tool_|"args"|\{/u);
  });
  it('a tool without its own view lists its fields as rows, not as a JSON dump', () => {
    const tree = sheet(one(tool('a', 'mcp__x__do_thing', {toolCallId: 'x', title: 'Привет', count: 3, notes: 'a\nb'}, 'ok')));
    const all = texts(tree.root), joined = all.join('\n');
    expect(all).toEqual(expect.arrayContaining(['title', 'Привет', 'count', '3', 'notes', 'a\nb']));
    expect(joined).not.toMatch(/toolCallId|\{/u);
  });
});

describe('rows and trail', () => {
  it('rows of a group carry the file, the folded group names its files', () => {
    const reads = [1, 2, 3].map(n => tool('r' + n, 'Reading', {toolCallId: 'x' + n, toolName: 'Reading', args: {path: `/srv/app/src/f${n}.ts`}}, 'x'));
    const tree = render(<ToolLog steps={stepsOf(reads)}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Изучено 3 файла', 'f1.ts, f2.ts, f3.ts']));
    press(tree.root, 'Изучено 3 файла');
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['…/src/f1.ts', '…/src/f3.ts']));
  });
  it('the red «Ошибок N» is its own label and the trail says which error', () => {
    const answer = {mode: 'chat' as const, text: 'Готово.', report: '', reasoning: '', steps: stepsOf([tool('b', 'Bash', {command: 'npm test'}, {stdout: 'FAIL src/a.test.ts', exitCode: 1})], false), sources: [], plan: [], research: null, queries: [], actions: [], status: 'done' as const, error: null};
    const tree = render(<AnswerCard answer={answer} onDecide={() => {}}/>);
    const all = texts(tree.root);
    expect(all).toContain('Ошибок 1');
    expect(all).toContain('Команда · npm test — FAIL src/a.test.ts · Код выхода 1');
  });
});

describe('long user prompts', () => {
  const long = Array.from({length: 40}, (_, i) => 'строка ' + i).join('\n');
  it('fold to the first lines and open with «Показать полностью»', () => {
    const tree = render(<UserBubble text={long} mine/>);
    expect(texts(tree.root).join('\n')).not.toContain('строка 39');
    press(tree.root, t('tool.showAll'));
    expect(texts(tree.root).join('\n')).toContain('строка 39');
    expect(texts(tree.root)).toContain(t('tool.collapse'));
  });
  it('a short message has no toggle', () => {
    expect(texts(render(<UserBubble text="привет" mine/>).root)).not.toContain(t('tool.showAll'));
  });
});
