/** A20 sheet and the A21/A22 popup as the person sees them: what is listed, what a tap reports, every state. */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';

jest.mock('../../native', () => ({call: jest.fn(), errorText: String, failureText: String, errorCode: () => 'RPC_ERROR', bridge: {}, Native: {haptic: jest.fn()}}));
import {ModelChooser} from '../ModelChooser';
import {ComposerPopup} from '../ComposerPopup';
import type {CatalogState} from '../../gora/chat-model';
import type {ModelCatalog, ModelChoice} from '../../gora/models';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => {jest.useFakeTimers();});
const m = (id: string, name: string, extra: object = {}) => ({id, name, blurb: `про ${name}`, variants: {fast: id, normal: id, deep: id}, ...extra});
const catalog = {providers: [
  {id: 'claude-code', label: 'Claude', available: true, reason: null, purposes: ['hub', 'tasks'], models: [m('opus', 'Opus'), m('sonnet', 'Sonnet')]},
  {id: 'acp:codex', label: 'Codex', available: true, reason: null, purposes: ['hub', 'tasks'], models: [m('gpt-6', 'GPT-6', {reasoning: {levels: ['low', 'medium', 'high'], defaultLevel: 'medium', ultra: 'fanout'}})]},
  {id: 'acp:kimi', label: 'Kimi', available: false, reason: 'Нет входа', reasonCode: 'not-connected', purposes: ['hub'], models: [m('k2', 'Kimi K2')]},
]} as unknown as ModelCatalog;
const state = (over: Partial<CatalogState> = {}): CatalogState => ({catalog, loading: false, error: null, reload: jest.fn(), ...over});
const current: ModelChoice = {provider: 'claude-code', model: 'opus', effort: 'deep'};
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(entry => [entry.props.children].flat(5).filter(x => typeof x === 'string').join(''));
const press = (tree: renderer.ReactTestRenderer, label: string | RegExp) => {
  const hit = tree.root.findAll(node => typeof node.props.onPress === 'function' && typeof node.props.accessibilityLabel === 'string' && (typeof label === 'string' ? node.props.accessibilityLabel.startsWith(label) : label.test(node.props.accessibilityLabel)))[0];
  if (!hit) throw new Error(`no button ${label}`);
  return act(async () => {hit.props.onPress();});
};
const chooser = async (props: Partial<React.ComponentProps<typeof ModelChooser>> = {}) => {
  const onPick = jest.fn(), onClose = jest.fn(), onAction = jest.fn(), onBlocked = jest.fn();
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<ModelChooser visible onClose={onClose} title="Этот чат" currentText="Агент · Opus · Глубоко" current={current} state={state()} onPick={onPick} onAction={onAction} onBlocked={onBlocked}
    has={{login: true, limits: true, all: true}} {...props}/>);});
  return {tree, onPick, onClose, onAction, onBlocked};
};

