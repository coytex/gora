/**
 * mobile/agent-log: the action log rows and sheet, the question and plan cards, the message menu — rendered, not just parsed.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';
import type {MessageDetail} from '../../gora/contracts';
import {stepsOf, type ToolStep} from '../../gora/tool-steps';

const mockCopy = jest.fn(async (_text: string) => true);
jest.mock('../../native', () => ({Native: {haptic: jest.fn(), copyText: (text: string) => mockCopy(text)}, errorCode: () => '', errorText: String, failureText: String}));

import {ToolLog, ToolSheet, TodoList, ReasoningBlock} from '../ToolStep';
import {QuestionCard, answerText} from '../QuestionCard';
import {PlanCard} from '../PlanCard';
import {MessageMenu} from '../MessageMenu';
import {AnswerCard} from '../AnswerCard';
import {AiMarkdown} from '../AiMarkdown';
import {palette} from '../../theme';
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
  if (!node) throw new Error('not pressable ' + label);
  act(() => {node!.props.onPress();});
};
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element);}); return tree;};

describe('ToolLog', () => {
  const steps = (details: MessageDetail[], live = false) => stepsOf(details, live) as ToolStep[];
  it('shows rows with the title and target; an interrupted step says so', () => {
    const tree = render(<ToolLog steps={steps([tool('a', 'Bash', {command: 'npm test', description: 'Тесты'}, {stdout: 'ok', exitCode: 0}), tool('b', 'Bash', {command: 'sleep 99'})])}/>);
    const all = texts(tree.root);
    expect(all).toEqual(expect.arrayContaining(['Команда', 'Тесты', 'sleep 99', t('tool.status.interrupted')]));
  });
  it('folds read-only runs into one collapsed row and opens it on tap', () => {
    const reads = [1, 2, 3].map(n => tool('r' + n, 'Read', {file_path: `src/f${n}.ts`}, 'x'));
    const tree = render(<ToolLog steps={steps(reads)}/>);
    expect(texts(tree.root)).toContain('Изучено 3 файла');
    expect(texts(tree.root).filter(item => item === 'Чтение файла')).toHaveLength(0);
    press(tree.root, 'Изучено 3 файла');
    expect(texts(tree.root).filter(item => item === 'Чтение файла')).toHaveLength(3);
  });
  it('shows the first 20 rows and «ещё N»', () => {
    const edits = Array.from({length: 45}, (_, i) => tool('e' + i, 'Edit', {file_path: `a${i}.ts`, old_string: 'a', new_string: 'b'}, 'ok'));
    const tree = render(<ToolLog steps={steps(edits)}/>);
    expect(texts(tree.root).filter(item => item === 'Правка файла')).toHaveLength(20);
    press(tree.root, 'ещё 25');
    expect(texts(tree.root).filter(item => item === 'Правка файла')).toHaveLength(45);
  });
  it('nests subagent steps under their parent behind a toggle', () => {
    const tree = render(<ToolLog steps={steps([tool('t', 'Task', {description: 'искать'}, 'готово'), tool('c', 'Bash', {command: 'ls'}, 'a', {parent: 't'})])}/>);
    expect(texts(tree.root)).not.toContain('Команда');
    act(() => {tree.root.findAll(node => node.props.accessibilityLabel === t('tool.nested', {count: 1}))[0].props.onPress();});
    expect(texts(tree.root)).toContain('Команда');
  });
});

describe('ToolSheet', () => {
  const one = (detail: MessageDetail) => stepsOf([detail])[0];
  const sheet = (step: ToolStep, loadFull?: Parameters<typeof ToolSheet>[0]['loadFull']) => render(<ToolSheet step={step} visible onClose={() => {}} loadFull={loadFull}/>);
  it('a command: the command, the output and the exit code', () => {
    const tree = sheet(one(tool('a', 'Bash', {command: 'false'}, {stdout: 'boom', stderr: '', exitCode: 1})));
    expect(texts(tree.root)).toEqual(expect.arrayContaining([t('tool.sheet.command'), 'false', t('tool.sheet.output'), 'boom', t('tool.exit', {code: 1})]));
  });
  it('an edit: a red/green diff', () => {
    const tree = sheet(one(tool('a', 'Edit', {file_path: 'a.ts', old_string: 'OLD', new_string: 'NEW'}, 'ok')));
    const all = texts(tree.root);
    expect(all).toContain('− OLD'); expect(all).toContain('+ NEW'); expect(all).toContain(t('tool.sheet.diff'));
  });
  it('a cut result shows its head and «Загрузить полностью», which swaps in the whole part', async () => {
    const cut = one(tool('a', 'Bash', {command: 'cat big'}, {__goraTruncated: true, bytes: 184320, head: 'HEAD-OF-OUTPUT'}, {part: 5}));
    const full = {...cut, output: {stdout: 'WHOLE-OUTPUT', exitCode: 0}};
    const loadFull = jest.fn(async () => ({step: full, cut: false}));
    const tree = sheet(cut, loadFull);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['HEAD-OF-OUTPUT', t('tool.load')]));
    expect(texts(tree.root).join(' ')).toContain('180 КБ');
    await act(async () => {press(tree.root, t('tool.load'));});
    expect(loadFull).toHaveBeenCalledWith(cut);
    expect(texts(tree.root)).toContain('WHOLE-OUTPUT');
    expect(texts(tree.root)).not.toContain(t('tool.load'));
  });
  it('no fetch button while streaming (no part index) or without a loader', () => {
    const cut = one(tool('a', 'Bash', {command: 'x'}, {__goraTruncated: true, bytes: 9000, head: 'h'}, {part: -1}));
    expect(texts(sheet(cut, jest.fn()).root)).not.toContain(t('tool.load'));
  });
  it('copy puts the output on the clipboard', async () => {
    const tree = sheet(one(tool('a', 'Bash', {command: 'ls'}, {stdout: 'a.txt', exitCode: 0})));
    const button = tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel).endsWith(t('tool.sheet.output')))[0];
    await act(async () => {button.props.onPress();});
    expect(mockCopy).toHaveBeenCalledWith('a.txt');
  });
});

describe('inline blocks', () => {
  it('a todo list and the reasoning block with its full text in a sheet', () => {
    const todo = render(<TodoList todos={[{text: 'Первое', status: 'completed'}, {text: 'Второе', status: 'in_progress'}]}/>);
    expect(texts(todo.root)).toEqual(expect.arrayContaining([t('tool.todo.title', {done: 1, total: 2}), 'Первое', 'Второе']));
    const block = render(<ReasoningBlock text={'Первая мысль\nВторая мысль подробно'} running={false}/>);
    expect(texts(block.root)).toEqual(expect.arrayContaining([t('tool.reasoning'), 'Первая мысль']));
    act(() => {block.root.findAll(node => node.props.accessibilityLabel === t('tool.reasoning'))[0].props.onPress();});
    expect(texts(block.root).join('\n')).toContain('Вторая мысль подробно');
  });
});

describe('QuestionCard', () => {
  const q1 = [{question: 'Как показывать даты?', header: 'Формат', multi: false, options: [{label: 'Относительно', description: 'пять минут назад'}, {label: 'Датой'}]}];
  it('one question: tapping an option sends exactly its text', async () => {
    const onReply = jest.fn();
    const tree = render(<QuestionCard questions={q1} interactive onReply={onReply}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Как показывать даты?', 'Относительно', 'Датой', 'пять минут назад']));
    await act(async () => {press(tree.root, 'Датой');});
    expect(onReply).toHaveBeenCalledWith('Датой');
    expect(texts(tree.root).join(' ')).toContain(t('tool.question.sent', {text: 'Датой'}));
  });
  it('several questions, one multi-select: nothing is sent until «Отправить» on the last step', async () => {
    const onReply = jest.fn();
    const questions = [...q1, {question: 'Что показать?', header: 'Строка', multi: true, options: [{label: 'Статус'}, {label: 'Модель'}]}];
    const tree = render(<QuestionCard questions={questions} interactive onReply={onReply}/>);
    expect(texts(tree.root)).toContain('1 из 2');
    press(tree.root, 'Относительно');
    act(() => {jest.advanceTimersByTime(200);});
    expect(texts(tree.root)).toContain('2 из 2');
    press(tree.root, 'Статус'); press(tree.root, 'Модель');
    expect(onReply).not.toHaveBeenCalled();
    await act(async () => {press(tree.root, 'Отправить');});
    expect(onReply).toHaveBeenCalledWith('Формат: Относительно\nСтрока: Статус, Модель');
  });
  it('an old question is one quiet line: no options, nothing to press', () => {
    const onReply = jest.fn();
    const tree = render(<QuestionCard questions={q1} interactive={false} onReply={onReply}/>);
    expect(texts(tree.root)).toEqual(['Как показывать даты?']);
    expect(answerText(q1, [['Датой']])).toBe('Датой');
  });
});

describe('PlanCard', () => {
  it('«Собрать по плану» moves to the agent mode, then sends «Собирай по плану»', async () => {
    const onReply = jest.fn(), onBuild = jest.fn(async () => true);
    const tree = render(<PlanCard plan={'## План\n1. Сделать'} interactive onReply={onReply} onBuild={onBuild}/>);
    await act(async () => {press(tree.root, 'Собрать по плану');});
    expect(onBuild).toHaveBeenCalled();
    expect(onReply).toHaveBeenCalledWith('Собирай по плану');
  });
  it('a refused mode change keeps the plan waiting: nothing is sent', async () => {
    const onReply = jest.fn();
    const tree = render(<PlanCard plan="Шаги" interactive onReply={onReply} onBuild={async () => false}/>);
    await act(async () => {press(tree.root, 'Собрать по плану');});
    expect(onReply).not.toHaveBeenCalled();
  });
  it('a locked role sees the lock caption and no live buttons', () => {
    const tree = render(<PlanCard plan="Шаги" interactive onReply={jest.fn()} locked/>);
    expect(texts(tree.root).join(' ')).toContain('Для этого телефона отключено владельцем');
    expect(texts(tree.root)).not.toContain('Собрать по плану');
  });
  it('change asks what to change, then sends it', () => {
    const onReply = jest.fn();
    const tree = render(<PlanCard plan="Шаги" interactive onReply={onReply}/>);
    press(tree.root, 'Изменить');
    act(() => {tree.root.findByType(TextInput).props.onChangeText('Без миграции');});
    press(tree.root, 'Отправить');
    expect(onReply).toHaveBeenCalledWith(t('tool.plan.changeText', {note: 'Без миграции'}));
  });
  it('is collapsed when it is not the current one and opens on tap', () => {
    const tree = render(<PlanCard plan={'# Миграция\nПодробности плана'} interactive={false}/>);
    expect(texts(tree.root).join(' ')).not.toContain('Подробности плана');
    press(tree.root, t('tool.plan.title'));
    expect(texts(tree.root).join(' ')).toContain('Подробности плана');
  });
});

describe('MessageMenu', () => {
  it('offers copy (the Markdown source), select, and the chat group with repeat, branch and rollback', async () => {
    const onRetry = jest.fn(), onFork = jest.fn(), onRollback = jest.fn();
    const tree = render(<MessageMenu target={{markdown: '**жирный** текст', onRetry, onFork, onRollback}} onClose={() => {}}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining([t('ai.copy'), t('msg.select'), t('msg.retry'), 'Ответвить отсюда', 'Вернуться к этому месту']));
    expect(texts(tree.root)).not.toContain(t('msg.copyMarkdown'));
    await act(async () => {press(tree.root, t('ai.copy'));});
    expect(mockCopy).toHaveBeenLastCalledWith('**жирный** текст');
    press(tree.root, t('msg.retry'));
    expect(onRetry).toHaveBeenCalled();
  });
  it('no repeat entry when there is nothing to repeat', () => {
    const tree = render(<MessageMenu target={{markdown: 'x'}} onClose={() => {}}/>);
    expect(texts(tree.root)).not.toContain(t('msg.retry'));
  });
});

describe('AnswerCard with an agent log', () => {
  const answer = (details: MessageDetail[]) => ({mode: 'chat' as const, text: 'Готово.', report: '', reasoning: 'Подумал.', steps: stepsOf(details, false), sources: [], plan: [], research: null, queries: [], actions: [], status: 'done' as const, error: null});
  const onDecide = () => {};
  it('an answer with reasoning and no tool calls still shows its reasoning block', () => {
    const tree = render(<AnswerCard answer={{...answer([]), text: 'Привет'}} onDecide={onDecide}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining([t('tool.reasoning'), 'Привет']));
  });
  it('shows one «Шаги · N» row, subagent steps and the question card; the log opens on tap', () => {
    const details = [tool('r1', 'Read', {file_path: 'a.ts'}, 'x'), tool('r2', 'Read', {file_path: 'b.ts'}, 'x'), tool('e', 'Edit', {file_path: 'a.ts', old_string: 'a', new_string: 'b'}, 'ok'),
      tool('t', 'Task', {description: 'искать'}, 'ok'), tool('c', 'Bash', {command: 'ls'}, 'a', {parent: 't'}),
      tool('q', 'AskUserQuestion', {questions: [{question: 'Продолжать?', options: [{label: 'Да'}, {label: 'Нет'}]}]}, 'x')];
    const onReply = jest.fn();
    const tree = render(<AnswerCard answer={answer(details)} onDecide={onDecide} interactive onReply={onReply}/>);
    const all = texts(tree.root);
    expect(all.join(' ')).toContain('Шаги · 5');
    expect(all).toEqual(expect.arrayContaining([t('tool.reasoning'), 'Продолжать?', 'Да', 'Нет']));
    press(tree.root, 'Да');
    expect(onReply).toHaveBeenCalledWith('Да');
    press(tree.root, 'Шаги · 5');
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Изучено 2 файла', 'Подзадача', 'Правка файла']));
  });
  it('an interrupted step colours the error count', () => {
    const tree = render(<AnswerCard answer={answer([tool('b', 'Bash', {command: 'sleep 99'})])} onDecide={onDecide}/>);
    expect(texts(tree.root).join(' ')).toContain('Ошибок 1');
    const red = tree.root.findAllByType(Text).find(item => JSON.stringify(item.props.style ?? '').includes(palette.danger) && texts(item).join('').includes('Ошибок 1'));
    expect(red).toBeTruthy();
  });
});

describe('the answer window look', () => {
  const base = {mode: 'chat' as const, text: 'Готово.', report: '', reasoning: '', sources: [], plan: [], research: null, queries: [], actions: [], error: null};
  it('folds a run of commands into one grey line and shows the retry icon only when asked', () => {
    const steps = stepsOf([tool('a', 'Bash', {command: 'ls'}, 'x'), tool('b', 'Bash', {command: 'pwd'}, 'x'), tool('c', 'Bash', {command: 'id'}, 'x')], false);
    const onRetry = jest.fn();
    const tree = render(<AnswerCard answer={{...base, steps, status: 'done' as const}} onDecide={() => {}} interactive onMenu={() => {}} onRetry={onRetry}/>);
    expect(texts(tree.root)).toContain('Выполнено 3 команды');
    act(() => {tree.root.findAll(node => node.props.accessibilityLabel === 'Повторить ответ')[0].props.onPress();});
    expect(onRetry).toHaveBeenCalled();
    const plain = render(<AnswerCard answer={{...base, steps, status: 'done' as const}} onDecide={() => {}} interactive onMenu={() => {}}/>);
    expect(plain.root.findAll(node => node.props.accessibilityLabel === 'Повторить ответ')).toHaveLength(0);
  });
  it('says «Работает…» while the run is live and «Ждёт решения» on a pending approval', () => {
    const steps = stepsOf([tool('a', 'Bash', {command: 'ls'})], true);
    expect(texts(render(<AnswerCard live answer={{...base, text: '', steps, status: 'running' as const}} onDecide={() => {}}/>).root)).toContain('Работает…');
    expect(texts(render(<AnswerCard live answer={{...base, text: '', steps, status: 'waiting' as const}} onDecide={() => {}}/>).root)).toContain('Ждёт решения');
  });
  it('markdown: one list for consecutive items, one block for consecutive quote lines, a rule for ---', () => {
    const tree = render(<AiMarkdown text={'Абзац\n\n- раз\n- два\n3) три\n\n> первая\n> вторая\n\n---\n\nКонец'}/>);
    const all = texts(tree.root);
    expect(all).toEqual(expect.arrayContaining(['Абзац', 'раз', 'два', 'три', 'первая\nвторая', 'Конец']));
    expect(all.filter(item => item === '•')).toHaveLength(2);
    expect(all).toContain('3)');
  });
});
