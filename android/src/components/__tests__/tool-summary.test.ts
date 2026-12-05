import type {ToolKind, ToolStep} from '../../gora/tool-steps';

jest.mock('../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn(async () => true)}, errorCode: () => '', errorText: String, failureText: String}));

import {toolSummary} from '../ToolStep';

const steps = (kind: ToolKind, count: number): ToolStep[] => Array.from({length: count}, (_, index) => ({id: `${kind}${index}`, name: kind, label: kind, index, kind, status: 'done', state: 'output-available', input: {}, output: '', error: null, part: index}));

describe('toolSummary', () => {
  it('names commands with the right Russian plural', () => {
    expect(toolSummary(steps('shell', 1))).toBe('Выполнено 1 команда');
    expect(toolSummary(steps('shell', 3))).toBe('Выполнено 3 команды');
    expect(toolSummary(steps('shell', 5))).toBe('Выполнено 5 команд');
    expect(toolSummary(steps('shell', 11))).toBe('Выполнено 11 команд');
    expect(toolSummary(steps('shell', 22))).toBe('Выполнено 22 команды');
  });
  it('names reads and edits as files', () => {
    expect(toolSummary(steps('read', 4))).toBe('Прочитано 4 файла');
    expect(toolSummary(steps('read', 1))).toBe('Прочитано 1 файл');
    expect(toolSummary(steps('edit', 2))).toBe('Изменено 2 файла');
    expect(toolSummary(steps('edit', 7))).toBe('Изменено 7 файлов');
  });
  it('says «Шаги · N» for a mix of kinds or any other kind, and nothing for no steps', () => {
    expect(toolSummary([...steps('read', 2), ...steps('shell', 3)])).toBe('Шаги · 5');
    expect(toolSummary(steps('web', 2))).toBe('Шаги · 2');
    expect(toolSummary([])).toBe('');
  });
});
