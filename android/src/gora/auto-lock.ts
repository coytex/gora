import {useEffect, useRef} from 'react';
import {AppState} from 'react-native';
import {bridge} from '../native';
import {shouldAutoLock} from './reconnect-view';

/**
 * D43: after five minutes in the background Gora locks itself (fixed, no setting; the native key is device-locked 5 minutes after the app
 * leaves the foreground anyway, see OwnerRuntime). Coming back sooner changes nothing. A lock is the same call as «Заблокировать сейчас»;
 * the reconnect screen then says «Gora заблокирована» and asks once for the owner's confirmation.
 */
export function useAutoLock(now: () => number = Date.now) {
  const away = useRef<number | null>(null);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') {away.current = now(); return;}
      if (state !== 'active') return;
      const since = away.current; away.current = null;
      if (shouldAutoLock(since, now())) void bridge.lock().catch(() => {/* already locked or not connected */});
    });
    return () => sub.remove();
  }, [now]);
}
