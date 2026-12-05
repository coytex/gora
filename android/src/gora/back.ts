import {useEffect, useRef, useState} from 'react';
import {Keyboard} from 'react-native';

/**
 * The order of the system Back (plan «Gora Mobile 2.0», A30 and architecture §5 item 10), from the innermost thing to the outermost:
 * keyboard, sheet, full-screen viewer, segment of a project, page of the stack, tab, Главная, leaving the app.
 *
 * Android's own Modal and keyboard already consume Back first on a device; this registry makes the same order explicit and
 * testable, and is what a screen with its own inner state (a project's segments, a search bar) registers into. The page layer is the
 * stack itself (nav.tsx closes the top pushed screen when nothing above it handled Back), the tab layer is `rootBackTarget`.
 */
export const BACK_LAYERS = ['keyboard', 'sheet', 'viewer', 'segment'] as const;
export type BackLayer = (typeof BACK_LAYERS)[number];

type Entry = {id: number; layer: BackLayer; handler: () => boolean | void};
let entries: Entry[] = [];
let counter = 0;

/** Registers a handler for a layer; it returns true (or nothing) when it consumed Back. The latest registration of a layer is asked first. */
export function registerBack(layer: BackLayer, handler: () => boolean | void): () => void {
  const entry: Entry = {id: ++counter, layer, handler};
  entries = [...entries, entry];
  changed();
  return () => {entries = entries.filter(item => item.id !== entry.id); changed();};
}
export const resetBack = () => {entries = []; changed();};
const watchers = new Set<() => void>();
const changed = () => watchers.forEach(watch => watch());
/** How many layers of this kind are open right now (open sheets, for example). */
export const openLayers = (layer: BackLayer) => entries.filter(entry => entry.layer === layer).length;
/** True while at least one layer of this kind is open: the floating pill steps aside for an open sheet. */
export function useLayerOpen(layer: BackLayer): boolean {
  const [open, setOpen] = useState(() => openLayers(layer) > 0);
  useEffect(() => {
    const watch = () => setOpen(openLayers(layer) > 0);
    watchers.add(watch); watch();
    return () => {watchers.delete(watch);};
  }, [layer]);
  return open;
}
export const backDepth = () => entries.length;

/**
 * Runs Back through the layers in order. `keyboardVisible` closes the keyboard first. Returns true when something consumed the
 * press; false hands it on (the stack closes a page, then `rootBackTarget` moves to Главная, then the app may leave).
 */
export function dispatchBack(keyboardVisible: boolean): boolean {
  if (keyboardVisible) {Keyboard.dismiss(); return true;}
  for (const layer of BACK_LAYERS) {
    const candidates = entries.filter(entry => entry.layer === layer);
    for (let index = candidates.length - 1; index >= 0; index--) if (candidates[index].handler() !== false) return true;
  }
  return false;
}

/** A screen's inner layer: `enabled` false unregisters it (a closed sheet, a project on its first segment). */
export function useBackLayer(layer: BackLayer, handler: () => boolean | void, enabled = true) {
  const ref = useRef(handler); ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    return registerBack(layer, () => ref.current());
  }, [layer, enabled]);
}
