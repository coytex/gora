import {useEffect} from 'react';
import {Native} from '../native';

/**
 * N4: a screen that shows a secret (an agent token right after it is created, a pairing QR, a sign-in code) asks Android to hide the
 * window from screenshots, recents and screen sharing (`FLAG_SECURE`). Screens may overlap (a sheet over a page), so they are counted:
 * the flag goes on with the first and off with the last. An older native module without the method is ignored.
 */
let holders = 0;
/** Asks for the secure window; the returned function gives it back (once). */
export function acquireSecureScreen(): () => void {
  let held = true;
  if (holders++ === 0) Native.setSecureScreen(true);
  return () => {
    if (!held) return;
    held = false;
    if (--holders === 0) Native.setSecureScreen(false);
  };
}
export const secureScreenHolders = () => holders;
/** `useSecureScreen()` while a secret is on screen; `useSecureScreen(shown)` to follow a condition. */
export function useSecureScreen(active = true) {
  useEffect(() => active ? acquireSecureScreen() : undefined, [active]);
}
