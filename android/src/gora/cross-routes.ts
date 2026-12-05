import type React from 'react';

/**
 * Pages of other streams the conversation links to (A15 «MCP» → C23, the limits sheet «Все лимиты» → C20, a project chat's «Открыть план» → B19, the model sheet's «Войти» → C16 `connections` and «Все модели и провайдеры» → C13 `models`).
 * The stream that owns a page registers it once at start (`registerRoute('mcp', params => <McpServersScreen {...params}/>)`); until it
 * does, the row that would open it is simply not shown (a link to nothing is worse than no link). Nothing here imports a screen.
 */
export type RouteName = 'mcp' | 'limits' | 'plan' | 'preview-port' | 'connections' | 'models';
export type RouteParams = {projectId?: string | null; projectPath?: string | null; port?: number | null};
type Factory = (params: RouteParams) => React.ReactNode;
const factories = new Map<RouteName, Factory>();
const listeners = new Set<() => void>();
export const registerRoute = (name: RouteName, factory: Factory) => {factories.set(name, factory); listeners.forEach(listener => listener());};
export const hasRoute = (name: RouteName) => factories.has(name);
export const routeElement = (name: RouteName, params: RouteParams = {}): React.ReactNode | null => factories.get(name)?.(params) ?? null;
export const onRoutes = (listener: () => void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
/** Test hook. */
export const clearRoutes = () => {factories.clear();};
