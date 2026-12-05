jest.mock('../../native', () => ({call: jest.fn()}));
import {isPicked, modelKey, pickerSections, type ModelCatalog, type ModelCatalogProvider} from '../models';

const variants = (id: string) => ({fast: id, normal: id, deep: id});
const cloud = (id: string, available: boolean, purposes: string[] = ['hub', 'tasks']): ModelCatalogProvider => ({id, label: id, available, reason: available ? null : 'Не подключён — подключите в «Подключения»', purposes, models: available ? [{id: `${id}-m`, name: `${id} model`, blurb: '', variants: variants(`${id}-m`)}] : []} as unknown as ModelCatalogProvider);
const local = (id: string, models: string[], available = true): ModelCatalogProvider => ({id, label: `Подключение ${id}`, kind: 'local', available, reason: null, purposes: ['hub'], defaultModel: models[0] ?? null, models: models.map(name => ({id: name, name, blurb: '', variants: variants(name)}))} as unknown as ModelCatalogProvider);

describe('model picker sections (wave 2)', () => {
  const catalog = {providers: [cloud('cursor', false), cloud('claude-code', true), cloud('codex', false), cloud('kimi', true, ['hub']), local('openai:a', ['Lfm2.5 8b A1b Hermes']), local('openai:b', ['lfm2.5-8b-a1b-hermes', 'qwen3-8b'])]} as unknown as ModelCatalog;
  it('puts connected providers first and folds the not connected ones away with their reason', () => {
    const sections = pickerSections(catalog, null);
    expect(sections.ready.map(row => row.provider.id)).toEqual(['claude-code', 'kimi']);
    expect(sections.off.map(row => row.provider.id)).toEqual(['cursor', 'codex']);
    expect(sections.off[0].why).toMatch(/Не подключён/u);
  });
  it('lists providers the purpose cannot use after the usable ones, greyed with the reason', () => {
    const sections = pickerSections(catalog, 'tasks');
    expect(sections.ready.map(row => row.provider.id)).toEqual(['claude-code', 'kimi']);
    expect(sections.ready[0].why).toBeNull();
    expect(sections.ready[1].why).toMatch(/Не подходит/u);
  });
  it('shows one row for the same local model however it is spelled', () => {
    const rows = pickerSections(catalog, null).local;
    expect(rows.map(row => modelKey(row.model.id))).toEqual(['lfm258ba1bhermes', 'qwen38b']);
    expect(modelKey('Lfm2.5 8b A1b Hermes')).toBe(modelKey('lfm2.5-8b-a1b-hermes'));
  });
  it('prefers the row the purpose can use over a greyed duplicate', () => {
    const mixed = {providers: [{...local('openai:a', ['qwen3-8b']), purposes: []}, local('openai:b', ['Qwen3 8B'])]} as unknown as ModelCatalog;
    const rows = pickerSections(mixed, 'hub').local;
    expect(rows).toHaveLength(1);
    expect(rows[0].provider.id).toBe('openai:b');
    expect(rows[0].why).toBeNull();
  });
  it('marks the current model even when the chat stores another spelling of it', () => {
    const provider = local('openai:a', ['lfm2.5-8b-a1b-hermes']);
    expect(isPicked({provider: 'openai:a', model: 'Lfm2.5 8b A1b Hermes', effort: 'normal'}, provider, 'lfm2.5-8b-a1b-hermes')).toBe(true);
    expect(isPicked({provider: 'openai:a', model: 'other', effort: 'normal'}, provider, 'lfm2.5-8b-a1b-hermes')).toBe(false);
  });
});
