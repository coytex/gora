import React, {useState} from 'react';
import renderer, {act} from 'react-test-renderer';
import {TextInput} from 'react-native';
import {ComposerInput} from '../../components/ComposerInput';
import {SecretOffer} from '../../components/SecretOffer';
import {SecretChipView, SecretChips, SecretsContext} from '../../components/SecretChip';
import {splitMentions, withSecretTokens} from '../../components/message-text';
import {useSecretCapture} from '../secrets';
import type {SecretMeta} from '../contracts';

jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: jest.fn(() => ({data: null}))}));

const KEY = 'sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1';
const KEY2 = 'ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6';
const json = (node: renderer.ReactTestRenderer) => JSON.stringify(node.toJSON());
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element);}); return tree;};

type Probe = {text: string; seen: string[]; cap: ReturnType<typeof useSecretCapture>};
function Harness({save, probe, projectId = 'p1', existing = []}: {save: jest.Mock; probe: Probe; projectId?: string | null; existing?: string[]}) {
  const [text, setTextState] = useState('');
  const setText = (update: string | ((previous: string) => string)) => setTextState(previous => {const next = typeof update === 'function' ? update(previous) : update; probe.seen.push(next); return next;});
  const cap = useSecretCapture({existing, projectId, setText, save});
  probe.text = text; probe.cap = cap;
  return <>
    <ComposerInput value={text} onChangeText={value => setText(value)} onPaste={cap.intercept} placeholder="Сообщение" label="Сообщение"/>
    {cap.offer ? <SecretOffer offer={cap.offer} onEdit={cap.edit} onAccept={() => void cap.accept()} onDismiss={cap.dismiss}/> : null}
  </>;
}
const mount = (props: Partial<React.ComponentProps<typeof Harness>> = {}) => {
  const probe: Probe = {text: '', seen: [], cap: undefined as never}, save = jest.fn(async () => ({} as SecretMeta));
  let tree!: renderer.ReactTestRenderer;
  act(() => {tree = renderer.create(<Harness save={save} probe={probe} {...props}/>);});
  const type = (value: string) => act(() => {tree.root.findByType(TextInput).props.onChangeText(value);});
  const press = (label: string) => tree.root.findAll(n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0];
  return {tree, probe, save, type, press};
};

