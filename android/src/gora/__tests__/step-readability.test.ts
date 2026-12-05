import type {MessageDetail} from '../contracts';
import {clipLines, failureNote, groupBrief, inputFields, stepsOf, unwrapInput, unwrapOutput} from '../tool-steps';
import {collapseMessage, splitMentions, stripServiceWrappers} from '../../components/message-text';

const tool = (id: string, label: string, input: unknown, output?: unknown, error?: string): MessageDetail => ({
  id, kind: 'tool', label, state: error ? 'output-error' : output !== undefined ? 'output-available' : 'input-available', part: 0,
  text: [`Вход: ${JSON.stringify(input)}`, output !== undefined ? `Результат: ${JSON.stringify(output)}` : '', error ? `Ошибка: ${JSON.stringify(error)}` : ''].filter(Boolean).join('\n'),
});

describe('engine envelope around a tool call', () => {
  const envelope = {toolCallId: '1:tool_1Zk53bXYZ', toolName: 'Running: git status --short', args: {command: 'git status --short --branch', cwd: '[скрыто]', timeout: 30}};
  it('the input is the args, not the envelope', () => {
    expect(unwrapInput(envelope)).toEqual(envelope.args);
    expect(unwrapInput({command: 'ls'})).toEqual({command: 'ls'});
    expect(unwrapInput({toolCallId: 'x', args: '{"file_path":"/a/b/c.ts"}'})).toEqual({file_path: '/a/b/c.ts'});
  });
  it('a command missing from the args falls back to the «Running: …» name', () => {
    expect(unwrapInput({toolCallId: 'x', toolName: 'Running: npm test', args: {timeout: 5}})).toEqual({timeout: 5, command: 'npm test'});
  });
  it('the result envelope is unwrapped too', () => {
    expect(unwrapOutput({toolCallId: 'x', toolName: 'Read', result: 'text'})).toBe('text');
    expect(unwrapOutput({stdout: 'a'})).toEqual({stdout: 'a'});
  });
  it('rows get a target (file, first line of the command) instead of an empty title', () => {
    const [shell, read] = stepsOf([tool('a', 'Running', envelope, {toolCallId: 'x', result: {stdout: 'ok', exitCode: 0}}), tool('b', 'Reading', {toolCallId: 'y', toolName: 'Reading', args: {path: '/srv/app/src/a.ts'}}, 'x')]);
    expect(shell).toMatchObject({kind: 'shell', brief: 'git status --short --branch', input: envelope.args, status: 'done'});
    expect(read).toMatchObject({kind: 'read', brief: '…/src/a.ts'});
  });
  it('a multi-line command is titled by its first line', () => {
    const [step] = stepsOf([tool('a', 'Bash', {command: '\n  cd /srv/x\nnpm test\necho done'}, 'ok')]);
    expect(step.brief).toBe('cd /srv/x');
  });
});

describe('what failed', () => {
  it('names the first failed step and why (error text, or the last line of its output and the exit code)', () => {
    const steps = stepsOf([tool('a', 'Read', {file_path: '/a/b/c.ts'}, 'x'), tool('b', 'Bash', {command: 'npm test'}, {stdout: 'running\nFAIL src/a.test.ts', exitCode: 1}), tool('c', 'Bash', {command: 'x'}, undefined, 'no such file\nsecond line')]);
    expect(failureNote(steps)).toBe('Команда · npm test — FAIL src/a.test.ts · Код выхода 1');
    expect(failureNote(steps.slice(2))).toBe('Команда · x — no such file');
  });
  it('an interrupted step says so; nothing failed → empty', () => {
    expect(failureNote(stepsOf([tool('a', 'Bash', {command: 'sleep 9'})]))).toBe('Команда · sleep 9 — Прервано');
    expect(failureNote(stepsOf([tool('a', 'Bash', {command: 'ls'}, 'x')]))).toBe('');
  });
});

describe('group row and sheet helpers', () => {
  it('the collapsed group lists its first files', () => {
    const steps = stepsOf([1, 2, 3, 4, 5].map(n => tool('r' + n, 'Read', {file_path: `/x/src/f${n}.ts`}, 'x')));
    expect(groupBrief(steps)).toBe('f1.ts, f2.ts, f3.ts и ещё 2');
  });
  it('clipLines cuts a long text and counts what is left', () => {
    expect(clipLines('a\nb\nc', 5)).toEqual({text: 'a\nb\nc', hidden: 0});
    expect(clipLines('a\nb\nc\nd', 2)).toEqual({text: 'a\nb', hidden: 2});
  });
  it('input fields: no service ids, no redacted values, long ones flagged', () => {
    const fields = inputFields({toolCallId: 'x', toolName: 'y', cwd: '[скрыто]', timeout: 30, query: 'a', note: 'l1\nl2', empty: ''});
    expect(fields).toEqual([{key: 'timeout', value: '30', long: false}, {key: 'query', value: 'a', long: false}, {key: 'note', value: 'l1\nl2', long: true}]);
  });
});

describe('engine service text in user messages', () => {
  const wrapper = '[Your previous turn was interrupted only to deliver this message — keep everything you already did (files, notes, findings) and continue from where you stopped, applying this:] ';
  it('the real server redirect prefix (runner.ts REDIRECT_PREFIX) is dropped too', () => {
    const real = "[Correction from the project's main chat. Your previous turn was interrupted only to deliver this message — keep everything you already did (files, notes, findings) and continue from where you stopped, applying this:] ";
    expect(stripServiceWrappers(real + 'ОТ ЛИДА: отмена')).toBe('ОТ ЛИДА: отмена');
    expect(stripServiceWrappers(real)).toBe('');
  });
  it('the interrupt wrapper is dropped, the person\'s words stay', () => {
    expect(stripServiceWrappers(wrapper + 'ОТ ЛИДА: отмена')).toBe('ОТ ЛИДА: отмена');
    expect(stripServiceWrappers(wrapper)).toBe('');
    expect(stripServiceWrappers('обычное сообщение [скобки]')).toBe('обычное сообщение [скобки]');
  });
  it('the task_report delivery tail of a task brief is dropped, the brief stays', () => {
    const brief = '# Goal\nСделать X\n\n## Expected output\nCommit + report.\n\n## Delivery\nWhen you finish (or get blocked), call the `task_report` tool once with status, summary. Use subagents.';
    expect(stripServiceWrappers(brief)).toBe('# Goal\nСделать X\n\n## Expected output\nCommit + report.');
    expect(stripServiceWrappers('## Delivery\nнапишите письмо')).toBe('## Delivery\nнапишите письмо');
  });
  it('splitMentions (what every bubble renders) cleans the text', () => {
    expect(splitMentions(wrapper + 'привет').text).toBe('привет');
  });
  it('a long prompt is folded to its first lines', () => {
    const long = Array.from({length: 40}, (_, i) => 'строка ' + i).join('\n');
    const folded = collapseMessage(long);
    expect(folded.cut).toBe(true);
    expect(folded.text.split('\n')).toHaveLength(12);
    expect(collapseMessage('коротко')).toEqual({text: 'коротко', cut: false});
  });
});
