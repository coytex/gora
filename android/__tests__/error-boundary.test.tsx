import React from 'react';
import {Text} from 'react-native';
import TestRenderer, {act} from 'react-test-renderer';
import {ErrorBoundary} from '../src/components/ErrorBoundary';

jest.mock('../src/ui-base', () => {const R = require('react'); const {Pressable, Text: T} = require('react-native'); return {Button: ({title, onPress}: {title: string; onPress: () => void}) => R.createElement(Pressable, {onPress, accessibilityLabel: title}, R.createElement(T, null, title))};});
jest.mock('../src/components/StateView', () => {const R = require('react'); const {View, Text: T} = require('react-native'); return {StateView: ({title, detail, action}: {title: string; detail?: string; action?: React.ReactNode}) => R.createElement(View, null, R.createElement(T, null, title), R.createElement(T, null, detail), action)};});

let explode = true;
function Bomb() {if (explode) throw new Error('render exploded'); return <Text>alive</Text>;}
const texts = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAllByType(Text).map(node => String(node.props.children));

describe('ErrorBoundary', () => {
  let spy: jest.SpyInstance;
  beforeEach(() => {explode = true; spy = jest.spyOn(console, 'error').mockImplementation(() => {});});
  afterEach(() => spy.mockRestore());

  it('turns a render error into a screen state instead of unmounting the app, and logs it', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {tree = TestRenderer.create(<ErrorBoundary scope="screen"><Bomb/></ErrorBoundary>);});
    expect(texts(tree)).toContain('Этот экран не открылся');
    expect(spy.mock.calls.some(call => String(call[0]).includes('ErrorBoundary(screen)') && String(call[1]).includes('render exploded'))).toBe(true);
  });
  it('«Повторить» remounts the children once the fault is gone; «Назад» is offered for pushed screens', () => {
    const back = jest.fn();
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {tree = TestRenderer.create(<ErrorBoundary scope="screen" onBack={back}><Bomb/></ErrorBoundary>);});
    act(() => {tree.root.findByProps({accessibilityLabel: 'Назад'}).props.onPress();});
    expect(back).toHaveBeenCalled();
    explode = false;
    act(() => {tree.root.findByProps({accessibilityLabel: 'Повторить'}).props.onPress();});
    expect(texts(tree)).toEqual(['alive']);
  });
  it('the app-level boundary has its own words and no «Назад»', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {tree = TestRenderer.create(<ErrorBoundary scope="app" onBack={() => {}}><Bomb/></ErrorBoundary>);});
    expect(texts(tree)).toContain('Gora не смогла открыться');
    expect(tree.root.findAllByProps({accessibilityLabel: 'Назад'})).toHaveLength(0);
  });
  it('a throwing onError hook cannot break the fallback', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {tree = TestRenderer.create(<ErrorBoundary onError={() => {throw new Error('hook');}}><Bomb/></ErrorBoundary>);});
    expect(texts(tree)).toContain('Этот экран не открылся');
  });
  it('healthy children render untouched', () => {
    explode = false;
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {tree = TestRenderer.create(<ErrorBoundary><Bomb/></ErrorBoundary>);});
    expect(texts(tree)).toEqual(['alive']);
  });
});