describe('paste capture in the composer', () => {
  it('cuts a pasted key out of the field at once: the text never holds the value, the offer shows NAME and the tail', () => {
    const {tree, probe, type} = mount();
    type(KEY);
    expect(probe.text).toBe('');
    expect(probe.seen.some(text => text.includes(KEY))).toBe(false);
    expect(probe.cap.offer).toMatchObject({name: 'ANTHROPIC_API_KEY', scope: 'project', canProject: true, tail: KEY.slice(-4)});
    expect(json(tree)).toContain('Сохранить как секрет');
    expect(json(tree)).toContain(`••••${KEY.slice(-4)}`);
    expect(json(tree)).not.toContain(KEY);
  });
  it('«Сохранить» sends the value to the server and puts the token where the key was, between the words around it', async () => {
    const {tree, probe, save, type, press} = mount();
    type('use  now');
    type(`use ${KEY} now`);
    expect(probe.text).toBe('use  now');
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(save).toHaveBeenCalledWith({name: 'ANTHROPIC_API_KEY', value: KEY, scope: 'project', projectId: 'p1'});
    expect(probe.text).toBe('use {{secret:ANTHROPIC_API_KEY}} now');
    expect(probe.seen.every(text => !text.includes(KEY))).toBe(true);
    expect(probe.cap.offer).toBeNull();
    expect(json(tree)).not.toContain(KEY);
  });
  it('the name is editable, the scope switches to «Все проекты», a taken name gets _2', async () => {
    const {probe, save, type, press} = mount({existing: ['ANTHROPIC_API_KEY']});
    type(KEY);
    expect(probe.cap.offer?.name).toBe('ANTHROPIC_API_KEY_2');
    act(() => probe.cap.edit({name: 'my claude key', scope: 'global'}));
    expect(probe.cap.offer).toMatchObject({name: 'MY_CLAUDE_KEY', scope: 'global'});
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(save).toHaveBeenCalledWith({name: 'MY_CLAUDE_KEY', value: KEY, scope: 'global', projectId: 'p1'});
    expect(probe.text).toBe('{{secret:MY_CLAUDE_KEY}}');
  });
  it('a bad name is refused before any call; a failed save keeps the offer and the value out of the text', async () => {
    const {probe, save, type, press} = mount();
    type(KEY);
    act(() => probe.cap.edit({name: 'PATH'}));
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(save).not.toHaveBeenCalled();
    expect(probe.cap.offer?.error).toMatch(/занято/u);
    act(() => probe.cap.edit({name: 'OK_KEY'}));
    save.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(probe.cap.offer).not.toBeNull();
    expect(probe.cap.offer?.busy).toBe(false);
    expect(probe.text).toBe('');
  });
  it('«Как текст» puts the key back (the server safety net catches it on send)', () => {
    const {probe, save, type, press} = mount();
    type(KEY);
    act(() => press('Вставить как текст').props.onPress());
    expect(probe.text).toBe(KEY);
    expect(probe.cap.offer).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
  it('without a project the scope is global only; Home passes none', async () => {
    const {tree, probe, save, type, press} = mount({projectId: null});
    type(KEY);
    expect(probe.cap.offer).toMatchObject({scope: 'global', canProject: false});
    expect(json(tree)).not.toContain('"Проект"');
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(save).toHaveBeenCalledWith({name: 'ANTHROPIC_API_KEY', value: KEY, scope: 'global', projectId: null});
  });
  it('two keys in one paste are offered one after another and both tokens land in order', async () => {
    const {probe, save, type, press} = mount();
    type(`a ${KEY} b ${KEY2} c`);
    expect(probe.text).toBe('a  b  c');
    expect(probe.cap.offer).toMatchObject({name: 'ANTHROPIC_API_KEY', more: 1});
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(probe.cap.offer).toMatchObject({name: 'GITHUB_TOKEN', more: 0});
    await act(async () => {press('Сохранить как секрет').props.onPress();});
    expect(save).toHaveBeenCalledTimes(2);
    expect(probe.text).toBe('a {{secret:ANTHROPIC_API_KEY}} b {{secret:GITHUB_TOKEN}} c');
  });
  it('typing and ordinary pastes pass through untouched', () => {
    const {probe, type} = mount();
    type('привет');
    type('привет, это обычный абзац текста без ключей');
    expect(probe.text).toBe('привет, это обычный абзац текста без ключей');
    expect(probe.cap.offer).toBeNull();
  });
});

describe('secret chips', () => {
  const meta = (name: string, last4: string): SecretMeta => ({id: name, scope: 'global', projectId: null, name, last4, createdAt: 1, updatedAt: 1, lastUsedAt: null});
  it('shows NAME ••••tail with a key, a deleted secret as «удалён», unknown tails as the bare name', () => {
    expect(json(render(<SecretChipView name="OPENAI_API_KEY" tail="ab12"/>))).toMatch(/"OPENAI_API_KEY".*" ••••ab12"/su);
    expect(json(render(<SecretChipView name="OLD_KEY" gone/>))).toMatch(/"OLD_KEY".*" · удалён"/su);
    expect(json(render(<SecretChipView name="NEW_KEY"/>))).not.toContain('••••');
    const map = new Map([['A_KEY', meta('A_KEY', 'wxyz')]]);
    const tree = render(<SecretsContext.Provider value={map}><SecretChips names={['A_KEY', 'A_KEY', 'GONE_KEY']}/></SecretsContext.Provider>);
    const text = json(tree);
    expect(text).toMatch(/"A_KEY".*" ••••wxyz"/su);
    expect(text).toMatch(/"GONE_KEY".*" · удалён"/su);
    expect(text.match(/" ••••wxyz"/gu)).toHaveLength(1);
  });
  it('an owner bubble: tokens leave the text and become chips; both spellings; «Повторить» keeps them', () => {
    const split = splitMentions('Возьми {{secret:OPENAI_API_KEY}} для деплоя и @[secret:DB_PASSWORD]');
    expect(split.secrets).toEqual(['OPENAI_API_KEY', 'DB_PASSWORD']);
    expect(split.text).not.toContain('secret:');
    expect(withSecretTokens(split)).toContain('{{secret:OPENAI_API_KEY}}');
    expect(splitMentions('{{secret:ONLY_KEY}}')).toMatchObject({text: '', secrets: ['ONLY_KEY']});
    expect(splitMentions('без секретов').secrets).toEqual([]);
  });
});
