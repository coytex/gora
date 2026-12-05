/** A fixed-height sheet keeps one absolute height (the keyboard must not resize it) and keeps its header above the scrolling body. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Dimensions, KeyboardAvoidingView, Platform, StyleSheet, Text} from 'react-native';
import {FIXED_SHEET_SHARE, Sheet} from '../src/ui';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const heightOf = (tree: renderer.ReactTestRenderer) => {
  const node = tree.root.find(item => item.props.accessibilityViewIsModal === true);
  return StyleSheet.flatten(node.props.style).height;
};

describe('Sheet fixedHeight', () => {
  afterEach(() => jest.restoreAllMocks());
  it('takes an absolute share of the window measured on open, not a percentage of the keyboard-shrunk parent', async () => {
    const window = jest.spyOn(Dimensions, 'get').mockReturnValue({width: 400, height: 1000, scale: 1, fontScale: 1});
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Sheet visible onClose={() => {}} title="T" fixedHeight>{<Text>x</Text>}</Sheet>);});
    expect(heightOf(tree)).toBe(Math.round(1000 * FIXED_SHEET_SHARE));
    window.mockReturnValue({width: 400, height: 600, scale: 1, fontScale: 1}); // the window shrinks while the keyboard is up
    await act(async () => {tree.update(<Sheet visible onClose={() => {}} title="T" fixedHeight>{<Text>y</Text>}</Sheet>);});
    expect(heightOf(tree)).toBe(Math.round(1000 * FIXED_SHEET_SHARE));
    act(() => tree.unmount());
  });
  it('on Android the keyboard-avoiding view does not follow the keyboard for it; a normal sheet still does', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    let fixed!: renderer.ReactTestRenderer, plain!: renderer.ReactTestRenderer;
    await act(async () => {fixed = renderer.create(<Sheet visible onClose={() => {}} fixedHeight><Text>x</Text></Sheet>);});
    await act(async () => {plain = renderer.create(<Sheet visible onClose={() => {}}><Text>x</Text></Sheet>);});
    expect(fixed.root.findByType(KeyboardAvoidingView).props.behavior).toBeUndefined();
    expect(plain.root.findByType(KeyboardAvoidingView).props.behavior).toBe('height');
    act(() => {fixed.unmount(); plain.unmount();});
    os.restore();
  });
  it('the header slot stays outside the scrolling body', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Sheet visible onClose={() => {}} fixedHeight header={<Text>поиск</Text>}><Text>строка</Text></Sheet>);});
    const scroll = tree.root.findAll(item => item.props.keyboardShouldPersistTaps === 'handled')[0];
    expect(scroll.findAllByType(Text).map(item => item.props.children)).not.toContain('поиск');
    expect(tree.root.findAllByType(Text).map(item => item.props.children)).toContain('поиск');
    act(() => tree.unmount());
  });
});
