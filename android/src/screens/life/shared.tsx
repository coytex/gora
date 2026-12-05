import React from 'react';
import {Text} from 'react-native';
import {palette} from '../../theme';
import {Button, Sheet} from '../../ui';

/** Gora's SQLite dates arrive as ISO strings (superjson Date) or epoch ms; the router inputs want epoch ms. */
export function toMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? (value < 1e11 ? value * 1000 : value) : null;
  if (typeof value === 'string') {const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null;}
  return null;
}
/** ISO string for the CRM date helpers (`dueLabel`, `DateField`). */
export function toIso(value: unknown): string | null {const ms = toMs(value); return ms === null ? null : new Date(ms).toISOString();}

/** Destructive-action confirmation as a small sheet. */
export function ConfirmSheet({visible, title, detail, confirm = 'Удалить', onConfirm, onClose}: {visible: boolean; title: string; detail?: string; confirm?: string; onConfirm: () => void; onClose: () => void}) {
  return <Sheet visible={visible} onClose={onClose} title={title} footer={<>
    <Button title={confirm} icon="trash" variant="danger" onPress={() => {onClose(); onConfirm();}}/>
    <Button title="Отмена" variant="secondary" onPress={onClose}/>
  </>}>
    {detail ? <Text style={{fontSize: 15, lineHeight: 21, color: palette.text}}>{detail}</Text> : null}
  </Sheet>;
}
