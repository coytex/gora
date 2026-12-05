import React from 'react';
import {Text} from 'react-native';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {ChatNotice, ChatNoticeAction} from '../ChatNotice';
import {PillButton} from '../card-styles';
import {ScrollDown} from '../MessageMenu';
import {RunFailure} from '../RunFailure';

const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element);}); return tree;};
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children as never).join(''));
const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(5).filter(Boolean));

describe('ChatNotice', () => {
  it('shows the text with its actions; an error is announced as an alert', () => {
    const onPress = jest.fn();
    const tree = render(<ChatNotice tone="error" text="Нет связи" actions={<ChatNoticeAction label="Повторить" onPress={onPress}/>}/>);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Нет связи', 'Повторить']));
    expect(tree.root.findAll(node => node.props.accessibilityRole === 'alert').length).toBeGreaterThan(0);
    act(() => {tree.root.findAll(node => node.props.accessibilityLabel === 'Повторить' && node.props.onPress)[0].props.onPress();});
    expect(onPress).toHaveBeenCalled();
  });
  it('a stopped answer is a quiet info line, not an alert', () => {
    const tree = render(<RunFailure reason="Ответ остановлен." tone="muted"/>);
    expect(tree.root.findAll(node => node.props.accessibilityRole === 'alert')).toHaveLength(0);
  });
});

describe('PillButton', () => {
  it('is a 44 dp pill; loading and disabled both block the press', () => {
    const onPress = jest.fn();
    const tree = render(<PillButton title="Да" onPress={onPress} loading/>);
    const button = tree.root.findAll(node => node.props.accessibilityRole === 'button')[0];
    expect(button.props.disabled).toBe(true);
    const pill = tree.root.findAll(node => flat(node.props.style).borderRadius === 22)[0];
    expect(flat(pill.props.style).minHeight).toBe(44);
  });
});

describe('ScrollDown', () => {
  it('places itself over the composer zone: `bottom` and a centred strip by default', () => {
    const tree = render(<ScrollDown onPress={() => {}} bottom={140}/>);
    const strip = tree.root.findAll(node => flat(node.props.style).position === 'absolute')[0];
    expect(flat(strip.props.style)).toMatchObject({bottom: 140, alignItems: 'center'});
  });
  it('can sit at the right edge', () => {
    const tree = render(<ScrollDown onPress={() => {}} align="right"/>);
    const strip = tree.root.findAll(node => flat(node.props.style).position === 'absolute')[0];
    expect(flat(strip.props.style)).toMatchObject({bottom: 12, alignItems: 'flex-end'});
  });
});
