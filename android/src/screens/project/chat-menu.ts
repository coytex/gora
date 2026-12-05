import {createContext} from 'react';
import type {SheetAction} from '../../ui';

/**
 * The «Этот чат» section of the project's «…» menu (B01, same rows as A15 without «MCP»): the project chat has no header of its own, so the
 * conversation hands its menu rows up through this context and the project screen draws them (only on the segment «Чат»). Until the
 * conversation publishes any, the section is simply not there.
 */
export const ChatMenuActions = createContext<((actions: SheetAction[]) => void) | null>(null);
