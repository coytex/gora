/** Navigation hygiene: the keyboard closes when a screen is pushed or popped, screens under the top one leave the accessibility tree. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Keyboard, Text} from 'react-native';
import {Stack, hiddenFromReaders, useNav} from '../src/nav';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
let nav!: ReturnType<typeof useNav>;
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 700));
function Root() {nav = useNav(); return <Text>корень</Text>;}

describe('Stack', () => {
  it('dismisses the keyboard on push and pop and hides the lower screen from readers', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Stack root={<Root/>} active/>);});
    await act(async () => {nav.push(<Text>экран</Text>); await settle();});
    expect(dismiss).toHaveBeenCalledTimes(1);
    const hidden = tree.root.findAll(node => node.props.importantForAccessibility === 'no-hide-descendants' && node.props.accessibilityElementsHidden === true);
    expect(hidden.length).toBeGreaterThan(0);
    await act(async () => {nav.pop(); await settle();});
    expect(dismiss).toHaveBeenCalledTimes(2);
    act(() => tree.unmount());
    dismiss.mockRestore();
  });
  it('a push or pop in an inactive tab leaves the keyboard alone (the owner types elsewhere)', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Stack root={<Root/>} active={false}/>);});
    await act(async () => {nav.push(<Text>экран</Text>); await settle();});
    await act(async () => {nav.pop(); await settle();});
    expect(dismiss).not.toHaveBeenCalled();
    act(() => tree.unmount());
    dismiss.mockRestore();
  });
  it('an inactive tab hides its whole root', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Stack root={<Root/>} active={false}/>);});
    expect(tree.root.findAll(node => node.props.importantForAccessibility === 'no-hide-descendants').length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });
  it('hiddenFromReaders sets both platform flags', () => {
    expect(hiddenFromReaders(true)).toEqual({accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants'});
    expect(hiddenFromReaders(false)).toEqual({accessibilityElementsHidden: false, importantForAccessibility: 'auto'});
  });
});
