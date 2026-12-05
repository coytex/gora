import React from 'react';
import {ActionSheet, type SheetAction} from '../ui';
import type {IconName} from '../icons';
import type {MenuRowId} from '../gora/conversation';

/** What the caller knows about each row of the menu «…» (A15): numbers for the labels, the page to open, the busy export. */
export type MenuContext = {
  branches?: number | null; persona?: string | null; mcp?: number | null; limitsOf?: string | null;
  exporting?: boolean; offline?: boolean;
  on: Partial<Record<MenuRowId, () => void>>;
};
const ICON: Record<MenuRowId, IconName> = {search: 'search', branches: 'branch', persona: 'user', voice: 'volume', mcp: 'plug', limits: 'gauge', export: 'file', rename: 'edit', archive: 'archive'};

/** The rows of the menu as plain actions: the sheet below shows them, and the project screen puts the same ones in its own «…» under «Этот чат». */
export function menuActions(rows: MenuRowId[], context: MenuContext): SheetAction[] {
  const label = (row: MenuRowId): {label: string; detail?: string} => {
    switch (row) {
      case 'search': return {label: 'Найти в чате'};
      case 'branches': return {label: context.branches ? `Ответвления · ${context.branches}` : 'Ответвления'};
      case 'persona': return {label: context.persona ? `Личность · ${context.persona}` : 'Личность'};
      case 'voice': return {label: 'Голосовой разговор'};
      case 'mcp': return {label: context.mcp ? `MCP · ${context.mcp} ${context.mcp === 1 ? 'сервер' : context.mcp < 5 ? 'сервера' : 'серверов'}` : 'MCP'};
      case 'limits': return {label: context.limitsOf ? `Лимиты · ${context.limitsOf}` : 'Лимиты'};
      case 'export': return {label: 'Экспорт', detail: context.exporting ? 'Готовим файл…' : undefined};
      case 'rename': return {label: 'Переименовать'};
      case 'archive': return {label: 'В архив'};
    }
  };
  return rows.filter(row => context.on[row]).map(row => ({id: row, ...label(row), icon: ICON[row], disabled: row === 'export' && !!context.exporting,
    onPress: () => context.on[row]!()}));
}

/** The menu «…» of a conversation (A15) as a sheet; `extra` are the task's own action rows (A06), shown after these. */
export function ConversationMenu({visible, onClose, rows, context, extra = [], title}: {visible: boolean; onClose: () => void; rows: MenuRowId[]; context: MenuContext; extra?: SheetAction[]; title?: string}) {
  return <ActionSheet visible={visible} onClose={onClose} title={title} actions={[...menuActions(rows, context), ...extra]}/>;
}
