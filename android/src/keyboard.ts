import {useEffect, useState} from 'react';
import {AppState, Keyboard, Platform} from 'react-native';

/**
 * True while the soft keyboard is on screen: the tab bar and the floating buttons step aside so the list keeps the height.
 * Starts from the keyboard's real state (a component that mounts while it is open must not draw over it), follows iOS's
 * «will hide» so the bar returns with the keyboard, and re-reads on return to the app (a hide missed in the background).
 */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const subs = [
      Keyboard.addListener('keyboardDidShow', () => setVisible(true)),
      Keyboard.addListener('keyboardDidHide', () => setVisible(false)),
      ...(Platform.OS === 'ios' ? [Keyboard.addListener('keyboardWillHide', () => setVisible(false))] : []),
      AppState.addEventListener('change', state => {if (state === 'active') setVisible(Keyboard.isVisible());}),
    ];
    setVisible(Keyboard.isVisible());
    return () => subs.forEach(sub => sub.remove());
  }, []);
  return visible;
}
