import type {MessageDetail} from '../contracts';
import {buildLog, diffOf, diffText, isTruncation, linksOf, outputText, parseDetailText, planOf, questionsOf, shortPath, stepsOf, summaryParts, targetOf, todosOf, toolKind, toolTitle, truncatedField} from '../tool-steps';
import {columnWidths, plainText} from '../../components/message-text';

const tool = (id: string, label: string, input: unknown, output?: unknown, extra: Partial<MessageDetail> & {error?: string} = {}): MessageDetail => ({
  id, kind: 'tool', label, state: extra.state ?? (extra.error ? 'output-error' : output !== undefined ? 'output-available' : 'input-available'), part: extra.part, parent: extra.parent,
  text: [`Вход: ${JSON.stringify(input)}`, output !== undefined ? `Результат: ${JSON.stringify(output)}` : '', extra.error ? `Ошибка: ${JSON.stringify(extra.error)}` : ''].filter(Boolean).join('\n'),
});

describe('detail text', () => {
  it('decodes the three sections', () => {
    expect(parseDetailText('Вход: {"command":"ls"}\nРезультат: {"stdout":"a","exitCode":0}\nОшибка: "boom"')).toEqual({input: {command: 'ls'}, output: {stdout: 'a', exitCode: 0}, error: 'boom', capped: false});
  });
  it('keeps broken JSON as text and flags the native cap', () => {
    const parsed = parseDetailText('Вход: {"a":1}\nРезультат: {"stdout":"abc\n[детали ограничены]');
    expect(parsed.capped).toBe(true);
    expect(typeof parsed.output).toBe('string');
    expect(parsed.input).toEqual({a: 1});
  });
  it('reads the server truncation marker as an object', () => {
    const parsed = parseDetailText('Результат: {"__goraTruncated":true,"bytes":9000,"head":"first"}');
    expect(isTruncation(parsed.output)).toBe(true);
  });
});

describe('steps', () => {
  it('an unfinished tool of a finished answer is interrupted (red), of a live answer running', () => {
    const details = [tool('a', 'Bash', {command: 'sleep 9'})];
    expect(stepsOf(details, false)[0]).toMatchObject({status: 'interrupted', ok: false});
    expect(stepsOf(details, true)[0]).toMatchObject({status: 'running', ok: undefined});
  });
  it('finished, failed and string-output tools', () => {
    const [done, bad, text, flagged] = stepsOf([
      tool('a', 'Read', {file_path: '/srv/x/y/z.ts'}, 'content'), tool('b', 'Bash', {command: 'x'}, undefined, {error: 'no such file'}),
      tool('c', 'Bash', {command: 'ls'}, 'a.txt\nb.txt'), tool('d', 'Bash', {command: 'false'}, {stdout: '', stderr: 'x', exitCode: 1}),
    ]);
    expect(done).toMatchObject({status: 'done', ok: true, kind: 'read', brief: '…/y/z.ts', index: 0});
    expect(bad).toMatchObject({status: 'error', ok: false, error: 'no such file'});
    expect(text).toMatchObject({status: 'done', output: 'a.txt\nb.txt'});
    expect(flagged.status).toBe('error');
  });
  it('keeps full detail, the part index and the parent', () => {
    const [step] = stepsOf([tool('t1', 'Edit', {file_path: 'a.ts', old_string: 'a', new_string: 'b'}, 'ok', {part: 4, parent: 'task'})]);
    expect(step).toMatchObject({id: 't1', name: 'Edit', part: 4, parent: 'task', scope: 'sub', state: 'output-available', input: {file_path: 'a.ts', old_string: 'a', new_string: 'b'}, output: 'ok'});
  });
  it('a question the run could not ask is not a failure', () => {
    const [ask] = stepsOf([tool('q', 'AskUserQuestion', {questions: [{question: 'Да?', options: [{label: 'Да'}]}]}, 'Answer questions?', {error: 'no UI'})]);
    expect(ask.status).toBe('done');
    expect(ask.questions).toEqual([{question: 'Да?', header: undefined, multi: false, options: [{label: 'Да', description: undefined}]}]);
  });
  it('names Kimi and Codex tools like the Claude ones', () => {
    expect(toolKind('Editing')).toBe('edit'); expect(toolKind('FetchURL')).toBe('web'); expect(toolKind('exec_command')).toBe('shell'); expect(toolKind('mcp__gora__show_image')).toBe('image'); expect(toolKind('mcp__gora__send_file')).toBe('image'); expect(toolTitle('mcp__gora__send_file')).toBe('Отправка файла'); expect(toolKind('screenshot')).toBe('image');
    expect(toolKind('TodoList')).toBe('todo'); expect(toolKind('Something odd')).toBe('other');
    expect(toolTitle('Editing')).toBe('Правка файла'); expect(toolTitle('mcp__x__do_thing')).toBe('Do thing');
  });
  it('shows the most telling field of each kind', () => {
    expect(targetOf('shell', 'Bash', {command: 'npm test', description: 'Тесты'})).toBe('Тесты');
    expect(targetOf('shell', 'exec_command', {command: ['bash', '-lc', 'git status']})).toBe('git status');
    expect(targetOf('search', 'Grep', {pattern: 'foo', path: '/srv/a/b/c'})).toBe('foo · …/b/c');
    expect(targetOf('web', 'WebFetch', {url: 'https://a.dev/x'})).toBe('a.dev/x');
    expect(targetOf('edit', 'apply_patch', {input: '*** Begin Patch\n*** Update File: a/b.ts\n*** Add File: c.ts\n*** End Patch'})).toBe('a/b.ts +1');
    expect(shortPath('a/b')).toBe('a/b');
  });
});

