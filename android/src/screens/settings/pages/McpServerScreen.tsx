import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {Native, errorText} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {GLOBAL_ORIGIN, capabilities, checkedText, headerSubtitle, mcpApi, sameRef, statusOf, toolsText} from '../../../gora/settings/mcp';
import {useMcpOverview} from '../../../gora/settings/use-mcp';
import type {McpServerInfo, McpServerRef, McpStatus, McpToolInfo} from '../../../gora/contracts';
import {ErrorState, LinkButton, LoadingState, NoAccess, SearchField, Skeleton, useConfirm, useToast} from '../../../ui';
import {ActionRow, InfoRow, Note, ReadOnlyLine, Section, SettingsPage, SwitchRow, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {read} from '../../../gora/settings/access';
import {McpDot} from './McpDot';
import {McpFormScreen} from './McpFormScreen';
import {McpRulesScreen} from './McpRulesScreen';
import {OAuthSheet, type OAuthTarget} from './OAuthSheet';
import {policyLine} from '../../../gora/settings/mcp-rules';
import {NavRow} from '../kit';

type Check = {status: McpStatus; checkedAt: number; statusDetail: string | null};
type ToolsState = {phase: 'loading' | 'ready' | 'error' | 'unknown'; tools: McpToolInfo[]};
const TOOLS_SEARCH_FROM = 15;

/** C24 «MCP-сервер»: state, connection facts (secrets as «••••»), tools, «Проверить», edit and delete. */
export function McpServerScreen({serverRef, projectName, signIn = false}: {serverRef: McpServerRef; projectName?: string; /** from a project's «Войти»: the browser sign-in opens at once (C28) */ signIn?: boolean}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), serverRef.name, 'settings');
  const mcp = useMcpOverview(active && !guard);
  const found = mcp.servers.find(item => sameRef(item.ref, serverRef)) ?? null;
  const [check, setCheck] = useState<Check | null>(null), [checking, setChecking] = useState(false), [tools, setTools] = useState<ToolsState>({phase: 'loading', tools: []});
  const [oauth, setOauth] = useState<OAuthTarget | null>(null);
  const [full, setFull] = useState(false), [query, setQuery] = useState(''), [enabled, setEnabled] = useState<boolean | null>(null);
  const server: McpServerInfo | null = found ? {...found, ...(check && found.status !== 'disabled' ? {status: check.status, statusSource: 'probe' as const, checkedAt: check.checkedAt, statusDetail: check.statusDetail} : {})} : null;
  useEffect(() => {if (found) {setEnabled(found.status !== 'disabled'); if (found.status === 'disabled') setCheck(null);}}, [found?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const can = access.canWrite('settings') && !link.offline;
  const asked = useRef(false);
  useEffect(() => {
    if (!signIn || asked.current || !found || found.status !== 'needs-auth' || found.ref.engine !== 'claude' || !access.canWrite('settings')) return;
    asked.current = true;
    setOauth({serverName: found.ref.name, projectPath: found.ref.origin.startsWith('plugin:') ? GLOBAL_ORIGIN : found.ref.origin, title: `Вход в «${found.ref.name}»`});
  }, [found?.status, signIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTools = useCallback(async (live: boolean) => {
    if (!found) return;
    setTools(previous => ({...previous, phase: 'loading'}));
    try {
      const result = await mcpApi.check(found);
      setTools({phase: 'ready', tools: result.tools});
      if (live) setCheck({status: result.status, checkedAt: result.checkedAt, statusDetail: result.statusDetail});
    } catch {setTools(previous => found.tools?.length ? {phase: 'ready', tools: found.tools} : {phase: 'error', tools: previous.tools});}
  }, [found?.ref.name, found?.ref.origin]); // eslint-disable-line react-hooks/exhaustive-deps
  // Tools come with the first look: the old server's list already holds them, S1 asks `mcp.tools` once.
  useEffect(() => {
    if (!found) return;
    if (found.tools) {setTools({phase: 'ready', tools: found.tools}); return;}
    if (found.status === 'disabled') {setTools({phase: 'unknown', tools: []}); return;}
    void loadTools(false);
  }, [found?.ref.name, found?.ref.origin]); // eslint-disable-line react-hooks/exhaustive-deps
  const verify = async () => {
    setChecking(true);
    try {await loadTools(true);} finally {setChecking(false);}
  };
  const fail = (failure: unknown) => toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error');
  const toggle = async (on: boolean) => {
    if (!server) return;
    setEnabled(on);
    try {await mcpApi.setEnabled(server, on); invalidate('mcp');}
    catch (failure) {setEnabled(!on); fail(failure);}
  };
  const remove = () => server && confirm.ask({title: `Удалить сервер «${server.ref.name}»?`, text: 'Он пропадёт у всех проектов, где работал. Это нельзя отменить.', confirm: 'Удалить сервер', danger: true, onConfirm: () => void (async () => {
    try {await mcpApi.remove(server); invalidate('mcp'); toast.show('Сервер удалён', 'success'); nav.pop();} catch (failure) {fail(failure);}
  })()});
  const forget = () => server && confirm.ask({title: `Забыть вход в «${server.ref.name}»?`, text: 'Потребуется войти заново.', confirm: 'Забыть вход', danger: true, onConfirm: () => void (async () => {
    try {await mcpApi.forgetAuth(server); setCheck(null); invalidate('mcp'); toast.show('Вход забыт', 'success');} catch (failure) {fail(failure);}
  })()});
  const copy = (text: string) => {void Native.copyText(text).then(() => toast.show('Скопировано', 'success')).catch(() => {});};

  const title = serverRef.name;
  if (guard) return guard;
  if (mcp.phase === 'forbidden') return <SettingsPage title={title}><NoAccess info={mcp.forbidden} section="Настройки" onRecheck={async () => {await mcp.reload();}}/></SettingsPage>;
  if (!server) return <SettingsPage title={title}>{mcp.phase === 'loading' ? <LoadingState rows={4} rowHeight={56}/> : mcp.phase === 'ready' ? <Note text="Этого сервера больше нет в списке."/> : <ErrorState what="сервер" detail={mcp.message} onRetry={() => void mcp.reload()}/>}</SettingsPage>;

  const view = statusOf(server), caps = capabilities(server), checkedLine = checkedText(server.checkedAt);
  const edit = caps.edit && can ? <LinkButton title="Изменить" onPress={() => nav.push(<McpFormScreen server={server} projectName={projectName}/>)}/> : undefined;
  const shownTools = tools.tools.filter(tool => !query.trim() || tool.name.toLowerCase().includes(query.trim().toLowerCase()));
  const detail = server.statusDetail?.trim();
  const mono = (text: string) => <Pressable accessibilityRole="button" accessibilityLabel={`Скопировать: ${text}`} onPress={() => copy(text)}><Text style={st.mono}>{text}</Text></Pressable>;
  return <SettingsPage title={title} subtitle={headerSubtitle(server)} action={edit} onRefresh={() => void mcp.reload()} refreshing={mcp.refreshing}>
    <View style={st.state}>
      <McpDot view={view} size={14}/>
      <View style={st.grow}>
        <Text style={st.stateWord}>{view.word}</Text>
        {detail && view.key !== 'connected' && view.key !== 'disabled' ? <><Text numberOfLines={full ? undefined : 3} style={st.detail}>{detail}</Text>{detail.length > 140 || detail.split('\n').length > 3 ? <LinkButton title={full ? 'Свернуть' : 'Показать полностью'} onPress={() => setFull(value => !value)}/> : null}</> : null}
        {checkedLine ? <Text style={st.checked}>{checkedLine}</Text> : null}
      </View>
    </View>
    {view.key === 'needs-auth' && !(server.ref.engine === 'claude' && access.canWrite('settings')) ? <Note text="Войдите в этот сервер в Gora на компьютере, потом нажмите «Проверить»."/> : null}
    <Section>
      {caps.toggle && enabled !== null
        ? (can ? <SwitchRow first title="Включён" value={enabled} onChange={on => void toggle(on)}/> : <InfoRow first title="Включён" value={enabled ? 'Да' : 'Нет'} line={link.offline ? NEEDS_LINK : undefined}/>)
        : <InfoRow first title={server.source === 'plugin' ? `Управляется плагином ${server.pluginName ?? ''}`.trim() : server.source === 'builtin' ? 'Встроенный сервер Gora' : 'Выключатель недоступен'} line={server.source === 'global' || server.source === 'project' ? 'У Codex сервер включён, пока он есть в списке' : undefined}/>}
    </Section>
    <Section title="Подключение">
      <InfoRow first title="Тип" value={server.transport === 'http' ? 'Адрес' : 'Команда'}/>
      {server.transport === 'stdio' && server.command ? <FactRow first={false} label="Команда">{mono(server.command)}</FactRow> : null}
      {server.transport === 'stdio' && server.args?.length ? <FactRow label="Аргументы">{mono(server.args.join('\n'))}</FactRow> : null}
      {server.transport === 'http' && server.url ? <FactRow label="Адрес">{mono(server.url)}</FactRow> : null}
      {server.envNames?.length ? <FactRow label="Переменные"><Text style={st.mono}>{server.envNames.join(', ')}</Text><Text style={st.muted}>значения скрыты</Text></FactRow> : null}
      <InfoRow title="Авторизация" value={server.authKind === 'oauth' ? 'OAuth' : server.authKind === 'bearer' ? 'Токен задан' : 'Нет'}/>
      {caps.forgetAuth && can ? <ActionRow title="Забыть вход" onPress={forget}/> : null}
    </Section>
    <Section title={`Инструменты${tools.phase === 'ready' ? ` · ${tools.tools.length}` : ''}`}>
      {tools.phase === 'loading' ? <View style={{paddingHorizontal: 16}}><Skeleton height={44} count={3}/></View> : null}
      {tools.phase === 'error' ? <ActionRow first title="Не удалось получить список. Повторить" onPress={() => void loadTools(false)}/> : null}
      {tools.phase === 'unknown' ? <Note text="Выключенный сервер не отдаёт инструменты."/> : null}
      {tools.phase === 'ready' && !tools.tools.length ? <Note text="Инструментов нет. Сервер не отвечает или ничего не отдаёт."/> : null}
      {tools.phase === 'ready' && tools.tools.length > TOOLS_SEARCH_FROM ? <View style={{paddingHorizontal: 16, paddingBottom: 8}}><SearchField value={query} onChangeText={setQuery} placeholder="Найти инструмент"/></View> : null}
      {tools.phase === 'ready' ? shownTools.map((tool, index) => <ToolRow key={tool.name} tool={tool} first={index === 0}/>) : null}
      {tools.phase === 'ready' && server.toolsCount && server.toolsCount !== tools.tools.length && !tools.tools.length ? <Note text={toolsText(server.toolsCount)}/> : null}
    </Section>
    {server.source !== 'builtin' ? <Section><NavRow first icon="sliders" title="Правила" line={policyLine(server.policy)} onPress={() => nav.push(<McpRulesScreen server={server}/>)}/></Section> : null}
    <Section>
      {view.key === 'needs-auth' && server.ref.engine === 'claude' && access.canWrite('settings') ? <ActionRow first title="Войти" disabled={!can} line={link.offline ? NEEDS_LINK : undefined} onPress={() => setOauth({serverName: server.ref.name, projectPath: server.ref.origin.startsWith('plugin:') ? GLOBAL_ORIGIN : server.ref.origin, title: `Вход в «${server.ref.name}»`})}/> : null}
      <ActionRow first={!(view.key === 'needs-auth' && server.ref.engine === 'claude' && access.canWrite('settings'))} title={checking ? 'Проверяем…' : 'Проверить'} disabled={checking || link.offline} onPress={() => void verify()} line={link.offline ? NEEDS_LINK : undefined}/>
    </Section>
    {caps.remove && access.canWrite('settings') ? <><View style={st.rule}/><ActionRow danger title="Удалить сервер" disabled={!can} onPress={remove}/></> : null}
    {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    <OAuthSheet target={oauth} onClose={() => setOauth(null)} onDone={() => {setOauth(null); invalidate('mcp'); void verify();}}/>
    {confirm.sheet}
  </SettingsPage>;
}

function FactRow({label, children, first}: {label: string; children: React.ReactNode; first?: boolean}) {
  return <View style={[st.fact, !first && st.factRule]}><Text style={st.factLabel}>{label}</Text><View>{children}</View></View>;
}
function ToolRow({tool, first}: {tool: McpToolInfo; first: boolean}) {
  const [open, setOpen] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityLabel={`${tool.name}${tool.description ? `. ${tool.description}` : ''}`} onPress={() => setOpen(value => !value)} style={[st.tool, !first && st.factRule]}>
    <Text style={st.toolName}>{tool.name}</Text>
    {tool.description ? <Text numberOfLines={open ? undefined : 1} style={st.muted}>{tool.description}</Text> : null}
  </Pressable>;
}
const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  state: {flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingVertical: 14},
  stateWord: {fontSize: 20, lineHeight: 26, fontWeight: '600', color: palette.ink},
  detail: {fontSize: 14, lineHeight: 19, color: palette.muted, marginTop: 4}, checked: {fontSize: 13, lineHeight: 18, color: palette.muted, marginTop: 4},
  fact: {paddingHorizontal: 16, paddingVertical: 10, gap: 2}, factRule: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, factLabel: {fontSize: 13, color: palette.muted},
  mono: {fontFamily: 'monospace', fontSize: 14, lineHeight: 20, color: palette.ink}, muted: {fontSize: 13, lineHeight: 18, color: palette.muted},
  tool: {paddingHorizontal: 16, paddingVertical: 10, minHeight: 48, justifyContent: 'center'}, toolName: {fontSize: 15, lineHeight: 20, color: palette.ink, fontWeight: '500'},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginTop: 12},
});
