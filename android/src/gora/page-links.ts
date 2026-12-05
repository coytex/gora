import type React from 'react';

/**
 * The pages of other streams the project screen links to: MCP list and server (C23, C24), the browser sign-in of a server (C28),
 * «Навыки и команды» (C29), «Агенты» (C32). Those pages are built by the settings stream; until one registers itself here the link
 * falls back to the root of Настройки (`openLinkedPage` returns false and the caller opens it). A page opens on top of the project,
 * so Back returns to the project (and the MCP sheet opens again, B20).
 */
export type LinkedPage = 'mcp-list' | 'mcp-server' | 'mcp-login' | 'skills' | 'agents';
export type LinkParams = {projectId?: string; projectName?: string; projectPath?: string; server?: {engine: string; origin: string; name: string}};
export type PageOpener = (push: (element: React.ReactNode) => void, params: LinkParams) => void;
const openers = new Map<LinkedPage, PageOpener>();
export function registerLinkedPage(page: LinkedPage, opener: PageOpener) {openers.set(page, opener);}
export const hasLinkedPage = (page: LinkedPage) => openers.has(page);
export const resetLinkedPages = () => openers.clear();
/** Opens the page when its stream has built it; false when it is not there yet. */
export function openLinkedPage(page: LinkedPage, push: (element: React.ReactNode) => void, params: LinkParams = {}): boolean {
  const opener = openers.get(page);
  if (!opener) return false;
  opener(push, params);
  return true;
}
