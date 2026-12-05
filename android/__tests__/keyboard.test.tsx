/** The tab bar, the floating button and the home dock step aside while the soft keyboard is up. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {AppState, Keyboard, Platform} from 'react-native';
import {useKeyboardVisible} from '../src/keyboard';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const handlers = new Map<string, () => void>(), removed: string[] = [];
const emit = (event: string) => handlers.get(event)?.();
let seen = false;
function Probe() {seen = useKeyboardVisible(); return null;}

describe('useKeyboardVisible', () => {
  it('is true between keyboardDidShow and keyboardDidHide and stops listening on unmount', async () => {
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, handler: () => void) => {handlers.set(event, handler); return {remove: () => {removed.push(event);}};}) as never);
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Probe/>);});
    expect(seen).toBe(false);
    await act(async () => {emit('keyboardDidShow');});
    expect(seen).toBe(true);
    await act(async () => {emit('keyboardDidHide');});
    expect(seen).toBe(false);
    act(() => tree.unmount());
    expect(removed.sort()).toEqual(['keyboardDidHide', 'keyboardDidShow', 'keyboardWillHide']);
  });
  it('starts from the real state of the keyboard and re-reads it when the app returns to the foreground', async () => {
    handlers.clear();
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    let change: ((state: string) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_event: string, handler: (state: string) => void) => {change = handler; return {remove: () => {}};}) as never);
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Probe/>);});
    expect(seen).toBe(true); // mounted while the keyboard was open
    visible.mockReturnValue(false); // the hide was missed in the background
    await act(async () => {change?.('active');});
    expect(seen).toBe(false);
    act(() => tree.unmount());
    visible.mockRestore();
  });
  it('on iOS the bar returns with «will hide»', async () => {
    handlers.clear();
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
    expect(Platform.OS).toBe('ios');
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Probe/>);});
    await act(async () => {emit('keyboardDidShow');});
    expect(seen).toBe(true);
    await act(async () => {emit('keyboardWillHide');});
    expect(seen).toBe(false);
    act(() => tree.unmount());
  });
});
