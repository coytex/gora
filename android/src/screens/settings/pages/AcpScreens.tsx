import React, {useEffect, useRef, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {useSecureScreen} from '../../../gora/secure-screen';
import {SECRET_NOTE} from '../../../gora/settings/providers';
import {acpChanged, acpErrors, agentLine, agentState, emptyAcp, fromAgent, fromTemplate, loginMethod, probeText, toAcpInput, withoutValues, type AcpDraft} from '../../../gora/settings/acp';
import {loginTargets, firstRecipe, type LoginTarget} from '../../../gora/settings/login';
import type {AcpAgent, AcpProbeResult, AcpTemplate, AcpToolVerdict, ProviderOverview} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {read} from '../../../gora/settings/access';
import {NoAccess, ActionSheet, Button, EmptyState, ErrorState, HairRow, LinkButton, LoadingState, TextField, useConfirm, useToast} from '../../../ui';
import {ActionRow, InfoRow, Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {RedLine} from '../parts';
import {LoginSheet} from './LoginSheet';

/** C18 «Внешние агенты (ACP)»: the agents the server runs as tools, their state, «Добавить агента» (a template or your own command). */
export function AcpListScreen() {
  const nav = useNav(), active = useScreenActive(), link = useLink(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Внешние агенты (ACP)', 'settings');
  const list = useResource<AcpAgent[]>(rpcPath('acpAgents.list', {}), {active, cache: false, topics: ['providers']});
  const caps = useResource<Array<{id: string; toolCalling: AcpToolVerdict}>>(rpcPath('acpAgents.capabilities', {}), {active, cache: false});
  const templates = useResource<AcpTemplate[]>(rpcPath('acpAgents.templates', {}), {active, cache: false});
  const [menu, setMenu] = useState(false);
  const can = access.canWrite('settings') && !link.offline;
  if (guard) return guard;
  if (list.forbidden && !list.data) return <SettingsPage title="Внешние агенты (ACP)"><NoAccess info={list.forbidden} section="Настройки"/></SettingsPage>;
  const verdicts = new Map((caps.data ?? []).map(item => [item.id, item.toolCalling]));
  const open = (agent?: AcpAgent, template?: AcpTemplate) => nav.push(<AcpAgentScreen agent={agent} template={template}/>);
  const agents = list.data ?? [];
  const footer = access.canWrite('settings') && agents.length ? <View style={st.footer}><Button title="Добавить агента" size="lg" disabled={!can} onPress={() => setMenu(true)}/>{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}</View> : undefined;
  return <SettingsPage title="Внешние агенты (ACP)" onRefresh={() => {void list.reload(); void caps.reload();}} refreshing={list.refreshing} footer={footer}>
    {list.loading && !list.data ? <LoadingState rows={4} rowHeight={56}/> : null}
    {list.error && !list.data ? <ErrorState what="агентов" detail={list.error} onRetry={() => void list.reload()}/> : null}
    {list.data ? <>
      <Note text="Другие агенты, которые Gora запускает как инструменты: Kimi, Cursor или ваш собственный."/>
      {!agents.length ? <EmptyState icon="cpu" title="Агентов нет" hint="Добавьте готовый шаблон или свою команду." actionLabel={access.canWrite('settings') ? 'Добавить агента' : undefined} onAction={can ? () => setMenu(true) : undefined}/> : null}
      {agents.length ? <Section>
        {agents.map((agent, index) => <HairRow key={agent.id} first={index === 0} icon="cpu" title={agent.label} line={agentLine(agent, verdicts.get(agent.id))} lineTone={agentState(agent) === 'ready' ? 'muted' : 'warning'} lines={2} lineLines={3} chevron onPress={() => open(agent)}/>)}
      </Section> : null}
      {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    </> : null}
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title="Откуда взять" wrap actions={[...(templates.data ?? []).map(template => ({label: template.label, detail: template.note, icon: 'cpu' as const, onPress: () => open(undefined, template)})), {label: 'Свой агент', detail: 'Своя команда запуска', icon: 'terminal' as const, onPress: () => open()}]}/>
  </SettingsPage>;
}

const drafts = new Map<string, AcpDraft>();
export const resetAcpDrafts = () => drafts.clear();

/** C19 «Агент ACP»: name, command, arguments and environment names; values of variables never come back to the phone. */
export function AcpAgentScreen({agent, template}: {agent?: AcpAgent; template?: AcpTemplate}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), agent?.label ?? 'Новый агент', 'settings');
  const key = agent?.id ?? `new:${template?.id ?? 'custom'}`;
  const base = useRef<AcpDraft>(agent ? fromAgent(agent) : template ? fromTemplate(template) : emptyAcp()).current;
  const [draft, setDraft] = useState<AcpDraft>(agent ? base : drafts.get(key) ?? base);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [touched, setTouched] = useState(false), [checking, setChecking] = useState(false), [probe, setProbe] = useState<AcpProbeResult | null>(null), [probeError, setProbeError] = useState('');
  const [login, setLogin] = useState<LoginTarget | null>(null);
  const overview = useResource<ProviderOverview>(agent ? rpcPath('providerConnect.overview', {}) : null, {active, cache: false});
  const can = access.canWrite('settings') && !link.offline, readonly = !access.canWrite('settings');
  useSecureScreen(true);
  useEffect(() => {if (!agent) drafts.set(key, withoutValues(draft));}, [draft, agent, key]);
  useEffect(() => {const sub = AppState.addEventListener('change', next => {if (next !== 'active') setDraft(previous => ({...previous, env: previous.env.map(row => ({...row, value: ''}))}));}); return () => sub.remove();}, []);
  const set = (patch: Partial<AcpDraft>) => {setDraft(previous => ({...previous, ...patch})); setFailure('');};
  const fail = (error: unknown) => roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error);
  const errors = acpErrors(draft), valid = !Object.keys(errors).length;
  const changed = agent ? acpChanged(draft, base) : draft.label.trim().length > 0 || draft.command.trim().length > 0;
  const setEnv = (index: number, patch: Partial<{name: string; value: string}>) => setDraft(previous => ({...previous, envChanged: true, env: previous.env.map((row, at) => at === index ? {...row, ...patch} : row)}));
  /** The server replaces the whole environment, and the stored values are not here: touching one variable turns all stored names into rows to fill again. */
  const replaceStored = () => setDraft(previous => ({...previous, envChanged: true, env: [...previous.stored.map(name => ({name, value: ''})), ...previous.env], stored: []}));
  const submit = async () => {
    setTouched(true);
    if (!valid || !changed || !can) return;
    setBusy(true); setFailure('');
    try {
      if (agent) await rpc('acpAgents.update', {id: agent.id, agent: toAcpInput(draft)}); else await rpc('acpAgents.create', toAcpInput(draft));
      invalidate('providers'); drafts.delete(key); toast.show(agent ? 'Сохранено' : 'Агент добавлен', 'success'); nav.pop();
    } catch (error) {setFailure(fail(error)); setBusy(false);}
  };
  const check = async () => {
    if (!agent) return;
    setChecking(true); setProbeError('');
    try {setProbe(await rpc('providerConnect.probeAgent', {agent: agent.providerId}));} catch (error) {setProbe(null); setProbeError(fail(error));}
    finally {setChecking(false);}
  };
  const signIn = async () => {
    const method = loginMethod(probe);
    if (!agent || !method) return;
    if (method.terminal) {setLogin(loginTargets.agent(agent.providerId, method.id, agent.label)); return;}
    try {const result = await rpc('providerConnect.authenticateAgent', {agent: agent.providerId, methodId: method.id}); if (result.ok) {toast.show(`${agent.label} подключён`, 'success'); invalidate('providers'); void check();} else toast.show(result.error || 'Не удалось войти', 'error');}
    catch (error) {toast.show(fail(error), 'error');}
  };
  const recipe = firstRecipe(overview.data?.customAgents?.find(item => item.id === agent?.id)?.installRecipes);
  const remove = () => agent && confirm.ask({title: `Удалить агента «${agent.label}»?`, confirm: 'Удалить агента', danger: true, onConfirm: () => void (async () => {
    try {await rpc('acpAgents.delete', {id: agent.id}); invalidate('providers'); toast.show('Агент удалён', 'success'); nav.pop();} catch (error) {toast.show(fail(error), 'error');}
  })()});
  if (guard) return guard;
  const footer = readonly ? undefined : <View style={st.footer}>
    {failure ? <RedLine text={failure}/> : null}{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    <Button title="Сохранить" size="lg" loading={busy} disabled={!can || !changed || (touched && !valid)} onPress={() => void submit()}/>
  </View>;
  const show = (field: keyof typeof errors) => touched || (field === 'env' && draft.env.some(row => row.name)) ? errors[field] : undefined;
  return <SettingsPage title={agent?.label ?? 'Новый агент'} footer={footer}>
    <View style={st.form}>
      <TextField label="Название" value={draft.label} onChangeText={text => set({label: text})} editable={!readonly} error={show('label')}/>
      <TextField label="Команда" value={draft.command} onChangeText={text => set({command: text})} editable={!readonly} autoCapitalize="none" autoCorrect={false} hint="Эта команда запустится на сервере" error={show('command')} style={st.mono}/>
      <TextField label="Аргументы" value={draft.argsText} onChangeText={text => set({argsText: text})} editable={!readonly} multiline autoCapitalize="none" autoCorrect={false} hint="По одному в строке" style={st.mono}/>
      <View style={st.block}>
        <Text style={st.label}>Переменные окружения</Text>
        {draft.stored.map(name => <View key={name} style={st.envStored}><Text style={st.mono2}>{name} = задано</Text>{readonly ? null : <LinkButton title="Заменить" onPress={replaceStored}/>}</View>)}
        {draft.env.map((row, index) => <View key={index} style={st.envRow}>
          <TextField value={row.name} onChangeText={text => setEnv(index, {name: text})} placeholder="ИМЯ" autoCapitalize="characters" autoCorrect={false} accessibilityLabel={`Имя переменной ${index + 1}`} editable={!readonly}/>
          <TextField value={row.value} onChangeText={text => setEnv(index, {value: text})} placeholder="значение" secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" accessibilityLabel={`Значение переменной ${index + 1}`} editable={!readonly}/>
          {readonly ? null : <LinkButton title="Убрать" onPress={() => setDraft(previous => ({...previous, envChanged: true, env: previous.env.filter((_, at) => at !== index)}))}/>}
        </View>)}
        {show('env') ? <Text style={st.error}>{show('env')}</Text> : null}
        {readonly ? null : <LinkButton title="Добавить переменную" onPress={() => setDraft(previous => ({...previous, envChanged: true, env: [...previous.env, {name: '', value: ''}]}))}/>}
        {draft.stored.length || draft.env.length ? <Text style={st.hint}>{SECRET_NOTE}</Text> : null}
      </View>
    </View>
    {agent && !readonly ? <Section>
      <ActionRow first title={checking ? 'Проверяем…' : 'Проверить агента'} disabled={!can || checking} onPress={() => void check()} line={probe ? probeText(probe) : probeError || undefined}/>
      {probe && probe.ok && probe.authenticated === false && loginMethod(probe) ? <ActionRow title="Войти" disabled={!can} onPress={() => void signIn()}/> : null}
      {!agent.installed && recipe ? <ActionRow title="Установить" disabled={!can} onPress={() => setLogin(loginTargets.install(`template:${agent.template}`, recipe.id, agent.label))}/> : null}
    </Section> : null}
    {agent && !agent.installed && !recipe && overview.data ? <Note text="Агент не установлен на сервере. Установите его командой на сервере."/> : null}
    {agent && access.canWrite('settings') ? <><View style={st.rule}/><ActionRow danger title="Удалить агента" disabled={!can} onPress={remove}/></> : null}
    {readonly ? <ReadOnlyLine/> : null}
    <LoginSheet target={login} onClose={() => setLogin(null)} onDone={() => {setLogin(null); invalidate('providers'); void check();}}/>
    {confirm.sheet}
  </SettingsPage>;
}
const st = StyleSheet.create({
  form: {paddingHorizontal: 16, paddingTop: 12, gap: 16}, block: {gap: 8}, label: {fontSize: 14, lineHeight: 19, fontWeight: '600', color: palette.text},
  mono: {fontFamily: 'monospace', fontSize: 15}, mono2: {fontFamily: 'monospace', fontSize: 14, color: palette.ink, flex: 1, minWidth: 0},
  envStored: {flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap'}, envRow: {gap: 4},
  hint: {fontSize: 13, lineHeight: 18, color: palette.muted}, error: {fontSize: 13, color: palette.danger},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginTop: 12},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
void InfoRow;
