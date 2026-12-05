jest.mock('../../native', () => ({call: jest.fn()}));
import {call} from '../../native';
import {choiceProblem, choiceText, modelsApi, selectionOf, type ModelCatalog, type ModelCatalogProvider} from '../models';
import {modelLabel} from '../../screens/chat/models';

const catalog: ModelCatalog = {providers: [
  {id: 'claude-code', label: 'Claude', available: true, reason: null, purposes: ['hub', 'tasks', 'voice', 'oneshot'], models: [{id: 'opus', name: 'Claude Opus', blurb: 'Самая сильная', variants: {fast: 'opus', normal: 'opus', deep: 'opus'}}]},
  {id: 'codex', label: 'Codex', available: true, reason: null, purposes: ['hub', 'tasks', 'voice'], models: [{id: 'gpt-6-luna', name: 'GPT-6 Luna', blurb: 'Универсальная', variants: {fast: 'gpt-6-luna[low]', normal: 'gpt-6-luna[medium]', deep: 'gpt-6-luna[xhigh]'}}]},
  {id: 'cursor', label: 'Cursor', available: false, reason: 'Не подключён — подключите в «Подключения»', purposes: ['hub'], models: []},
]};

describe('models (2.0.0-beta.29)', () => {
  it('names a choice for people, never a raw id', () => {
    expect(choiceText({provider: 'codex', model: 'gpt-6-luna', effort: 'deep'}, catalog)).toBe('GPT-6 Luna · Глубоко');
    expect(choiceText({provider: 'claude-code', model: 'opus', effort: 'fast'}, catalog)).toBe('Claude Opus · Быстро');
    expect(choiceText({provider: 'codex', model: null, effort: 'normal'}, catalog)).toBe('Codex · авто · Обычно');
    expect(choiceText(null, catalog)).toBe('Не выбрано');
  });
  it('says why a choice cannot run', () => {
    expect(choiceProblem({provider: 'cursor', model: null, effort: 'normal'}, catalog)).toBe('Не подключён — подключите в «Подключения»');
    expect(choiceProblem({provider: 'codex', model: 'gpt-5', effort: 'normal'}, catalog)).toBe('Модели больше нет в списке провайдера');
    expect(choiceProblem({provider: 'kimi', model: null, effort: 'normal'}, catalog)).toBe('Провайдер больше не подключён');
    expect(choiceProblem({provider: 'codex', model: 'gpt-6-luna', effort: 'fast'}, catalog)).toBeNull();
  });
  it('maps a choice to the concrete engine id for the chat', () => {
    expect(selectionOf({provider: 'codex', model: 'gpt-6-luna', effort: 'deep'}, catalog)).toEqual({provider: 'codex', model: 'gpt-6-luna[xhigh]', reasoning: null});
    expect(selectionOf({provider: 'codex', model: null, effort: 'deep'}, catalog)).toEqual({provider: 'codex', model: '', reasoning: null});
  });
  it('re-applies a patch once on a revision conflict', async () => {
    const mock = call as jest.Mock;
    mock.mockReset()
      .mockRejectedValueOnce(Object.assign(new Error('Настройки моделей изменили на другом устройстве'), {code: 'CONFLICT'}))
      .mockResolvedValueOnce({config: {default: null, purposes: {}, revision: 7, updatedAt: 1}, effective: {}})
      .mockResolvedValueOnce({config: {default: null, purposes: {voice: null}, revision: 8, updatedAt: 2}, effective: {}});
    const saved = await modelsApi.save({purposes: {voice: null}}, 5);
    expect(saved.config.revision).toBe(8);
    expect(mock.mock.calls[2]).toEqual(['models.setConfig', {purposes: {voice: null}, baseRevision: 7}, true]);
  });
  it('labels chat models without brackets', () => {
    expect(modelLabel('codex', 'gpt-6-luna[xhigh]')).toBe('GPT-6 Luna · Глубоко');
    expect(modelLabel('claude-code', 'opus')).toBe('Claude Opus');
    expect(modelLabel('codex', null)).toBe('Codex · авто');
  });
});

describe('model routing (2.0.0-beta.36)', () => {
  const {routedChoice} = jest.requireActual('../models');
  const state = {config: {default: {provider: 'kimi', model: null, effort: 'fast'}, purposes: {}, revision: 3, updatedAt: 1},
    effective: {hub: {choice: {provider: 'kimi', model: null, effort: 'fast'}, source: 'default', usable: false, reason: 'Не подключён'},
      voice: {choice: {provider: 'claude-code', model: 'haiku', effort: 'fast'}, source: 'purpose', usable: true}, tasks: {choice: null, source: 'legacy'}, oneshot: {choice: null, source: 'legacy'}}};
  it('the chat\'s own pick wins, then the purpose, then the default; legacy shows the chat\'s model', () => {
    expect(routedChoice(state, {provider: 'codex', model: 'gpt-6-luna', effort: 'deep'}, false).source).toBe('chat');
    expect(routedChoice(state, null, true)).toMatchObject({source: 'purpose', choice: {model: 'haiku'}});
    expect(routedChoice(state, null, false)).toMatchObject({source: 'default', usable: false, reason: 'Не подключён'});
    expect(routedChoice(null, null, false).source).toBe('legacy');
  });
});