describe('results', () => {
  it('reads every output shape', () => {
    expect(outputText({stdout: 'out', stderr: 'err', exitCode: 2})).toEqual({text: 'out\nerr', exit: 2, failed: true});
    expect(outputText([{type: 'text', text: 'one'}, {type: 'text', text: 'two'}]).text).toBe('one\ntwo');
    expect(outputText({file: {content: 'file body'}}).text).toBe('file body');
    expect(outputText({content: [{type: 'text', text: 'mcp'}]}).text).toBe('mcp');
    expect(outputText({success: false, message: 'nope'})).toMatchObject({text: 'nope', failed: true});
    expect(outputText(undefined).text).toBe('');
  });
  it('finds links', () => {
    expect(linksOf({url: 'https://a.dev/x'}, 'see https://b.dev/y, and https://a.dev/x.')).toEqual(['https://a.dev/x', 'https://b.dev/y']);
  });
  it('offers the full fetch for a cut field', () => {
    const [step] = stepsOf([{...tool('c', 'Bash', {command: 'x'}), text: 'Вход: {"command":"x"}\nРезультат: {"__goraTruncated":true,"bytes":5000,"head":"h"}', part: 2}]);
    expect(truncatedField(step)).toMatchObject({bytes: 5000, head: 'h'});
  });
});

describe('diffs', () => {
  it('Edit: removed lines red, added green, long common parts folded', () => {
    const lines = diffText('a\nb\nc\nd\ne\nf\nOLD\ng\nh\ni\nj', 'a\nb\nc\nd\ne\nf\nNEW\ng\nh\ni\nj');
    expect(lines.filter(line => line.type === 'del')).toEqual([{type: 'del', text: 'OLD'}]);
    expect(lines.filter(line => line.type === 'add')).toEqual([{type: 'add', text: 'NEW'}]);
    expect(lines.filter(line => line.type === 'ctx')).toHaveLength(4);
    expect(lines.filter(line => line.type === 'hunk')).toHaveLength(2);
  });
  it('Write is all additions; MultiEdit joins its edits; apply_patch keeps its markers', () => {
    expect(diffOf('Write', {file_path: 'a.ts', content: 'x\ny'})).toEqual([{type: 'file', text: 'a.ts'}, {type: 'add', text: 'x'}, {type: 'add', text: 'y'}]);
    const multi = diffOf('MultiEdit', {file_path: 'a.ts', edits: [{old_string: 'a', new_string: 'b'}, {old_string: 'c', new_string: 'd'}]})!;
    expect(multi.filter(line => line.type === 'del').map(line => line.text)).toEqual(['a', 'c']);
    const patch = diffOf('apply_patch', {input: '*** Begin Patch\n*** Update File: x.kt\n@@\n-old\n+new\n*** End Patch'})!;
    expect(patch).toEqual([{type: 'file', text: 'Update File: x.kt'}, {type: 'hunk', text: '@@'}, {type: 'del', text: 'old'}, {type: 'add', text: 'new'}]);
    expect(diffOf('Edit', {foo: 1})).toBeNull();
    expect(diffOf('Edit', {__goraTruncated: true, bytes: 9, head: 'x'})).toBeNull();
  });
});

