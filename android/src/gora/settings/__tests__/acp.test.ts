import {acpErrors, agentLine, agentState, argsOf, emptyAcp, fromAgent, fromTemplate, probeText, toAcpInput, withoutValues} from '../acp';
import type {AcpAgent} from '../../contracts';

const agent = (extra: Partial<AcpAgent> = {}): AcpAgent => ({id: 'kimi', providerId: 'acp:kimi', label: 'Kimi', command: 'kimi', args: ['acp'], envKeys: ['KIMI_KEY'], model: null, template: 'kimi', enabled: true, installed: true, available: true, detail: null, ...extra});

describe('C18 list of external agents', () => {
  it('says ready, needs login, not installed, off', () => {
    expect(agentState(agent())).toBe('ready');
    expect(agentState(agent({available: false}))).toBe('needs-login');
    expect(agentState(agent({installed: false}))).toBe('not-installed');
    expect(agentState(agent({enabled: false}))).toBe('off');
  });
  it('adds the Kimi origin and the verdict about tools only to a ready agent', () => {
    expect(agentLine(agent(), 'tools')).toBe('готов · через провайдера Kimi · вызывает инструменты');
    expect(agentLine(agent({template: null, providerId: 'acp:x'}), 'chat-only')).toBe('готов · не вызывает инструменты');
    expect(agentLine(agent({available: false}), 'tools')).toBe('нужен вход · через провайдера Kimi');
    expect(agentLine(agent({template: null, providerId: 'acp:x'}), 'unknown')).toBe('готов');
  });
});
describe('C19 form of an agent: environment values never come back', () => {
  it('shows stored variables by name only', () => {
    const draft = fromAgent(agent());
    expect(draft.stored).toEqual(['KIMI_KEY']);
    expect(draft.env).toEqual([]);
    expect(toAcpInput(draft)).not.toHaveProperty('env');
  });
  it('sends the environment only when it was touched, and only with values', () => {
    const touched = {...fromAgent(agent()), stored: [], envChanged: true, env: [{name: 'KIMI_KEY', value: 'sk-1'}, {name: 'EMPTY', value: ''}]};
    expect(toAcpInput(touched).env).toEqual({KIMI_KEY: 'sk-1'});
    expect(toAcpInput({...touched, env: []}).env).toBeNull();
  });
  it('validates name, command and variables', () => {
    expect(acpErrors(emptyAcp())).toEqual({label: 'Введите название', command: 'Введите команду'});
    const draft = {...emptyAcp(), label: 'A', command: 'a', envChanged: true};
    expect(acpErrors({...draft, env: [{name: '1BAD', value: 'x'}]}).env).toMatch(/латиница/);
    expect(acpErrors({...draft, env: [{name: 'A', value: 'x'}, {name: 'A', value: 'y'}]}).env).toMatch(/повторяться/);
    expect(acpErrors({...draft, env: [{name: 'A', value: ''}]}).env).toMatch(/значение/);
    expect(acpErrors({...draft, env: [{name: 'A', value: 'x'}]})).toEqual({});
  });
  it('starts a template with its variable names and empty values, and a kept draft has no values', () => {
    const draft = fromTemplate({id: 'gemini', label: 'Gemini CLI', command: 'gemini', args: ['--experimental-acp'], envKeys: ['GEMINI_API_KEY'], install: '', note: ''});
    expect(draft).toMatchObject({label: 'Gemini CLI', argsText: '--experimental-acp', template: 'gemini', env: [{name: 'GEMINI_API_KEY', value: ''}]});
    expect(withoutValues({...draft, env: [{name: 'A', value: 'secret'}]}).env).toEqual([{name: 'A', value: ''}]);
    expect(argsOf(' a \n\n b ')).toEqual(['a', 'b']);
  });
  it('words the result of a check', () => {
    const base = {ok: true, authenticated: true, agentName: 'k', agentVersion: '1', authMethods: [{id: 'm', name: 'Браузер', description: null, terminal: null}], models: [{modelId: 'a', name: 'A'}, {modelId: 'b', name: 'B'}], error: null};
    expect(probeText(base)).toBe('Входит: моделей 2');
    expect(probeText({...base, authenticated: false})).toBe('Нужен вход: Браузер; моделей 2');
    expect(probeText({...base, ok: false, error: 'spawn ENOENT\nstack'})).toBe('Не отвечает: spawn ENOENT');
  });
});
