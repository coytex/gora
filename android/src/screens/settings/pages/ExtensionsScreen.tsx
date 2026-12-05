import React from 'react';
import {useResource} from '../../../api';
import {rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {mcpSummary, plural} from '../../../gora/settings/mcp';
import {useMcpOverview} from '../../../gora/settings/use-mcp';
import {read} from '../../../gora/settings/access';
import {NoAccess} from '../../../ui';
import {NavRow, Section, SettingsPage, useSettingsAccess} from '../kit';
import {McpListScreen} from './McpListScreen';
import {SkillsScreen} from './SkillsScreen';
import {AgentsScreen} from './AgentScreens';
import {PluginsScreen} from './PluginScreens';

type Counted = {data: unknown[] | null; loading: boolean; error: string; forbidden: unknown};
const count = (res: Counted) => res.forbidden ? null : res.data ? res.data.length : undefined;

/**
 * C22 «Расширения»: what adds to the agents. MCP-серверы open their page; «Навыки и команды», «Свои агенты» and «Плагины» are shown
 * with their numbers (their pages are not built yet, so no chevron). A row the role cannot read is not shown; with none left the
 * page says so (C55).
 */
export function ExtensionsScreen() {
  const nav = useNav(), active = useScreenActive(), {can} = useSettingsAccess();
  const mcp = useMcpOverview(active && can(read('settings')));
  const skills = useResource<unknown[]>(can(read('settings')) ? rpcPath('skills.list', {}) : null, {active, cache: false});
  const commands = useResource<unknown[]>(can(read('chats')) ? rpcPath('commands.list', {}) : null, {active, cache: false});
  const agents = useResource<unknown[]>(can(read('chats')) ? rpcPath('agents.list', {}) : null, {active, cache: false});
  const plugins = useResource<Array<{isDisabled?: boolean; variables?: Array<{set: boolean}>}>>(can(read('settings')) ? rpcPath('plugins.list', {}) : null, {active, cache: false});
  const showMcp = can(read('settings')) && mcp.phase !== 'forbidden', showSkills = can(read('settings')) && !skills.forbidden, showAgents = can(read('chats')) && !agents.forbidden, showPlugins = can(read('settings')) && !plugins.forbidden;
  const none = !showMcp && !showSkills && !showAgents && !showPlugins;
  const mcpLine = mcp.phase === 'ready' ? mcpSummary(mcp.servers) : mcp.phase === 'old-server' ? {text: 'Обновите Gora на сервере', tone: 'muted' as const} : mcp.phase === 'error' ? {text: 'Не удалось прочитать', tone: 'muted' as const} : {text: '…', tone: 'muted' as const};
  const skillsN = count(skills as Counted), commandsN = count(commands as Counted), agentsN = count(agents as Counted);
  const skillsLine = skills.error && !skills.data ? 'Не удалось прочитать' : skillsN === undefined ? '…' : [`${skillsN} ${plural(skillsN ?? 0, 'навык', 'навыка', 'навыков')}`, commandsN !== null && commandsN !== undefined ? `${commandsN} ${plural(commandsN, 'команда', 'команды', 'команд')}` : null].filter(Boolean).join(' · ');
  const agentsLine = agents.error && !agents.data ? 'Не удалось прочитать' : agentsN === undefined || agentsN === null ? '…' : agentsN ? `${agentsN} ${plural(agentsN, 'агент', 'агента', 'агентов')}` : 'Нет';
  const on = plugins.data?.filter(item => !item.isDisabled).length ?? 0;
  // a plugin that still lacks values says so (older servers send no `variables`: nothing is added)
  const unset = plugins.data?.filter(item => (item.variables ?? []).some(variable => !variable.set)).length ?? 0;
  const pluginsLine = plugins.error && !plugins.data ? 'Не удалось прочитать' : plugins.data ? plugins.data.length ? `${on} включено из ${plugins.data.length}${unset ? ` · нужна настройка: ${unset}` : ''}` : 'Нет' : '…';
  return <SettingsPage title="Расширения" group>
    {none ? <NoAccess section="Расширения" area="settings"/> : <>
      <Section note="Расширения дают агентам новые инструменты и знания. Они работают на сервере и действуют во всех ваших проектах, если не сказано иначе.">
        {showMcp ? <NavRow first icon="plug" title="MCP-серверы" line={mcpLine.text} tone={mcpLine.tone} onPress={() => nav.push(<McpListScreen/>)}/> : null}
        {showSkills ? <NavRow first={!showMcp} icon="book" title="Навыки и команды" line={skillsLine} onPress={() => nav.push(<SkillsScreen/>)}/> : null}
        {showAgents ? <NavRow first={!showMcp && !showSkills} icon="bot" title="Свои агенты" line={agentsLine} onPress={() => nav.push(<AgentsScreen/>)}/> : null}
        {showPlugins ? <NavRow first={!showMcp && !showSkills && !showAgents} icon="puzzle" title="Плагины" line={pluginsLine} onPress={() => nav.push(<PluginsScreen/>)}/> : null}
      </Section>
    </>}
  </SettingsPage>;
}
