import {engineLabel, runModelLabel} from '../engine-label';
import {rememberProviderNames, resetProviderNames} from '../provider-names';

const UUID = '7f3c2a10-5b1d-4e8a-9c3f-0123456789ab';
beforeEach(() => resetProviderNames());

describe('engineLabel', () => {
  it('says the provider alone when the server sent no model (an old server)', () => {
    expect(engineLabel({provider: 'claude-code'})).toBe('Claude');
    expect(engineLabel({provider: 'kimi', model: null, effort: null})).toBe('Kimi');
    expect(engineLabel({})).toBe('');
  });
  it('leaves the provider out when the model already names it, and adds the level', () => {
    expect(engineLabel({provider: 'claude-code', model: 'claude-sonnet-4-5'})).toBe('Claude Sonnet 4.5');
    expect(engineLabel({provider: 'kimi', model: 'kimi-k2', effort: 'high'})).toBe('Kimi K2 · Глубоко');
    expect(engineLabel({provider: 'codex', model: 'gpt-6-luna[xhigh]'})).toBe('Codex · GPT-6 Luna · Глубоко');
  });
  it('writes the level the id has itself, never twice', () => {
    expect(runModelLabel('codex', 'gpt-6-luna[xhigh]', 'low')).toBe('GPT-6 Luna · Глубоко');
  });
  it('an unknown level word is ignored', () => {
    expect(engineLabel({provider: 'codex', model: 'gpt-6-luna', effort: 'weird'})).toBe('Codex · GPT-6 Luna');
  });
  it('never shows a connection id: a local model is its own name, with no model the catalog name or «Локальная модель»', () => {
    expect(engineLabel({provider: `openai:${UUID}`, model: 'qwen3-8b'})).toBe('qwen3-8b · локально');
    expect(engineLabel({provider: `acp:local-${UUID}`, model: 'org/qwen3:q4'})).not.toContain(UUID);
    expect(engineLabel({provider: `openai:${UUID}`})).toBe('Локальная модель');
    rememberProviderNames([{id: `openai:${UUID}`, name: 'Сервер Gora'}]);
    expect(engineLabel({provider: `openai:${UUID}`})).toBe('Сервер Gora');
  });
});
