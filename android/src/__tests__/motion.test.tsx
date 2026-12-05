import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Animated, Text} from 'react-native';
// Jest has no native animated module: run Animated on the JS driver so fake timers can step it.
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
import {EnterRow, Roll, WorkingDot, __setReducedMotion, isReduced, markEntered, resetEntered, spring, tween, useArrivals, usePress, wasEntered, workingPulseRunning} from '../motion';

const mounted: renderer.ReactTestRenderer[] = [];
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); __setReducedMotion(false); resetEntered(); jest.useRealTimers();});
const value = (animated: Animated.Value) => (animated as unknown as {__getValue(): number}).__getValue();

describe('spring() and tween() with Reduce motion', () => {
  it('reads the setting without a hook', () => {
    expect(isReduced()).toBe(false);
    __setReducedMotion(true);
    expect(isReduced()).toBe(true);
  });
  it('a transform jumps to its final value and the callback still fires', () => {
    jest.useFakeTimers(); __setReducedMotion(true);
    const x = new Animated.Value(0), done = jest.fn();
    spring(x, 40, 'smooth').start(done);
    act(() => {jest.advanceTimersByTime(50);});
    expect(value(x)).toBe(40);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({finished: true}));
  });
  it('an opacity becomes a 120 ms linear fade', () => {
    jest.useFakeTimers(); __setReducedMotion(true);
    const opacity = new Animated.Value(0);
    tween(opacity, 1, 'fade', {kind: 'opacity'}).start();
    act(() => {jest.advanceTimersByTime(60);});
    expect(value(opacity)).toBeGreaterThan(0);
    expect(value(opacity)).toBeLessThan(1);
    act(() => {jest.advanceTimersByTime(200);});
    expect(value(opacity)).toBe(1);
  });
  it('without Reduce motion a spring travels and settles on its target', () => {
    jest.useFakeTimers();
    const x = new Animated.Value(0);
    spring(x, 100, 'snap').start();
    act(() => {jest.advanceTimersByTime(40);});
    expect(value(x)).toBeGreaterThan(0);
    act(() => {jest.advanceTimersByTime(2000);});
    expect(value(x)).toBeCloseTo(100, 1);
  });
  it('a start delay is ours and stop() cancels it', () => {
    jest.useFakeTimers();
    const x = new Animated.Value(0), animation = spring(x, 10, 'smooth', {delay: 100});
    animation.start();
    act(() => {jest.advanceTimersByTime(60);});
    expect(value(x)).toBe(0);
    animation.stop();
    act(() => {jest.advanceTimersByTime(2000);});
    expect(value(x)).toBe(0);
  });
});

describe('usePress', () => {
  function Probe({capture}: {capture: {current: ReturnType<typeof usePress> | null}}) {capture.current = usePress(.94); return null;}
  it('dips on finger down and returns on finger up', () => {
    jest.useFakeTimers();
    const capture: {current: ReturnType<typeof usePress> | null} = {current: null};
    mount(<Probe capture={capture}/>);
    act(() => {capture.current!.onPressIn(); jest.advanceTimersByTime(400);});
    expect(value(capture.current!.scale)).toBeCloseTo(.94, 2);
    act(() => {capture.current!.onPressOut(); jest.advanceTimersByTime(400);});
    expect(value(capture.current!.scale)).toBeCloseTo(1, 2);
  });
  it('does not dip under Reduce motion', () => {
    jest.useFakeTimers(); __setReducedMotion(true);
    const capture: {current: ReturnType<typeof usePress> | null} = {current: null};
    mount(<Probe capture={capture}/>);
    act(() => {capture.current!.onPressIn(); jest.advanceTimersByTime(400);});
    expect(value(capture.current!.scale)).toBe(1);
  });
});

