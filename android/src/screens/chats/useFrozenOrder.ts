import {useMemo, useRef} from 'react';
import {freezeOrder} from '../../gora/chat-list';

/**
 * The order of a list that stays put while the screen is open (A07): `fresh` is the order the rules give now; the order shown keeps its
 * rows in place, a new row comes on top, a gone row leaves. Whenever `key` changes (the tab was opened, a pull to refresh, a pin, a search)
 * the order is made again from `fresh`.
 */
export function useFrozenOrder(fresh: readonly string[], key: string): string[] {
  const state = useRef<{key: string; order: string[]}>({key, order: [...fresh]});
  const signature = fresh.join('\u0000');
  return useMemo(() => {
    const order = freezeOrder(state.current.order, fresh, state.current.key !== key);
    state.current = {key, order};
    return order;
  }, [signature, key]); // eslint-disable-line react-hooks/exhaustive-deps
}
