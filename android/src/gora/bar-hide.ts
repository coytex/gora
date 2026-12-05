import {useEffect, useState} from 'react';

/**
 * A screen that takes over the bottom edge (the selection mode of «Чаты» and «Архив бесед» with their panel of actions) asks the shell to
 * hide the tab bar and the floating agents button while it is on, and says how tall its panel is so toasts rise above it.
 * The shell reads `useBarForced()`; the screen calls `useHideBar(on)` and `setBarLift(height)`.
 */
type Forced = {hidden: boolean; lift: number};
let holders = 0, lift = 0, snapshot: Forced = {hidden: false, lift: 0};
const listeners = new Set<(value: Forced) => void>();
const emit = () => {
  const next = {hidden: holders > 0, lift: holders > 0 ? lift : 0};
  if (next.hidden === snapshot.hidden && next.lift === snapshot.lift) return;
  snapshot = next; listeners.forEach(listener => listener(next));
};
export const barForced = (): Forced => snapshot;
export function setBarLift(height: number) {lift = Math.max(0, Math.round(height)); emit();}
export function useHideBar(on: boolean) {
  useEffect(() => {
    if (!on) return;
    holders++; emit();
    return () => {holders = Math.max(0, holders - 1); if (!holders) lift = 0; emit();};
  }, [on]);
}
export function useBarForced(): Forced {
  const [value, setValue] = useState(snapshot);
  useEffect(() => {listeners.add(setValue); setValue(snapshot); return () => {listeners.delete(setValue);};}, []);
  return value;
}
