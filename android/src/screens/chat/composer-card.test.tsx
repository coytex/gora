/** The agent window's composer card, header and metrics (spec «Окно агента», parts A and B). */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';
import {ComposerCard, ComposerLocked, type ComposerCardProps} from '../../components/ComposerCard';
import {ChatHeader} from './ChatHeader';
import {CHAT, withAlpha} from './chat-metrics';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flat = (style: unknown) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const buttons = (tree: renderer.ReactTestRenderer) => tree.root.findAll(n => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function' || n.props.accessibilityRole === 'button' && typeof n.props.onLongPress === 'function');
const labels = (tree: renderer.ReactTestRenderer) => [...new Set(buttons(tree).map(n => n.props.accessibilityLabel))];
const make = (patch: Partial<ComposerCardProps> = {}) => {
  let tree!: renderer.ReactTestRenderer;
  act(() => {tree = renderer.create(<ComposerCard value="" onChangeText={() => {}} placeholder="Сообщение" label="Сообщение" plus={{label: 'Добавить', onPress: jest.fn()}}
    pill={{label: 'Claude · Opus · High', a11yLabel: 'Модель и усилие: Claude · Opus · High', onPress: jest.fn()}} mic={{label: 'Сказать голосом', listening: false, processing: false, pressProps: {onPress: jest.fn()}}}
    action={{kind: 'send', label: 'Отправить', disabled: true, onPress: jest.fn()}} {...patch}/>);});
  return tree;
};

describe('ComposerCard', () => {
  it('is one card: the field on top, then «+», the pill, the microphone and the round action', () => {
    const tree = make();
    expect(labels(tree)).toEqual(['Добавить', 'Модель и усилие: Claude · Opus · High', 'Сказать голосом', 'Отправить']);
    const input = tree.root.findByType(TextInput);
    expect(input.props.placeholder).toBe('Сообщение');
    expect(input.props.accessibilityLabel).toBe('Сообщение');
    expect(flat(input.props.style)).toMatchObject({fontSize: 17, lineHeight: 24, maxHeight: CHAT.fieldMaxH});
  });
  it('the buttons are 40 dp round with a 4 dp slop; the pill is 40 dp high and ends with a chevron', () => {
    const tree = make();
    const send = buttons(tree).find(n => n.props.accessibilityLabel === 'Отправить')!;
    expect(send.props.hitSlop).toBe(4);
    const rounds = tree.root.findAll(n => flat(n.props.style).width === CHAT.btn && flat(n.props.style).height === CHAT.btn);
    expect(rounds.length).toBeGreaterThanOrEqual(3);
    const pill = buttons(tree).find(n => String(n.props.accessibilityLabel).startsWith('Модель'))!;
    expect(flat(typeof pill.props.style === 'function' ? pill.props.style({pressed: false}) : pill.props.style)).toMatchObject({height: CHAT.pillH, borderRadius: 20});
  });
  it('without a microphone, a pill or a plus those places are simply absent (Главная)', () => {
    const tree = make({mic: null, pill: null, plus: null});
    expect(labels(tree)).toEqual(['Отправить']);
  });
  it('compact (Главная): one row «+», field, then the microphone while empty and the send once there is text; no pill', () => {
    const empty = make({compact: true, pill: null});
    expect(labels(empty)).toEqual(['Добавить', 'Сказать голосом']);
    const outer = empty.root.findAll(n => flat(n.props.style).borderRadius === CHAT.composerCompactH / 2)[0];
    expect(flat(outer.props.style).borderRadius).toBe(26);
    expect(flat(empty.root.findByType(TextInput).props.style)).toMatchObject({fontSize: 16, minHeight: 40, maxHeight: CHAT.fieldMaxH});
    const typed = make({compact: true, pill: null, action: {kind: 'send', label: 'Отправить', disabled: false, onPress: jest.fn()}});
    expect(labels(typed)).toEqual(['Добавить', 'Отправить']);
  });
  it('the action reports disabled, calls onPress and keeps a long press for «срочно»', () => {
    const press = jest.fn(), long = jest.fn();
    const tree = make({action: {kind: 'send', label: 'Отправить', onPress: press, onLongPress: long}});
    const send = buttons(tree).find(n => n.props.accessibilityLabel === 'Отправить')!;
    act(() => {send.props.onPress();}); act(() => {send.props.onLongPress();});
    expect(press).toHaveBeenCalledTimes(1); expect(long).toHaveBeenCalledTimes(1);
    expect(send.props.disabled).toBeFalsy();
  });
  it('a stop that is already requested stays on the slot but cannot be pressed twice', () => {
    const tree = make({mic: null, action: {kind: 'stop', label: 'Останавливаем', disabled: true, onPress: jest.fn()}});
    expect(buttons(tree).find(n => n.props.accessibilityLabel === 'Останавливаем')!.props.disabled).toBe(true);
  });
  it('the microphone hands its press props over (tap toggles, hold records)', () => {
    const toggle = jest.fn(), hold = jest.fn(), release = jest.fn();
    const tree = make({mic: {label: 'Сказать голосом', listening: true, processing: false, pressProps: {onPress: toggle, onLongPress: hold, onPressOut: release, delayLongPress: 280}}});
    const mic = buttons(tree).find(n => n.props.accessibilityLabel === 'Сказать голосом')!;
    act(() => {mic.props.onPress();}); act(() => {mic.props.onLongPress();}); act(() => {mic.props.onPressOut({});});
    expect(toggle).toHaveBeenCalled(); expect(hold).toHaveBeenCalled(); expect(release).toHaveBeenCalled();
  });
  it('measures its own height for Главная and shows what is put on top inside the card', () => {
    const onHeight = jest.fn();
    const tree = make({onHeight, top: <Text>вложение.pdf</Text>});
    const wrap = tree.root.findAll(n => typeof n.props.onLayout === 'function')[0];
    act(() => {wrap.props.onLayout({nativeEvent: {layout: {height: 112}}});});
    expect(onHeight).toHaveBeenCalledWith(112);
    expect(JSON.stringify(tree.toJSON())).toContain('вложение.pdf');
  });
  it('the locked variant has the card shape', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ComposerLocked/>);});
    const card = tree.root.findAll(n => flat(n.props.style).borderRadius === CHAT.composerRadius);
    expect(card.length).toBeGreaterThan(0);
  });
});

