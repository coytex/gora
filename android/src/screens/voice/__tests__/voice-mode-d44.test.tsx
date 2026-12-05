/** D44: the error is a line of the feed with one word-button; a role without chats gets NoAccess, never an open microphone. */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Linking, Text} from 'react-native';
import {ErrorLine, VoiceMode} from '../VoiceMode';
import {resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const texts = (root: ReactTestInstance) => root.findAllByType(Text).map(node => [].concat(node.props.children).join(''));
const press = (root: ReactTestInstance, label: string) => act(async () => {root.find(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function').props.onPress();});

describe('VoiceMode errors (D44)', () => {
  it('no microphone: «Разрешите микрофон» and «Открыть настройки» instead of «Повторить»', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ErrorLine code="MIC_PERMISSION_DENIED" onRetry={jest.fn()} onText={jest.fn()}/>);});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Разрешите микрофон', 'Открыть настройки']));
    expect(texts(tree.root)).not.toContain('Повторить');
    await press(tree.root, 'Открыть настройки');
    expect(open).toHaveBeenCalled();
    act(() => tree.unmount()); open.mockRestore();
  });
  it('no speech recognition: the text and «Писать текстом»', async () => {
    const onText = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ErrorLine code="SPEECH_UNAVAILABLE" onRetry={jest.fn()} onText={onText}/>);});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Распознавание речи недоступно на этом телефоне. Можно писать текстом.', 'Писать текстом']));
    await press(tree.root, 'Писать текстом');
    expect(onText).toHaveBeenCalled();
    act(() => tree.unmount());
  });
  it('a send that failed or a phrase not heard: the words and «Повторить»', async () => {
    const retry = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ErrorLine code="SEND_FAILED" onRetry={retry} onText={jest.fn()}/>);});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Не удалось отправить — попробуйте ещё раз.', 'Повторить']));
    await press(tree.root, 'Повторить');
    expect(retry).toHaveBeenCalled();
    act(() => tree.unmount());
  });
});

describe('VoiceMode access (D44)', () => {
  afterEach(() => resetAccess());
  it('a role without chats sees NoAccess for «Чаты» and a way back', async () => {
    setRole({preset: 'custom', areas: {chats: 'none', projects: 'none', terminal: 'none', files: 'full', hub: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}});
    const close = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<VoiceMode view={null} send={async () => true} onClose={close}/>);});
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Нет доступа для этого телефона']));
    expect(texts(tree.root).join(' ')).toContain('«Чаты»');
    await press(tree.root, 'Назад');
    expect(close).toHaveBeenCalled();
    act(() => tree.unmount());
  });
});
