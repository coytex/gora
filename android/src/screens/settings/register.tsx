import React, {useEffect, useState} from 'react';
import {View} from 'react-native';
import {call} from '../../native';
import {registerRoute} from '../../gora/cross-routes';
import {registerLinkedPage} from '../../gora/page-links';
import {LoadingState, ScreenHeader, ui} from '../../ui';
import {useNav} from '../../nav';
import {McpListScreen} from './pages/McpListScreen';
import {McpServerScreen} from './pages/McpServerScreen';
import {SkillsScreen} from './pages/SkillsScreen';
import {AgentsScreen} from './pages/AgentScreens';
import {LimitsScreen} from './pages/LimitsScreen';
import {ModelsAccountsScreen} from './pages/ModelsAccountsScreen';
import {ProvidersScreen} from './pages/ProvidersScreen';

type Scope = {path?: string; name?: string};

/**
 * A page that was asked for by a project's id (a chat's «MCP», the project's own sheet) needs the project's folder: the pages of
 * Настройки filter by it. It is read once; when it cannot be read the page opens for all projects, never an empty screen.
 */
function ByProject({projectId, name, path, title, children}: {projectId?: string | null; name?: string; path?: string; title: string; children: (scope: Scope) => React.ReactNode}) {
  const nav = useNav();
  const [scope, setScope] = useState<Scope | null>(path || !projectId ? {path, name} : null);
  useEffect(() => {
    if (scope || !projectId) return;
    let live = true;
    call<{path?: string | null; name?: string} | null>('projects.get', {id: projectId})
      .then(row => {if (live) setScope({path: row?.path ?? undefined, name: row?.name ?? name});})
      .catch(() => {if (live) setScope({name});});
    return () => {live = false;};
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!scope) return <View style={ui.screen}><ScreenHeader title={title} back={nav.pop}/><LoadingState/></View>;
  return <>{children(scope)}</>;
}

/**
 * The settings stream registers the pages the chat and the project screen link to (gora/cross-routes.ts, gora/page-links.ts): a chat's
 * «MCP» and the limits and model sheets open C23, C20, C13 and C14; the project's MCP sheet, «Навыки и команды» and «Агенты» open
 * C23, C24, C28, C29 and C32 on top of the project, so Back returns to it. Done once at start; nothing else builds these pages twice.
 */
export function registerSettingsParts() {
  registerRoute('mcp', params => <ByProject projectId={params.projectId} path={params.projectPath ?? undefined} title="MCP-серверы">{scope => <McpListScreen projectPath={scope.path} projectName={scope.name}/>}</ByProject>);
  registerRoute('limits', () => <LimitsScreen/>);
  registerRoute('models', () => <ModelsAccountsScreen/>);
  registerRoute('connections', () => <ProvidersScreen/>);
  registerLinkedPage('mcp-list', (push, params) => push(<ByProject projectId={params.projectId} path={params.projectPath} name={params.projectName} title="MCP-серверы">{scope => <McpListScreen projectPath={scope.path} projectName={scope.name}/>}</ByProject>));
  registerLinkedPage('mcp-server', (push, params) => {if (params.server) push(<McpServerScreen serverRef={params.server as never} projectName={params.projectName}/>);});
  registerLinkedPage('mcp-login', (push, params) => {if (params.server) push(<McpServerScreen serverRef={params.server as never} projectName={params.projectName} signIn/>);});
  registerLinkedPage('skills', (push, params) => push(<ByProject projectId={params.projectId} path={params.projectPath} name={params.projectName} title="Навыки и команды">{scope => <SkillsScreen projectPath={scope.path} projectName={scope.name}/>}</ByProject>));
  registerLinkedPage('agents', (push, params) => push(<ByProject projectId={params.projectId} path={params.projectPath} name={params.projectName} title="Свои агенты">{scope => <AgentsScreen projectPath={scope.path} projectName={scope.name}/>}</ByProject>));
}
registerSettingsParts();