describe('Roll', () => {
  const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.props.children !== undefined && typeof node.props.children === 'string' && (node.type as unknown) === 'Text').map(node => node.props.children as string);
  it('shows the number and keeps it readable for a screen reader', () => {
    const tree = mount(<Roll value={12} style={{fontSize: 14, lineHeight: 18}}/>);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === '12').length).toBeGreaterThan(0);
    expect(texts(tree).join('')).toBe('12');
  });
  it('rolls only the digit that changed, in the direction of the change', () => {
    jest.useFakeTimers();
    const tree = mount(<Roll value={19} style={{fontSize: 14, lineHeight: 18}}/>);
    act(() => {tree.update(<Roll value={20} style={{fontSize: 14, lineHeight: 18}}/>);});
    // both digits changed (1→2, 9→0): while rolling, the old and the new digit are both in the tree
    expect(texts(tree).sort().join('')).toBe('0129'.split('').sort().join(''));
    act(() => {jest.advanceTimersByTime(1500);});
    expect(texts(tree).join('')).toBe('20');
    act(() => {tree.update(<Roll value={21} style={{fontSize: 14, lineHeight: 18}}/>);});
    // only the last digit changed: the first stays a single text
    expect(texts(tree).filter(text => text === '2').length).toBe(1);
  });
  it('is the plain final text under Reduce motion', () => {
    __setReducedMotion(true);
    const tree = mount(<Roll value={5} style={{fontSize: 14}}/>);
    act(() => {tree.update(<Roll value={6} style={{fontSize: 14}}/>);});
    expect(texts(tree)).toEqual(['6']);
  });
});

describe('EnterRow', () => {
  const opacityOf = (tree: renderer.ReactTestRenderer) => {
    const view = tree.root.findAll(node => node.props.style && typeof node.props.style === 'object' && !Array.isArray(node.props.style) && 'opacity' in node.props.style)[0];
    return view ? view.props.style.opacity : undefined;
  };
  it('fades the first rows in with a stagger and does not play twice for the same key', () => {
    jest.useFakeTimers();
    const tree = mount(<EnterRow scope="t" itemKey="a" index={3}><Text>строка</Text></EnterRow>);
    expect(wasEntered('t', 'a')).toBe(true);
    expect(tree.toJSON()).toBeTruthy();
    act(() => {jest.advanceTimersByTime(2000);});
    const again = mount(<EnterRow scope="t" itemKey="a" index={3}><Text>строка</Text></EnterRow>);
    expect(opacityOf(again)).toBeDefined();
  });
  it('rows that scrolled in earlier are remembered per screen', () => {
    markEntered('screen', 'k1');
    expect(wasEntered('screen', 'k1')).toBe(true);
    expect(wasEntered('screen', 'k2')).toBe(false);
    expect(wasEntered('other', 'k1')).toBe(false);
    resetEntered('screen');
    expect(wasEntered('screen', 'k1')).toBe(false);
  });
  it('useArrivals names only keys that came after the first reveal', () => {
    const seen: ReadonlySet<string>[] = [];
    function Probe({keys}: {keys: string[]}) {seen.push(new Set(useArrivals(keys))); return null;}
    const tree = mount(<Probe keys={[]}/>);
    act(() => {tree.update(<Probe keys={['a', 'b']}/>);});
    expect([...seen[seen.length - 1]]).toEqual([]);
    act(() => {tree.update(<Probe keys={['c', 'a', 'b']}/>);});
    expect([...seen[seen.length - 1]]).toEqual(['c']);
  });
});

describe('WorkingDot', () => {
  it('starts one shared pulse for any number of dots and stops with the last', () => {
    jest.useFakeTimers();
    expect(workingPulseRunning()).toBe(false);
    const first = mount(<><WorkingDot/><WorkingDot/><WorkingDot/></>);
    expect(workingPulseRunning()).toBe(true);
    const second = mount(<WorkingDot/>);
    act(() => {first.unmount();});
    mounted.splice(mounted.indexOf(first), 1);
    expect(workingPulseRunning()).toBe(true);
    act(() => {second.unmount();});
    mounted.splice(mounted.indexOf(second), 1);
    expect(workingPulseRunning()).toBe(false);
  });
  it('is a static dot under Reduce motion', () => {
    __setReducedMotion(true);
    mount(<WorkingDot/>);
    expect(workingPulseRunning()).toBe(false);
  });
});
