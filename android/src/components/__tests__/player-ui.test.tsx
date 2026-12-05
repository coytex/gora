/** D47: the mini-player and the full player on the app's own theme, one speed chip, a queue with the word «играет», no repeat/shuffle/offline. */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {DeviceEventEmitter, Text} from 'react-native';
import {MiniPlayer} from '../Player';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const queue = Array.from({length: 3}, (_, i) => ({id: `file:${i}`, title: `Трек ${i + 1}`, artist: i === 1 ? 'Группа' : null}));
const state = (extra: Record<string, unknown> = {}) => ({index: 1, count: 3, playing: true, buffering: false, ended: false, position: 83000, duration: 296000, buffered: 100000, rate: 1.25, repeat: 'off', shuffle: false, id: 'file:1', title: 'Трек 2', artist: 'Группа', album: 'Альбом', queue, ...extra});
const texts = (root: ReactTestInstance) => root.findAllByType(Text).map(node => [].concat(node.props.children).join(''));
const labels = (root: ReactTestInstance) => root.findAll(node => typeof node.props.accessibilityLabel === 'string' && typeof node.props.onPress === 'function').map(node => node.props.accessibilityLabel as string);
async function mount(extra?: Record<string, unknown>) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<MiniPlayer/>);});
  await act(async () => {DeviceEventEmitter.emit('playerState', JSON.stringify(state(extra)));});
  return tree;
}

describe('MiniPlayer (D47)', () => {
  it('title, artist and two buttons: «Пауза» and «Закрыть плеер»; no «next»', async () => {
    const tree = await mount();
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Трек 2', 'Группа']));
    expect(labels(tree.root)).toEqual(expect.arrayContaining(['Пауза', 'Закрыть плеер']));
    expect(labels(tree.root).join('|')).not.toMatch(/Следующий|Предыдущий/u);
    act(() => tree.unmount());
  });
  it('without an artist the second line is «1:23 / 4:56»; an error shows as a word', async () => {
    let tree = await mount({artist: null});
    expect(texts(tree.root)).toContain('1:23 / 4:56');
    act(() => tree.unmount());
    tree = await mount({artist: null, error: 'Нет связи', playing: false});
    expect(texts(tree.root)).toContain('Нет связи');
    expect(labels(tree.root)).toContain('Играть');
    act(() => tree.unmount());
  });
  it('tapping the strip raises the full player: «3 из 12»-style header, queue, one speed chip «×1,25», 15 s buttons only', async () => {
    const tree = await mount();
    const open = tree.root.find(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith('Сейчас играет') && typeof node.props.onPress === 'function');
    await act(async () => {open.props.onPress(); await new Promise(resolve => setTimeout(resolve, 80));});
    const all = texts(tree.root);
    expect(all).toEqual(expect.arrayContaining(['2 из 3', '×1,25', '1:23', '−3:33']));
    const buttons = labels(tree.root);
    expect(buttons).toEqual(expect.arrayContaining(['Свернуть', 'Очередь', 'Назад на 15 секунд', 'Вперёд на 15 секунд', 'Скорость ×1,25']));
    expect(buttons.join('|')).not.toMatch(/Перемешать|Повтор|офлайн|Офлайн|Предыдущий|Следующий трек/u);
    expect(all).not.toContain('Перемешать');
    act(() => tree.unmount());
  });
  it('the queue marks the current track with the word «играет», not a symbol', async () => {
    const tree = await mount();
    const open = tree.root.find(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith('Сейчас играет') && typeof node.props.onPress === 'function');
    await act(async () => {open.props.onPress(); await new Promise(resolve => setTimeout(resolve, 80));});
    const queueButton = tree.root.find(node => node.props.accessibilityLabel === 'Очередь' && typeof node.props.onPress === 'function');
    await act(async () => {queueButton.props.onPress();});
    const all = texts(tree.root);
    expect(all).toContain('играет');
    expect(all.filter(text => text === 'играет')).toHaveLength(1);
    expect(all.join('')).not.toContain('▶');
    act(() => tree.unmount());
  });
});
