import {acpProxyName, acpToolFromTitle, isAcpProxyName, stepsOf} from '../tool-steps';
import type {MessageDetail} from '../contracts';

const detail = (patch: Partial<MessageDetail>): MessageDetail => ({id: 'd', kind: 'tool', label: 'x', text: '', state: 'output-available', ...patch});

describe('a part type the phone does not know', () => {
  it('is a quiet generic row, never an error and never a failed step', () => {
    const [step] = stepsOf([detail({kind: 'note', label: 'routing', text: 'Модель выбрана автоматически', state: 'complete', part: 3})]);
    expect(step).toMatchObject({kind: 'other', status: 'done', ok: true, label: 'routing', brief: 'Модель выбрана автоматически', part: 3, error: null});
  });
  it('sits beside the tool steps of the same answer', () => {
    const steps = stepsOf([detail({id: 't', label: 'Bash', text: 'Вход: {"command":"ls"}'}), detail({id: 'n', kind: 'note', label: 'source-url', text: ''})]);
    expect(steps.map(step => step.id)).toEqual(['t', 'n']);
  });
});

describe('steps stored while the ACP library proxy tool was still wrapped', () => {
  it('names the proxy tool', () => {
    expect(isAcpProxyName('acp.acp_provider_agent_dynamic_tool')).toBe(true);
    expect(isAcpProxyName('tool-acp.acp_provider_agent_dynamic_tool')).toBe(true);
    expect(isAcpProxyName('Bash')).toBe(false);
  });
  it('reads the tool from the title or the shape of the arguments', () => {
    expect(acpToolFromTitle('Shell: ls -la')).toBe('Bash');
    expect(acpToolFromTitle('ReadFile: a.ts')).toBe('Read');
    expect(acpToolFromTitle('git status && ls')).toBeNull();
    expect(acpProxyName({toolCallId: 't', toolName: 'git status', args: {command: 'git status'}}, 'proxy')).toBe('Bash');
    expect(acpProxyName({toolCallId: 't', toolName: 'x', args: {pattern: 'foo'}}, 'proxy')).toBe('Grep');
    expect(acpProxyName({toolCallId: 't', toolName: 'x', args: {file_path: '/a/b.ts'}}, 'proxy')).toBe('Read');
    expect(acpProxyName({toolCallId: 't', toolName: 'Фраза без смысла', args: {}}, 'proxy')).toBe('Фраза без смысла');
  });
  it('shows a wrapped shell step as a command with its real input and output', () => {
    const [step] = stepsOf([detail({label: 'acp.acp_provider_agent_dynamic_tool', text: 'Вход: {"toolCallId":"t1","toolName":"Shell: ls","args":{"command":"ls -la"}}\nРезультат: {"stdout":"a\\nb","exit_code":0}'})]);
    expect(step.kind).toBe('shell');
    expect(step.brief).toBe('ls -la');
    expect(step.status).toBe('done');
  });
});
