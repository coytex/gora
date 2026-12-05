import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {TextInput} from 'react-native';
import {COMPOSER_MAX_HEIGHT, ComposerInput} from '../ComposerInput';
import {RunFailure} from '../RunFailure';

const texts = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());
const buttons = (tree: renderer.ReactTestRenderer) => tree.root.findAll(n => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function');

describe('composer input', () => {
  it('is multiline and grows to 168 (about six lines, no one-line cap), scrolling inside after that', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ComposerInput value={'раз\nдва\nтри\nчетыре'} onChangeText={() => {}} placeholder="Сообщение" label="Сообщение"/>);});
    const input = tree.root.findByType(TextInput);
    expect(input.props.multiline).toBe(true);
    expect(input.props.numberOfLines).toBeUndefined();
    expect(COMPOSER_MAX_HEIGHT).toBe(168);
    const style = Object.assign({}, ...[input.props.style].flat(Infinity));
    expect(style.maxHeight).toBe(168);
    expect(style.minHeight).toBe(44);
    expect(style.fontSize).toBe(17);
    expect(style.lineHeight).toBe(24);
    expect(input.props.textAlignVertical).toBe('top');
    expect(input.props.scrollEnabled).toBe(true);
  });
});

describe('failed answer block', () => {
  it('folds the technical tail behind «Подробнее» and offers «Повторить» and «Сменить модель»', () => {
    const retry = jest.fn(), change = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<RunFailure details="npm error A complete log of this run can be found in: x-debug-0.log" onRetry={retry} onChangeModel={change}/>);});
    expect(texts(tree)).not.toContain('npm error');
    expect(texts(tree)).toContain('Подробнее');
    act(() => {tree.root.findAll(n => n.props.accessibilityRole === 'button')[0].props.onPress();});
    expect(texts(tree)).toContain('npm error A complete log');
    act(() => {buttons(tree).find(n => n.props.accessibilityLabel === 'Повторить')!.props.onPress();});
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => {buttons(tree).find(n => n.props.accessibilityLabel === 'Сменить модель')!.props.onPress();});
    expect(change).toHaveBeenCalledTimes(1);
  });
  it('shows just the reason when there is nothing technical and nothing to do', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<RunFailure reason="Ответ остановлен." tone="muted"/>);});
    expect(texts(tree)).toContain('Ответ остановлен.');
    expect(texts(tree)).not.toContain('Подробнее');
    expect(buttons(tree)).toHaveLength(0);
  });
});