describe('ChatHeader', () => {
  it('is 56 dp over the feed: back and ⋯ as round buttons, the title and the subtitle in the middle', () => {
    const back = jest.fn(), more = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ChatHeader title="Отчёт" subtitle="Проект" onBack={back} onMore={more}/>);});
    const find = (label: string) => tree.root.findAll(n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0];
    act(() => {find('Назад').props.onPress();}); act(() => {find('Меню беседы').props.onPress();});
    expect(back).toHaveBeenCalled(); expect(more).toHaveBeenCalled();
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toEqual(['Отчёт', 'Проект']);
    const bar = tree.root.findAll(n => flat(n.props.style).height === CHAT.headerH)[0];
    expect(flat(bar.props.style).paddingHorizontal).toBe(8);
  });
  it('has no back button on a root screen and no ⋯ without a menu', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ChatHeader title="Gora"/>);});
    expect(tree.root.findAll(n => n.props.accessibilityRole === 'button')).toHaveLength(0);
  });
});

describe('chat metrics', () => {
  it('withAlpha turns the ground colour into a strip colour', () => {
    expect(withAlpha('#0E0E10', .5)).toBe('rgba(14,14,16,0.5)');
    expect(withAlpha('#FFF', 1)).toBe('rgba(255,255,255,1)');
    expect(withAlpha('transparent', .5)).toBe('transparent');
  });
  it('keeps the spec numbers', () => {
    expect(CHAT).toMatchObject({composerMargin: 12, composerRadius: 28, btn: 40, fieldMaxH: 168, headerH: 56, fadeH: 28, scrollBtn: 44});
  });
});