describe('ModelChooser (A20)', () => {
  it('titles the sheet «Этот чат», says what runs now, lists providers with their models and the grey one with its reason and «Войти»', async () => {
    const {tree} = await chooser();
    const all = texts(tree.root);
    expect(all).toEqual(expect.arrayContaining(['Этот чат', 'сейчас: Агент · Opus · Глубоко', 'Claude', 'Opus', 'Sonnet', 'Codex', 'Kimi', 'нет входа', 'Все модели и провайдеры']));
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Войти: Kimi').length).toBeGreaterThan(0);
  });
  it('a tap on a model reports it with the chosen scope at once (the screen closes the sheet and shows «Отменить»)', async () => {
    const {tree, onPick} = await chooser({canDefault: true});
    await press(tree, 'Sonnet');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({provider: 'claude-code', model: 'sonnet'}), 'chat');
    await press(tree, 'Сделать по умолчанию');
    await press(tree, 'Sonnet');
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({model: 'sonnet'}), 'default');
  });
  it('a grey provider cannot be picked; «Войти» goes to the connections', async () => {
    const {tree, onPick, onAction} = await chooser();
    const row = tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith('Kimi K2'))[0];
    expect(row.props.disabled).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
    await press(tree, 'Войти: Kimi');
    expect(onAction).toHaveBeenCalledWith('login');
  });
  it('the mode segment and its one-line meaning are shown only where the chat has a mode', async () => {
    const onChange = jest.fn();
    const withMode = await chooser({mode: {value: 'agent', onChange}});
    expect(texts(withMode.tree.root)).toEqual(expect.arrayContaining(['Режим', 'Агент меняет файлы и запускает команды']));
    const without = await chooser();
    expect(texts(without.tree.root)).not.toContain('Режим');
  });
  it('Gora: «Для ассистента» and «По умолчанию» instead of the switch; in voice mode «Для голоса»', async () => {
    const hub = await chooser({hub: {voice: false, hasOwn: true, canSettings: true}, onAsSettings: jest.fn()});
    expect(texts(hub.tree.root)).toEqual(expect.arrayContaining(['Для ассистента', 'По умолчанию', 'Только для этого чата']));
    expect(hub.tree.root.findAll(node => node.props.accessibilityLabel === 'Как в настройках').length).toBeGreaterThan(0);
    await press(hub.tree, 'Sonnet');
    const voice = await chooser({hub: {voice: true, hasOwn: false, canSettings: true}, onAsSettings: jest.fn()});
    expect(texts(voice.tree.root)).toContain('Для голоса');
    expect(voice.tree.root.findAll(node => node.props.accessibilityLabel === 'Как в настройках')).toHaveLength(0);
  });
  it('a role without settings write gets neither the switch nor the Gora scopes', async () => {
    const plain = await chooser({canDefault: false});
    expect(plain.tree.root.findAll(node => node.props.accessibilityLabel === 'Сделать по умолчанию')).toHaveLength(0);
    const hub = await chooser({hub: {voice: false, hasOwn: false, canSettings: false}});
    expect(texts(hub.tree.root)).not.toContain('Для ассистента');
  });
  it('the levels of the current model: real words and «Ультракод»; a tap on a level applies to the current model', async () => {
    const codex: ModelChoice = {provider: 'acp:codex', model: 'gpt-6', effort: 'normal'};
    const {tree, onPick} = await chooser({current: codex, currentText: 'GPT-6 · Средний'});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Насколько думать', 'Низкий', 'Средний', 'Высокий', 'Ультракод']));
    await press(tree, 'Ультракод');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({provider: 'acp:codex', ultra: true}), 'chat', true);
  });
  it('a local model says its depth cannot be set', async () => {
    const local = {providers: [{id: 'local:a', kind: 'local', label: 'Локальная', available: true, reason: null, purposes: ['hub'], defaultModel: 'qwen', models: [m('qwen', 'qwen')]}]} as unknown as ModelCatalog;
    const {tree} = await chooser({state: state({catalog: local}), current: {provider: 'local:a', model: 'qwen', effort: 'normal'}});
    expect(texts(tree.root)).toContain('Глубина для них не настраивается');
  });
  it('loading: a skeleton, no list; error: the words, the chosen model stays, «Повторить» reloads', async () => {
    const loading = await chooser({state: state({catalog: null, loading: true})});
    expect(loading.tree.root.findAll(node => node.props.accessibilityLabel === 'Загружаем модели').length).toBeGreaterThan(0);
    const reload = jest.fn();
    const failed = await chooser({state: state({catalog: null, error: 'HTTP_500', reload})});
    expect(texts(failed.tree.root)).toEqual(expect.arrayContaining(['Не удалось загрузить модели', 'Выбранное остаётся: Агент · Opus · Глубоко']));
    await press(failed.tree, 'Повторить');
    expect(reload).toHaveBeenCalled();
  });
  it('offline: the saved models show, applying answers «Нет связи»', async () => {
    const {tree, onPick, onBlocked} = await chooser({offline: true});
    expect(texts(tree.root)).toContain('Нет связи. Показаны сохранённые модели.');
    await press(tree, 'Sonnet');
    expect(onPick).not.toHaveBeenCalled();
    expect(onBlocked).toHaveBeenCalledWith('Нет связи');
  });
  it('a link to a page that does not exist is not shown', async () => {
    const {tree} = await chooser({has: {}});
    expect(texts(tree.root)).not.toContain('Все модели и провайдеры');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Войти: Kimi')).toHaveLength(0);
  });
});

describe('ComposerPopup (A21, A22)', () => {
  const render = async (props: Partial<React.ComponentProps<typeof ComposerPopup>>) => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ComposerPopup label="Команды" sections={[]} {...props}/>);});
    return tree;
  };
  it('rows with a title, the explanation and the «своя» mark; a tap runs the row', async () => {
    const onPress = jest.fn();
    const tree = await render({sections: [{key: 'c', rows: [{key: 'r', icon: 'list', title: '/release', line: 'Подготовить заметки', tag: 'своя', onPress}]}]});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['/release', 'Подготовить заметки', 'своя']));
    await press(tree, '/release');
    expect(onPress).toHaveBeenCalled();
  });
  it('groups carry their titles; no rows say why in one line', async () => {
    const tree = await render({label: 'Упоминания', sections: [{key: 'files', title: 'Файлы', rows: [{key: 'a', icon: 'file', title: 'README.md', onPress: jest.fn()}]}, {key: 'skills', title: 'Навыки', rows: [{key: 'b', icon: 'puzzle', title: 'unslop', onPress: jest.fn()}]}]});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Файлы', 'Навыки']));
    const none = await render({empty: 'Нет такой команды'});
    expect(texts(none.root)).toContain('Нет такой команды');
    const offline = await render({empty: 'Ничего не найдено', note: 'Нет связи'});
    expect(texts(offline.root)).toEqual(expect.arrayContaining(['Нет связи', 'Ничего не найдено']));
  });
});
