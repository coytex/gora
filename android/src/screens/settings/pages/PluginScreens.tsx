import React, {useEffect, useState} from 'react';
import {Linking, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {byName, hostOf, pluginEmpty, pluginLine, pluginOn, pluginSubtitle, safeHomepage} from '../../../gora/settings/extensions';
import {approvalRows} from '../../../gora/settings/mcp-rules';
import {useMcpOverview} from '../../../gora/settings/use-mcp';
import type {FileAgent, FileCommand, FileSkill, PluginInfo} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {isOwner, read} from '../../../gora/settings/access';
import {procedureMissing} from '../../../gora/capabilities';
import {catalogLine, unsetVariables, variableLine} from '../../../gora/plugins';
import type {CatalogStatusEntry} from '../../../gora/contracts';
import {NoAccess, EmptyState, ErrorState, HairRow, LinkButton, LoadingState, Pill, useConfirm, useToast} from '../../../ui';
import {InfoRow, NavRow, Note, ReadOnlyLine, Section, SettingsPage, SwitchRow, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {AgentEditorScreen} from './AgentScreens';
import {McpServerScreen} from './McpServerScreen';
import {PluginApprovalsSheet} from './PluginApprovalsSheet';
import {SkillEditorScreen} from './SkillEditorScreen';
import {USER} from '../../../gora/settings/extensions';
import {PluginCatalogScreen} from './PluginCatalogScreen';
import {PluginVariableSheet, type PluginVariable} from './PluginVariableSheet';

/** The switch of a plugin: the switch is its own undo, a failed write rolls it back with a toast. Takes effect for new chats. */
function usePluginSwitch() {
  const toast = useToast(), [local, setLocal] = useState<Record<string, boolean>>({});
  const toggle = async (plugin: PluginInfo, on: boolean) => {
    setLocal(previous => ({...previous, [plugin.source]: on}));
    try {await rpc('claudeSettings.setPluginEnabled', {pluginSource: plugin.source, enabled: on}); invalidate('plugins');}
    catch (error) {setLocal(previous => ({...previous, [plugin.source]: !on})); toast.show(roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error), 'error');}
  };
  const isOn = (plugin: PluginInfo) => local[plugin.source] ?? pluginOn(plugin);
  return {toggle, isOn};
}

/** C34 «Плагины»: installed Claude plugins; the switch on a row works apart from opening it. They are installed on the server. */
export function PluginsScreen() {
  const nav = useNav(), active = useScreenActive(), link = useLink(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Плагины', 'settings');
  const res = useResource<PluginInfo[]>(rpcPath('plugins.list', {}), {active: active && !guard, cache: false, topics: ['plugins']});
  const sw = usePluginSwitch();
  const can = access.canWrite('settings') && !link.offline;
  // The catalog row shows only on a server that has the catalog (a missing procedure hides it quietly) and to a role that may read it.
  const catalog = useResource<Record<string, CatalogStatusEntry>>(guard ? null : rpcPath('plugins.catalogStatus', {}), {active: active && !guard, cache: false, topics: ['plugins']});
  const hasCatalog = !catalog.forbidden && !(catalog.code && procedureMissing({code: catalog.code})) && !!catalog.data;
  if (guard) return guard;
  if (res.forbidden && !res.data) return <SettingsPage title="Плагины"><NoAccess info={res.forbidden} section="Настройки"/></SettingsPage>;
  const list = byName(res.data ?? []);
  return <SettingsPage title="Плагины" onRefresh={() => {void res.reload(); void catalog.reload();}} refreshing={res.refreshing}>
    {hasCatalog ? <Section><NavRow first icon="apps" title="Каталог плагинов" line={catalogLine(catalog.data)} onPress={() => nav.push(<PluginCatalogScreen/>)}/></Section> : null}
    {res.loading && !res.data ? <LoadingState rows={4} rowHeight={60}/> : null}
    {res.error && !res.data ? <ErrorState what="плагины" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {res.data && !list.length ? <EmptyState icon="puzzle" title="Плагинов нет" hint={hasCatalog ? 'Выберите плагин в каталоге.' : 'Плагины устанавливаются на сервере.'}/> : null}
    {list.length ? <Section note={hasCatalog ? 'Включение действует для новых бесед.' : 'Плагины ставятся на сервере. С телефона их можно только включать и выключать. Включение действует для новых бесед.'}>
      {list.map((plugin, index) => access.canWrite('settings')
        ? <SwitchLine key={plugin.source} first={index === 0} plugin={plugin} on={sw.isOn(plugin)} disabled={!can} onChange={on => void sw.toggle(plugin, on)} onOpen={() => nav.push(<PluginScreen source={plugin.source}/>)}/>
        : <HairRow key={plugin.source} first={index === 0} icon="puzzle" title={`${plugin.name} ${plugin.version}`} line={pluginLine(plugin)} lines={2} lineLines={3} value={sw.isOn(plugin) ? 'Вкл' : 'Выкл'} chevron onPress={() => nav.push(<PluginScreen source={plugin.source}/>)}/>)}
    </Section> : null}
    {link.offline && list.length ? <Note text={NEEDS_LINK}/> : null}
    {!access.canWrite('settings') && list.length ? <ReadOnlyLine/> : null}
  </SettingsPage>;
}
function SwitchLine({plugin, on, disabled, first, onChange, onOpen}: {plugin: PluginInfo; on: boolean; disabled: boolean; first: boolean; onChange: (on: boolean) => void; onOpen: () => void}) {
  const {Switch} = require('react-native') as typeof import('react-native');
  return <HairRow first={first} icon="puzzle" title={`${plugin.name} ${plugin.version}`} line={pluginLine(plugin)} lines={2} lineLines={3} onPress={onOpen}
    trailing={<Switch accessibilityLabel={`${plugin.name}: включён`} value={on} disabled={disabled} onValueChange={onChange} trackColor={{true: palette.accent, false: palette.lineStrong}} thumbColor={palette.surface}/>}/>;
}

/** C35 «Плагин»: what it adds. Skills, commands and agents open read-only; its MCP servers open their page or the approval sheet. */
export function PluginScreen({source}: {source: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Плагин', 'settings');
  const res = useResource<PluginInfo[]>(rpcPath('plugins.list', {}), {active: active && !guard, cache: false, topics: ['plugins']});
  const mcp = useMcpOverview(active && !guard);
  const sw = usePluginSwitch(), [full, setFull] = useState(false), [approvals, setApprovals] = useState(false);
  const [editing, setEditing] = useState<PluginVariable | null>(null), confirm = useConfirm();
  const plugin = res.data?.find(item => item.source === source) ?? null;
  const can = access.canWrite('settings') && !link.offline;
  useEffect(() => {setFull(false);}, [source]);
  if (guard) return guard;
  const pending = new Set(approvalRows(mcp.overview).pending.filter(item => item.source === source).map(item => item.name));
  /** A plugin's skill, command or agent opens by name from the lists the server gives (they carry the content). */
  const openComponent = async (kind: 'skill' | 'command' | 'agent', name: string) => {
    try {
      if (kind === 'skill') {const item = (await rpc('skills.list', {})).find(entry => entry.name === name && entry.source === 'plugin' && entry.pluginName === source); if (item) return nav.push(<SkillEditorScreen kind="skill" item={item as FileSkill} where={USER} projects={[]}/>);}
      if (kind === 'command') {const item = (await rpc('commands.list', {})).find(entry => entry.name === name && entry.source === 'plugin' && entry.pluginName === source); if (item) return nav.push(<SkillEditorScreen kind="command" item={item as FileCommand} where={USER} projects={[]}/>);}
      if (kind === 'agent') {const item = (await rpc('agents.list', {})).find(entry => entry.name === name && entry.source === 'plugin' && entry.pluginName === source); if (item) return nav.push(<AgentEditorScreen agent={item as FileAgent} where={USER} projects={[]}/>);}
      toast.show('Содержимое пока недоступно', 'info');
    } catch (error) {toast.show(errorText(error), 'error');}
  };
  const home = safeHomepage(plugin?.homepage);
  const canSetVariable = can && isOwner();
  const clearVariable = async (source: string, name: string) => {
    try {await rpc('plugins.clearVariable', {source, name}); invalidate('plugins'); toast.show('Значение очищено', 'success');}
    catch (error) {toast.show(procedureMissing(error) ? 'Обновите Gora на сервере' : errorText(error), 'error');}
  };
  return <SettingsPage title={plugin?.name ?? 'Плагин'} subtitle={plugin ? pluginSubtitle(plugin) : undefined} onRefresh={() => void res.reload()} refreshing={res.refreshing}>
    {res.loading && !plugin ? <LoadingState rows={4} rowHeight={56}/> : null}
    {res.error && !plugin ? <ErrorState what="плагин" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {res.data && !plugin ? <Note text="Этого плагина больше нет в списке."/> : null}
    {plugin ? <>
      {plugin.description ? <View style={st.desc}><Text numberOfLines={full ? undefined : 6} style={st.descText}>{plugin.description}</Text>{plugin.description.length > 260 ? <LinkButton title={full ? 'Свернуть' : 'Показать полностью'} onPress={() => setFull(value => !value)}/> : null}</View> : null}
      <Section note="Действует для новых бесед">
        {access.canWrite('settings') ? <SwitchRow first title="Включён" value={sw.isOn(plugin)} disabled={!can} onChange={on => void sw.toggle(plugin, on)} line={link.offline ? NEEDS_LINK : undefined}/> : <InfoRow first title="Включён" value={sw.isOn(plugin) ? 'Да' : 'Нет'}/>}
      </Section>
      {plugin.variables?.length ? <Section title="Значения" note={unsetVariables(plugin).length ? 'Плагину нужны значения, без них он работает не полностью.' : undefined}>
        {plugin.variables.map((variable, index) => canSetVariable
          ? <HairRow key={variable.name} first={index === 0} icon="key" title={variable.name} value={variableLine(variable)} chevron onPress={() => setEditing(variable)}/>
          : <InfoRow key={variable.name} first={index === 0} icon="key" title={variable.name} value={variableLine(variable)}/>)}
      </Section> : null}
      {pluginEmpty(plugin) ? <Note text="Плагин ничего не добавляет"/> : null}
      {plugin.components.skills.length ? <Section title="Навыки">{plugin.components.skills.map((item, index) => <HairRow key={item.name} first={index === 0} icon="book" title={item.name} line={item.description} lines={2} chevron onPress={() => void openComponent('skill', item.name)}/>)}</Section> : null}
      {plugin.components.commands.length ? <Section title="Команды">{plugin.components.commands.map((item, index) => <HairRow key={item.name} first={index === 0} icon="terminal" title={`/${item.name}`} line={item.description} lines={2} chevron onPress={() => void openComponent('command', item.name)}/>)}</Section> : null}
      {plugin.components.agents.length ? <Section title="Агенты">{plugin.components.agents.map((item, index) => <HairRow key={item.name} first={index === 0} icon="bot" title={item.name} line={item.description} lines={2} chevron onPress={() => void openComponent('agent', item.name)}/>)}</Section> : null}
      {plugin.components.mcpServers.length ? <Section title="MCP-серверы">{plugin.components.mcpServers.map((name, index) => <HairRow key={name} first={index === 0} icon="plug" title={name} lines={2} trailing={pending.has(name) ? <Pill label="Ждёт одобрения" tone="warning"/> : undefined} chevron={!pending.has(name)}
        onPress={() => pending.has(name) ? setApprovals(true) : nav.push(<McpServerScreen serverRef={{engine: 'claude', origin: `plugin:${source}`, name}}/>)}/>)}</Section> : null}
      {home ? <Section><NavRow first icon="globe" title="Сайт" line={hostOf(home)} onPress={() => void Linking.openURL(home).catch(() => toast.show('Не удалось открыть браузер', 'error'))}/></Section> : null}
    </> : null}
    {plugin ? <PluginVariableSheet visible={!!editing} onClose={() => setEditing(null)} source={plugin.source} variable={editing} offline={link.offline}
      onClear={variable => {setEditing(null); confirm.ask({title: `Очистить ${variable.name}?`, text: 'Плагин перестанет получать это значение, пока вы не зададите его снова.', confirm: 'Очистить', danger: true, onConfirm: () => void clearVariable(plugin.source, variable.name)});}}/> : null}
    {confirm.sheet}
    <PluginApprovalsSheet visible={approvals} overview={mcp.overview} onClose={() => setApprovals(false)} onChanged={() => void mcp.reload()}/>
  </SettingsPage>;
}
const st = StyleSheet.create({desc: {paddingHorizontal: 16, paddingVertical: 10, gap: 4, alignItems: 'flex-start'}, descText: {fontSize: 15, lineHeight: 21, color: palette.ink}});