describe('local models and any-provider analytics (2.0.0-beta.37, server eeab150)', () => {
  const {localModels, resolveModelChoice, choiceText: text, choiceProblem: problem, pickerGroups, pickerModels, isPicked, providerProblem, purposeDetail, defaultDetail, PURPOSES, selectionOf: selection} = jest.requireActual('../models');
  const lan: ModelCatalogProvider = {id: 'openai:lan', label: 'Мой сервер', available: true, reason: null, kind: 'local', defaultModel: 'qwen3-8b',
    purposes: ['hub', 'voice', 'oneshot'], models: localModels(['qwen3-8b', 'org/model:q4', 'x/high', 'qwen3-8b', ' '])};
  const off: ModelCatalogProvider = {id: 'openai:off', label: 'Старый', available: false, reason: 'Выключено в «Подключения» — включите его там', kind: 'local', defaultModel: 'llama', purposes: ['hub', 'voice', 'oneshot'], models: []};
  const kimi: ModelCatalogProvider = {id: 'kimi', label: 'Kimi CLI', available: true, reason: null, purposes: ['hub', 'tasks', 'voice', 'oneshot'], models: []};
  const full: ModelCatalog = {providers: [...catalog.providers, kimi, lan, off]};

  it('ports localModels: opaque ids, every effort is the id itself, no duplicates or blanks', () => {
    expect(lan.models.map((m: {id: string}) => m.id)).toEqual(['qwen3-8b', 'org/model:q4', 'x/high']);
    expect(lan.models[2]).toEqual({id: 'x/high', name: 'x/high', blurb: 'Локальная модель на вашем сервере', variants: {fast: 'x/high', normal: 'x/high', deep: 'x/high'}});
  });
  it('a choice without a model runs on the provider\'s defaultModel; efforts mean nothing for local', () => {
    expect(resolveModelChoice({provider: 'openai:lan', model: null, effort: 'deep'}, full)).toEqual({provider: 'openai:lan', modelId: 'qwen3-8b'});
    expect(resolveModelChoice({provider: 'openai:lan', model: 'x/high', effort: 'fast'}, full).modelId).toBe('x/high');
    expect(resolveModelChoice({provider: 'kimi', model: null, effort: 'fast'}, full).modelId).toBeNull();
    expect(selection({provider: 'openai:lan', model: null, effort: 'normal'}, full)).toEqual({provider: 'openai:lan', model: 'qwen3-8b', reasoning: null});
  });
  it('names local choices readably: no effort, no «авто» when defaultModel exists', () => {
    expect(text({provider: 'openai:lan', model: 'org/model:q4', effort: 'deep'}, full)).toBe('org/model:q4 · локально');
    expect(text({provider: 'openai:lan', model: null, effort: 'normal'}, full)).toBe('qwen3-8b · локально');
    expect(text({provider: 'openai:gone', model: null, effort: 'normal'}, null)).toBe('gone · локально');
    expect(text({provider: 'kimi', model: null, effort: 'fast'}, full)).toBe('Kimi CLI · авто · Быстро');
    expect(modelLabel('openai:lan', 'org/model:q4')).toBe('org/model:q4 · локально');
    expect(problem({provider: 'openai:off', model: 'llama', effort: 'normal'}, full)).toBe('Выключено в «Подключения» — включите его там');
  });
  it('groups local connections as «Локальные» and lists a connection\'s default model when it has no list', () => {
    const groups = pickerGroups(full);
    expect(groups.providers.map((p: {id: string}) => p.id)).toEqual(['claude-code', 'codex', 'cursor', 'kimi']);
    expect(groups.local.map((p: {id: string}) => p.id)).toEqual(['openai:lan', 'openai:off']);
    expect(pickerModels(off).map((m: {id: string}) => m.id)).toEqual(['llama']);
    expect(isPicked({provider: 'openai:lan', model: null, effort: 'normal'}, lan, 'qwen3-8b')).toBe(true);
    expect(isPicked({provider: 'openai:lan', model: 'x/high', effort: 'normal'}, lan, 'qwen3-8b')).toBe(false);
  });
  it('the server\'s purposes decide: oneshot on Kimi and local, never tasks on local', () => {
    expect(providerProblem(kimi, 'oneshot')).toBeNull();
    expect(providerProblem(lan, 'oneshot')).toBeNull();
    expect(providerProblem(lan, 'hub')).toBeNull();
    expect(providerProblem(lan, 'tasks')).toBe('Не работает с файлами проекта');
    expect(providerProblem(catalog.providers[1], 'oneshot')).toBe('Для аналитики не подходит — ответит Claude');
    expect(providerProblem(off, 'hub')).toBe('Выключено в «Подключения» — включите его там');
    expect(providerProblem(lan, null)).toBeNull();
    expect(PURPOSES.find((p: {id: string}) => p.id === 'oneshot').title).toBe('Аналитика и советы');
  });
  it('a purpose line says what runs instead and that Claude backs up non-Claude analytics', () => {
    const state = {config: {default: {provider: 'kimi', model: null, effort: 'fast'}, purposes: {hub: {provider: 'openai:lan', model: 'qwen3-8b', effort: 'normal'}, oneshot: {provider: 'cursor', model: null, effort: 'normal'}}, revision: 4, updatedAt: 1},
      effective: {hub: {choice: {provider: 'openai:lan', model: 'qwen3-8b', effort: 'normal'}, source: 'purpose', usable: true, reason: null, fallback: null},
        voice: {choice: {provider: 'kimi', model: null, effort: 'fast'}, source: 'default', usable: true, reason: null, fallback: null},
        tasks: {choice: {provider: 'kimi', model: null, effort: 'fast'}, source: 'default', usable: true, reason: null, fallback: null},
        oneshot: {choice: {provider: 'cursor', model: null, effort: 'normal'}, source: 'purpose', usable: false, reason: 'Cursor не подходит для аналитики и советов', fallback: 'Claude'}}};
    expect(purposeDetail('hub', state, full)).toBe('qwen3-8b · локально');
    expect(purposeDetail('voice', state, full)).toBe('как по умолчанию');
    expect(purposeDetail('oneshot', state, full)).toBe('Cursor: Cursor не подходит для аналитики и советов. Будет использовано: Claude');
    const kimiOneshot = {...state, config: {...state.config, purposes: {}}, effective: {...state.effective, oneshot: {choice: {provider: 'kimi', model: null, effort: 'fast'}, source: 'default', usable: true, reason: null, fallback: null}}};
    expect(purposeDetail('oneshot', kimiOneshot, full)).toBe('как по умолчанию · если не ответит — Claude');
    const builtin = {...state, config: {default: null, purposes: {}, revision: 1, updatedAt: 1}, effective: {...state.effective, voice: {choice: {provider: 'claude-code', model: 'opus', effort: 'fast'}, source: 'builtin', usable: true}}};
    expect(purposeDetail('voice', builtin, full)).toBe('Не выбрано: быстрая модель — Claude Opus · Быстро');
  });
  it('voice on the built-in choice warns when the server says it cannot run', () => {
    const state = {config: {default: null, purposes: {}, revision: 1, updatedAt: 1}, effective: {
      hub: {choice: null, source: 'legacy'}, tasks: {choice: null, source: 'legacy'}, oneshot: {choice: null, source: 'legacy'},
      voice: {choice: {provider: 'claude-code', model: 'opus', effort: 'fast'}, source: 'builtin', usable: false, reason: 'Не выполнен вход', fallback: 'модель, выбранная в чате'}}};
    expect(purposeDetail('voice', state, full)).toBe('Claude: Не выполнен вход. Будет использовано: модель, выбранная в чате');
  });
  it('the «По умолчанию» row is judged by a purpose that follows it, never by «Ассистент» with its own local model', () => {
    const local = {provider: 'openai:lan', model: 'qwen3-8b', effort: 'normal'}, kimiChoice = {provider: 'kimi', model: null, effort: 'fast'};
    const down = {choice: local, source: 'purpose', usable: false, reason: 'Не отвечает — сервер недоступен', fallback: 'модель, выбранная в чате'};
    const ok = {choice: kimiChoice, source: 'default', usable: true, reason: null, fallback: null};
    const state = {config: {default: kimiChoice, purposes: {hub: local}, revision: 2, updatedAt: 1}, effective: {hub: down, tasks: ok, voice: ok, oneshot: ok}};
    expect(defaultDetail(state, full)).toBeNull();
    expect(purposeDetail('hub', state, full)).toBe('Мой сервер: Не отвечает — сервер недоступен. Будет использовано: модель, выбранная в чате');
    const kimiDown = {...ok, usable: false, reason: 'Не подключён', fallback: 'Claude'};
    const broken = {...state, effective: {hub: {...down, usable: true, reason: null, fallback: null}, tasks: kimiDown, voice: kimiDown, oneshot: kimiDown}};
    expect(defaultDetail(broken, full)).toBe('Kimi CLI: Не подключён. Будет использовано: Claude');
    expect(defaultDetail({...state, config: {...state.config, default: null}}, full)).toBeNull();
  });
});
