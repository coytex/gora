import React, {useEffect, useRef, useState} from 'react';
import {Sheet} from './Sheet';
import {HairRow} from './HairRow';
import {IconButton} from '../ui-base';
import {useToast} from './Toast';
import {errorText} from '../native';

/** Moves the item at `index` by `delta` (a copy; out of range leaves the list as is). */
export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return [...list];
  const next = [...list]; [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}
export const ORDER_DELAY = 700;

/**
 * The order of a short list with arrows ↑ ↓ (plan 2.0, area D: Доски, Счета, Шаги). Every press moves the row and the new order is sent
 * 700 ms after the last press: there is no «Сохранить порядок» (a needless step). A failure puts the old order back and says why.
 */
export function ArrowOrderSheet<T>({visible, onClose, title = 'Порядок', items, keyOf, labelOf, onCommit}: {visible: boolean; onClose: () => void; title?: string; items: T[]; keyOf: (item: T) => string; labelOf: (item: T) => string; onCommit: (ids: string[]) => Promise<unknown>}) {
  const toast = useToast();
  const [order, setOrder] = useState<T[]>(items), timer = useRef<ReturnType<typeof setTimeout> | null>(null), pending = useRef<T[] | null>(null), before = useRef<T[]>(items);
  useEffect(() => {if (visible) {setOrder(items); before.current = items; pending.current = null;}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    const next = pending.current; if (!next) return;
    pending.current = null; timer.current = null;
    try {await onCommit(next.map(keyOf)); before.current = next;}
    catch (failure) {setOrder(before.current); toast.show(errorText(failure), 'error');}
  };
  // A sheet closed within the delay still sends what was chosen.
  useEffect(() => () => {if (timer.current) {clearTimeout(timer.current); void send();}}, []); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (index: number, delta: number) => {
    const next = moveItem(order, index, delta);
    setOrder(next); pending.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void send(), ORDER_DELAY);
  };
  return <Sheet visible={visible} onClose={onClose} title={title}>
    {order.map((item, index) => <HairRow key={keyOf(item)} first={index === 0} title={labelOf(item)} lines={2} trailing={<>
      <IconButton name="arrow-up" label={`${labelOf(item)}: выше`} size={40} disabled={index === 0} onPress={() => move(index, -1)}/>
      <IconButton name="arrow-down" label={`${labelOf(item)}: ниже`} size={40} disabled={index === order.length - 1} onPress={() => move(index, 1)}/>
    </>}/>)}
  </Sheet>;
}