describe('grouping', () => {
  const read = (id: string, extra = {}) => tool(id, 'Read', {file_path: `src/${id}.ts`}, 'x', extra);
  it('folds runs of read-only steps, keeps edits, failures and todo/question apart', () => {
    const steps = stepsOf([tool('t', 'TodoWrite', {todos: [{content: 'a', status: 'completed'}, {content: 'b', status: 'pending'}]}, 'ok'),
      read('a'), read('b'), tool('g', 'Grep', {pattern: 'x'}, 'hit'), tool('e', 'Edit', {file_path: 'a.ts', old_string: 'a', new_string: 'b'}, 'ok'),
      read('c'), tool('bad', 'Read', {file_path: 'nope'}, undefined, {error: 'ENOENT'}), read('d'),
      tool('q', 'AskUserQuestion', {questions: [{question: '?', options: []}]}, 'x')]);
    const nodes = buildLog(steps);
    expect(nodes.map(node => node.kind === 'group' ? `group:${node.steps.length}` : node.step.id)).toEqual(['group:3', 'e', 'c', 'bad', 'd']);
    expect(steps[0].todos).toEqual([{text: 'a', status: 'completed'}, {text: 'b', status: 'pending'}]);
  });
  it('nests subagent steps under their parent', () => {
    const nodes = buildLog(stepsOf([tool('task', 'Task', {description: 'искать'}, 'ok'), read('r1', {parent: 'task'}), tool('b', 'Bash', {command: 'ls'}, 'ok', {parent: 'task'}), tool('after', 'Bash', {command: 'pwd'}, 'ok')]));
    expect(nodes).toHaveLength(2);
    expect(nodes[0]).toMatchObject({kind: 'step', children: [{id: 'r1'}, {id: 'b'}]});
  });
  it('summarises «Изучено 5 файлов · Правок 2 · Команд 3»', () => {
    const steps = stepsOf([...'12345'.split('').map(n => read('r' + n)), tool('e1', 'Edit', {file_path: 'a'}, 'ok'), tool('e2', 'Write', {file_path: 'b', content: ''}, 'ok'), ...'123'.split('').map(n => tool('b' + n, 'Bash', {command: n}, 'ok'))]);
    expect(summaryParts(steps).join(' · ')).toBe('Изучено 5 файлов · Правок 2 · Команд 3');
    expect(summaryParts(stepsOf([read('a')]))[0]).toBe('Изучено 1 файл');
    expect(summaryParts(stepsOf([read('a'), read('b')]))[0]).toBe('Изучено 2 файла');
  });
  it('a 100-step log builds quickly', () => {
    const details = Array.from({length: 100}, (_, i) => i % 5 === 0 ? tool('e' + i, 'Edit', {file_path: 'a.ts', old_string: 'a', new_string: 'b'}, 'ok') : read('r' + i));
    const started = Date.now();
    const nodes = buildLog(stepsOf(details));
    expect(nodes.length).toBeGreaterThan(30);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('typed items', () => {
  it('reads questions, a plan and todos from several shapes', () => {
    expect(questionsOf({questions: [{question: 'A?', header: 'H', multiSelect: true, options: ['x', {label: 'y', description: 'why'}]}]})).toEqual([{question: 'A?', header: 'H', multi: true, options: [{label: 'x'}, {label: 'y', description: 'why'}]}]);
    expect(questionsOf({question: 'Один?', options: [{label: 'Да'}]})?.[0].question).toBe('Один?');
    expect(questionsOf({})).toBeUndefined();
    expect(planOf({plan: '  # Шаги\n1. a '})).toBe('# Шаги\n1. a');
    expect(todosOf({todos: [{content: 'a', status: 'in_progress'}, {content: 'b', status: 'done'}, {text: 'c'}]})).toEqual([{text: 'a', status: 'in_progress'}, {text: 'b', status: 'completed'}, {text: 'c', status: 'pending'}]);
  });
});

describe('message text', () => {
  it('plain text drops Markdown marks, the source stays', () => {
    expect(plainText('## Итог\n\n**важно** и `код`, [ссылка](https://a.dev)\n\n```ts\nconst a = 1;\n```\n- пункт')).toBe('Итог\n\nважно и код, ссылка (https://a.dev)\n\nconst a = 1;\n• пункт');
  });
  it('table columns follow their content', () => {
    const widths = columnWidths([['a', 'длинный заголовок столбца'], ['b', 'x']]);
    expect(widths[0]).toBe(72); expect(widths[1]).toBeGreaterThan(widths[0]); expect(widths[1]).toBeLessThanOrEqual(260);
  });
});
