import type {EndpointDraft} from '../endpoint';
import {emptyEndpoint, endpointChanged, endpointDraft, endpointKind, endpointRowLine, endpointValid, isPrivateHost, toSave, toggleModel, urlError} from '../endpoint';

describe('C17 address of an endpoint', () => {
  it('takes http(s) without credentials, query or fragment', () => {
    expect(urlError('https://api.example.invalid/v1')).toBeUndefined();
    expect(urlError('http://127.0.0.1:8000/v1')).toBeUndefined();
    expect(urlError('')).toBe('Введите адрес');
    expect(urlError('ftp://x.invalid')).toMatch(/https/);
    expect(urlError('example')).toMatch(/https/);
    expect(urlError('https://user:pw@x.invalid/v1')).toMatch(/логин/);
    expect(urlError('https://x.invalid/v1?key=1')).toMatch(/Уберите/);
  });
  it('knows a local or private address', () => {
    for (const url of ['http://127.0.0.1:8000/v1', 'http://localhost:11434/v1', 'http://192.168.1.5/v1', 'http://10.0.0.2:9/v1', 'http://172.20.0.3/v1', 'http://[::1]:8000/v1', 'http://box.local/v1']) expect(isPrivateHost(url)).toBe(true);
    for (const url of ['https://api.example.invalid/v1', 'http://172.32.0.1/v1', 'http://8.8.8.8/v1', 'nonsense']) expect(isPrivateHost(url)).toBe(false);
    expect(endpointKind({baseUrl: 'http://127.0.0.1/v1'})).toBe('Локальный');
    expect(endpointKind({baseUrl: 'https://api.example.invalid/v1'})).toBe('Облако');
  });
  it('words a row of the list', () => {
    expect(endpointRowLine({id: 'a', name: 'Qwen', baseUrl: 'http://127.0.0.1:8000/v1', models: ['a', 'b', 'c'], defaultModel: null, enabled: true, hasApiKey: false})).toBe('Локальный · 3 модели');
    expect(endpointRowLine({id: 'a', name: 'x', models: [], defaultModel: null, enabled: false, hasApiKey: false})).toBe('Выключен');
  });
});
describe('C17 what goes to the server', () => {
  const draft = {...emptyEndpoint(), name: ' Qwen ', baseUrl: ' http://127.0.0.1:8000/v1 ', apiKey: ''};
  it('needs a name and a good address', () => {expect(endpointValid(draft)).toBe(true); expect(endpointValid({...draft, name: ' '})).toBe(false); expect(endpointValid({...draft, baseUrl: 'x'})).toBe(false);});
  it('sends the key only when it was typed, and models only when they are known', () => {
    expect(toSave(draft)).toEqual({name: 'Qwen', baseUrl: 'http://127.0.0.1:8000/v1', enabled: true});
    expect(toSave({...draft, apiKey: ' sk-1 '}, 'openai:q')).toMatchObject({id: 'openai:q', apiKey: 'sk-1'});
    const withModels = {...draft, models: ['a', 'b'], shown: ['b'], defaultModel: 'a'};
    expect(toSave(withModels)).toMatchObject({models: ['b'], defaultModel: 'b'});
  });
  it('toggles a model and moves the default off a model that is hidden', () => {
    let current: EndpointDraft = {...draft, models: ['a', 'b'], shown: ['a', 'b'], defaultModel: 'a'};
    current = toggleModel(current, 'a');
    expect(current.shown).toEqual(['b']); expect(current.defaultModel).toBe('b');
    current = toggleModel(current, 'a');
    expect(current.shown).toEqual(['b', 'a']);
  });
  it('is changed by a typed key or an edited field, not by opening', () => {
    const saved = endpointDraft({id: 'openai:q', name: 'Qwen', baseUrl: 'http://127.0.0.1:8000/v1', models: ['a'], defaultModel: 'a', enabled: true, hasApiKey: true});
    expect(saved.keyStored).toBe(true);
    expect(endpointChanged(saved, saved)).toBe(false);
    expect(endpointChanged({...saved, apiKey: 'new'}, saved)).toBe(true);
    expect(endpointChanged({...saved, enabled: false}, saved)).toBe(true);
  });
});
