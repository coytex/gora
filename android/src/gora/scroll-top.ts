import {useCallback, useEffect, useRef} from 'react';
import type {NativeScrollEvent, NativeSyntheticEvent} from 'react-native';
import type {TabId} from '../tabs';

/**
 * A second tap on the active tab of the bar (A30): scroll the tab's list to the top; when it is already there the tab has nothing
 * more to do (its pushed screens hide the bar, so the stack is at its root by then). A root registers one handler per tab with
 * `useScrollTop`; the bar calls `tapActiveTab`.
 */
type Handler = () => boolean;
const handlers = new Map<TabId, Handler>();
export function registerScrollTop(tab: TabId, handler: Handler): () => void {
  handlers.set(tab, handler);
  return () => {if (handlers.get(tab) === handler) handlers.delete(tab);};
}
/** True when the tab scrolled to the top (it was not there yet); false when there was nothing to do. */
export function tapActiveTab(tab: TabId): boolean {return handlers.get(tab)?.() ?? false;}
export const TOP_SLACK = 4;

/** `const top = useScrollTop('home')`; spread `top.props` on a ScrollView/FlatList and pass `top.ref`. */
export function useScrollTop(tab: TabId) {
  const ref = useRef<{scrollTo?: (options: {y: number; animated: boolean}) => void; scrollToOffset?: (options: {offset: number; animated: boolean}) => void} | null>(null);
  const offset = useRef(0);
  const scroll = useCallback(() => {
    if (offset.current <= TOP_SLACK) return false;
    const list = ref.current;
    if (list?.scrollToOffset) list.scrollToOffset({offset: 0, animated: true}); else list?.scrollTo?.({y: 0, animated: true});
    return true;
  }, []);
  useEffect(() => registerScrollTop(tab, scroll), [tab, scroll]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {offset.current = event.nativeEvent.contentOffset.y;}, []);
  return {ref, props: {onScroll, scrollEventThrottle: 64}};
}
