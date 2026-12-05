import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
import {ToastProvider, setToastLift, toastLift, toastLifetime, useToast, type ToastAction} from '../Toast';

type Api = ReturnType<typeof useToast>;
const api: {current: Api} = {current: {show: () => {}, dismiss: () => {}}};
function Probe() {api.current = useToast(); return null;}
const mounted: renderer.ReactTestRenderer[] = [];
const mount = () => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(<ToastProvider><Probe/></ToastProvider>); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const advance = (ms: number) => act(() => {jest.advanceTimersByTime(ms);});
beforeEach(() => {jest.useFakeTimers(); setToastLift(0);});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});

describe('Toast («Отменить» 6 s, one at a time)', () => {
  it('lives 2.6 s plain, 6 s with an action and 6 s as an error', () => {
    const action: ToastAction = {label: 'Отменить', onPress: jest.fn()};
    expect(toastLifetime('success')).toBe(2600);
    expect(toastLifetime('info')).toBe(2600);
    expect(toastLifetime('success', action)).toBe(6000);
    expect(toastLifetime('success', {...action, duration: 8000})).toBe(8000);
    expect(toastLifetime('error')).toBe(6000);
  });
  it('a toast with «Отменить» stays up for 6 s, then goes away and runs onExpire once', () => {
    const tree = mount(), onPress = jest.fn(), onExpire = jest.fn();
    act(() => {api.current.show('Принято', 'success', {label: 'Отменить', onPress, onExpire});});
    expect(texts(tree)).toContain('Принято');
    advance(5900);
    expect(texts(tree)).toContain('Принято');
    expect(onExpire).not.toHaveBeenCalled();
    advance(200);
    expect(onExpire).toHaveBeenCalledTimes(1);
    advance(600);
    expect(texts(tree)).not.toContain('Принято');
    expect(onPress).not.toHaveBeenCalled();
  });
  it('«Отменить» runs the action, never onExpire, and the toast leaves', () => {
    const tree = mount(), onPress = jest.fn(), onExpire = jest.fn();
    act(() => {api.current.show('Беседа в архиве', 'success', {label: 'Отменить', onPress, onExpire});});
    const button = tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Отменить')[0];
    act(() => {button.props.onPress();});
    expect(onPress).toHaveBeenCalledTimes(1);
    advance(7000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(texts(tree)).not.toContain('Беседа в архиве');
  });
  it('a new toast replaces the current one: the old leaves first (its onExpire runs), then the new one enters', () => {
    const tree = mount(), onExpire = jest.fn();
    act(() => {api.current.show('Первый', 'success', {label: 'Отменить', onPress: jest.fn(), onExpire});});
    advance(300);
    act(() => {api.current.show('Второй');});
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toContain('Первый');
    advance(400);
    expect(texts(tree)).toContain('Второй');
    expect(texts(tree)).not.toContain('Первый');
  });
  it('an error says so to a screen reader (assertive), the rest politely', () => {
    const tree = mount();
    act(() => {api.current.show('Нет связи', 'error');});
    const live = () => tree.root.findAll(node => node.props.accessibilityLiveRegion !== undefined).map(node => node.props.accessibilityLiveRegion);
    expect(live()).toContain('assertive');
    advance(7000);
    act(() => {api.current.show('Готово');});
    expect(live()).toContain('polite');
  });
  it('sits above the bar and the pill: the lift is what the tabs report', () => {
    expect(toastLift()).toBe(0);
    setToastLift(112);
    expect(toastLift()).toBe(112);
    const tree = mount();
    act(() => {api.current.show('Готово');});
    const bottoms = tree.root.findAll(node => node.props.style && Array.isArray(node.props.style)).flatMap(node => node.props.style as object[]).map(style => (style as {bottom?: number}).bottom).filter(value => value !== undefined);
    expect(bottoms).toContain(12 + 112);
  });
  it('dismiss() removes the toast at once and expires its action', () => {
    const tree = mount(), onExpire = jest.fn();
    act(() => {api.current.show('Скрыто', 'success', {label: 'Отменить', onPress: jest.fn(), onExpire});});
    act(() => {api.current.dismiss();});
    expect(onExpire).toHaveBeenCalledTimes(1);
    advance(600);
    expect(texts(tree)).not.toContain('Скрыто');
  });
  it('renders its children untouched', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<ToastProvider><Text>дети</Text></ToastProvider>); mounted.push(tree);});
    expect(texts(tree)).toEqual(['дети']);
  });
});
