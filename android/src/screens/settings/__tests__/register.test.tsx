import React from 'react';
import {clearRoutes, hasRoute, routeElement} from '../../../gora/cross-routes';
import {hasLinkedPage, openLinkedPage, resetLinkedPages} from '../../../gora/page-links';

jest.mock('../../../native', () => ({call: jest.fn(async () => null), rpcPath: (path: string) => path}));
jest.mock('../pages/McpListScreen', () => ({McpListScreen: () => null}));
jest.mock('../pages/McpServerScreen', () => ({McpServerScreen: () => null}));
jest.mock('../pages/SkillsScreen', () => ({SkillsScreen: () => null}));
jest.mock('../pages/AgentScreens', () => ({AgentsScreen: () => null}));
jest.mock('../pages/LimitsScreen', () => ({LimitsScreen: () => null}));
jest.mock('../pages/ModelsAccountsScreen', () => ({ModelsAccountsScreen: () => null}));
jest.mock('../pages/ProvidersScreen', () => ({ProvidersScreen: () => null}));

import {registerSettingsParts} from '../register';

describe('cross-stream wiring of Настройки', () => {
  beforeEach(() => {clearRoutes(); resetLinkedPages(); registerSettingsParts();});
  it('registers the pages a chat links to', () => {
    for (const name of ['mcp', 'limits', 'models', 'connections'] as const) expect(hasRoute(name)).toBe(true);
    expect(React.isValidElement(routeElement('mcp', {projectId: 'p1'}))).toBe(true);
  });
  it('registers the pages the project screen links to and pushes them over the project', () => {
    const pushed: React.ReactNode[] = [];
    for (const page of ['mcp-list', 'skills', 'agents'] as const) {expect(hasLinkedPage(page)).toBe(true); expect(openLinkedPage(page, node => pushed.push(node), {projectId: 'p1', projectName: 'Проект', projectPath: '/srv/p1'})).toBe(true);}
    const server = {engine: 'claude', origin: '__global__', name: 'blender'};
    expect(openLinkedPage('mcp-server', node => pushed.push(node), {server})).toBe(true);
    expect(openLinkedPage('mcp-login', node => pushed.push(node), {server})).toBe(true);
    expect(pushed).toHaveLength(5);
    expect((pushed[4] as React.ReactElement<{signIn?: boolean}>).props.signIn).toBe(true);
  });
  it('a server link without a server opens nothing instead of crashing', () => {
    const pushed: React.ReactNode[] = [];
    expect(openLinkedPage('mcp-server', node => pushed.push(node), {})).toBe(true);
    expect(pushed).toHaveLength(0);
  });
});
