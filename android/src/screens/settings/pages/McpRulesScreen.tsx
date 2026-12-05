import React, {useEffect, useRef, useState} from 'react';
import {AppState, Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {callOptional} from '../../../gora/capabilities';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {useSecureScreen} from '../../../gora/secure-screen';
import {SECRET_NOTE} from '../../../gora/settings/providers';
import {credentialKind, credentialProjects, credentialStatus, defaultKeyName, keyNameError, policyLine, policyValid, samePolicy, toggleProject, type Policy} from '../../../gora/settings/mcp-rules';
import type {McpPolicyView, McpServerInfo} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {read} from '../../../gora/settings/access';
import {Button, HairRow, Icon, LoadingState, ErrorState, EmptyState, SearchField, Sheet, StateView, TextField, useConfirm, useToast} from '../../../ui';
import {ActionRow, Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {RedLine} from '../parts';
import {OAuthSheet, type OAuthTarget} from './OAuthSheet';

type Project = {id: string; name: string; path?: string};

/**
 * C26 «Правила»: where a server works (all projects or chosen ones) and whose sign-in it uses (one shared or one per project).
 * «Сохранить» appears with a change; leaving with an unsaved change says so in a toast with «Сохранить» (area spec C §0.2).
 */
export function McpRulesScreen({server}: {server: McpServerInfo}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Правила', 'settings');
  const ref = server.ref;
  const view = useResource<McpPolicyView>(rpcPath('mcpPolicy.get', {ref}), {active, cache: false});
  const projects = useResource<Project[]>(rpcPath('projects.list', {}), {active, cache: false});
  const stored = view.data?.policy ?? server.policy ?? null;
  const [draft, setDraft] = useState<Policy | null>(null), [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [sheet, setSheet] = useState<Project | null>(null), [oauth, setOauth] = useState<OAuthTarget | null>(null);
  const can = access.canWrite('settings') && !link.offline, readonly = !access.canWrite('settings');
  useEffect(() => {if (stored && !draft) setDraft(stored);}, [stored]); // eslint-disable-line react-hooks/exhaustive-deps
  const policy = draft ?? stored;
  const dirty = !!policy && !!stored && !samePolicy(policy, stored);
  // Leaving with a change that was not saved: the change is dropped, the toast offers to save it after all.
  const leave = useRef<{dirty: boolean; policy: Policy | null}>({dirty: false, policy: null});
  leave.current = {dirty, policy};
  useEffect(() => () => {
    const {dirty: unsaved, policy: pending} = leave.current;
    if (!unsaved || !pending || !policyValid(pending)) return;
    toast.show('Изменения не сохранены', 'info', {label: 'Сохранить', duration: 5000, onPress: () => {void rpc('mcpPolicy.setPolicy', {ref, policy: pending}).then(() => invalidate('mcp')).catch(error => toast.show(errorText(error), 'error'));}});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const fail = (error: unknown) => roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error);
  const save = async () => {
    if (!policy || !policyValid(policy) || !can) return;
    setBusy(true); setFailure('');
    try {const next = await rpc('mcpPolicy.setPolicy', {ref, policy}); view.setData(() => next); setDraft(next.policy); invalidate('mcp'); toast.show('Сохранено', 'success');}
    catch (error) {setFailure(fail(error));} finally {setBusy(false);}
  };
  if (guard) return guard;
  const missing = view.code === 'PROCEDURE_MISSING';
  const all = (projects.data ?? []).filter(item => item.path), shown = all.filter(item => !query.trim() || item.name.toLowerCase().includes(query.trim().toLowerCase()));
  const credentials = new Map((view.data?.credentials ?? server.credentials ?? []).map(item => [item.projectPath, item]));
  const per = policy ? credentialProjects(policy, projects.data ?? []) : [];
  const footer = dirty && !readonly ? <View style={st.footer}>{failure ? <RedLine text={failure}/> : null}{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    <Button title="Сохранить" size="lg" loading={busy} disabled={!can || !policy || !policyValid(policy)} onPress={() => void save()}/></View> : undefined;
  return <SettingsPage title="Правила" subtitle={ref.name} footer={footer} onRefresh={() => void view.reload()} refreshing={view.refreshing}>
    {view.loading && !policy ? <LoadingState rows={4} rowHeight={56}/> : null}
    {missing && !policy ? <StateView icon="plug" title="Сервер ещё не умеет правила MCP" detail="Обновите Gora на сервере"/> : null}
    {view.error && !policy && !missing ? <ErrorState what="правила" detail={view.error} onRetry={() => void view.reload()}/> : null}
    {policy ? <>
      <Section title="Где работает">
        <Radio first label="Во всех проектах" on={policy.scope === 'global'} disabled={readonly} onPress={() => setDraft({...policy, scope: 'global'})}/>
        <Radio label="В выбранных проектах" on={policy.scope === 'projects'} disabled={readonly} onPress={() => setDraft({...policy, scope: 'projects'})}/>
      </Section>
      {policy.scope === 'projects' ? <Section>
        {!all.length ? <EmptyState icon="folder" title="Проектов нет" hint="Создайте проект, чтобы выбрать его здесь."/> : <>
          {all.length > 8 ? <View style={st.search}><SearchField value={query} onChangeText={setQuery} placeholder="Найти проект"/></View> : null}
          {shown.map((project, index) => <Check key={project.path} first={index === 0} label={project.name} on={policy.projects.includes(project.path!)} disabled={readonly} onPress={() => setDraft(toggleProject(policy, project.path!))}/>)}
          {!policy.projects.length ? <Note text="Выберите хотя бы один проект"/> : null}
        </>}
      </Section> : null}
      <Section title="Авторизация">
        <Radio first label="Один общий вход или ключ" on={policy.auth === 'shared'} disabled={readonly} onPress={() => setDraft({...policy, auth: 'shared'})}/>
        <Radio label="Свой у каждого проекта" on={policy.auth === 'per-project'} disabled={readonly} onPress={() => setDraft({...policy, auth: 'per-project'})}/>
      </Section>
      {policy.auth === 'per-project' ? <Section note="Ключи и токены хранятся на сервере; здесь видны только маски.">
        {!per.length ? <Note text="Проектов нет"/> : per.map((project, index) => {
          const status = credentialStatus(credentials.get(project.path));
          return <HairRow key={project.path} first={index === 0} title={project.name} line={status.text} lineTone={status.tone} lines={2} chevron={!readonly} onPress={readonly ? undefined : () => setSheet({id: project.path, name: project.name, path: project.path})}/>;
        })}
      </Section> : null}
      {readonly ? <ReadOnlyLine/> : null}
    </> : null}
    <ProjectKeySheet project={sheet} server={server} link={link.offline} onClose={() => setSheet(null)} onChanged={next => {view.setData(() => next); invalidate('mcp');}} onOauth={target => {setSheet(null); setTimeout(() => setOauth(target), 260);}} confirm={confirm}/>
    <OAuthSheet target={oauth} onClose={() => setOauth(null)} onDone={() => {setOauth(null); void view.reload(); invalidate('mcp');}}/>
    {confirm.sheet}
  </SettingsPage>;
}

/** The sheet of one project's own sign-in: a header (or variable) and its value, OAuth for an address server, delete. */
function ProjectKeySheet({project, server, link, onClose, onChanged, onOauth, confirm}: {project: Project | null; server: McpServerInfo; link: boolean; onClose: () => void; onChanged: (view: McpPolicyView) => void; onOauth: (target: OAuthTarget) => void; confirm: ReturnType<typeof useConfirm>}) {
  const toast = useToast(), kind = credentialKind(server);
  const [name, setName] = useState(''), [value, setValue] = useState(''), [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const shown = useRef(project); if (project) shown.current = project;
  const current = project ?? shown.current;
  useSecureScreen(!!project);
  useEffect(() => {if (project) {setName(defaultKeyName(server)); setValue(''); setFailure('');}}, [project?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {const sub = AppState.addEventListener('change', next => {if (next !== 'active') setValue('');}); return () => sub.remove();}, []);
  if (!current) return null;
  const nameProblem = keyNameError(name), path = current.path!;
  const submit = async () => {
    setBusy(true); setFailure('');
    try {const view = await rpc('mcpPolicy.setProjectKeys', {ref: server.ref, projectPath: path, kind, values: {[name.trim()]: value}}); onChanged(view); toast.show('Сохранено', 'success'); onClose();}
    catch (error) {setFailure(roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error));} finally {setBusy(false);}
  };
  const clear = () => confirm.ask({title: `Удалить вход проекта «${current.name}»?`, text: 'Токен и ключи этого проекта будут стёрты на сервере.', confirm: 'Удалить вход', danger: true, onConfirm: () => void (async () => {
    try {onChanged(await rpc('mcpPolicy.clearProjectCredential', {ref: server.ref, projectPath: path})); toast.show('Вход удалён', 'success'); onClose();} catch (error) {toast.show(errorText(error), 'error');}
  })()});
  return <Sheet visible={!!project} onClose={onClose} title={current.name} subtitle={server.ref.name}>
    <View style={st.sheet}>
      <TextField label={kind === 'headers' ? 'Заголовок' : 'Переменная'} value={name} onChangeText={setName} autoCapitalize="none" autoCorrect={false} error={name ? nameProblem : undefined}/>
      <TextField label="Значение" value={value} onChangeText={setValue} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" hint={SECRET_NOTE}/>
      {failure ? <RedLine text={failure}/> : null}
      <Button title="Сохранить" size="lg" loading={busy} disabled={link || !!nameProblem || !value.trim()} onPress={() => void submit()}/>
      {server.transport === 'http' && server.ref.engine === 'claude' ? <ActionRow title="Войти через OAuth" disabled={link} onPress={() => onOauth({serverName: server.ref.name, projectPath: path, credential: {engine: server.ref.engine, origin: server.ref.origin, projectPath: path}, title: `Вход в «${server.ref.name}»`})}/> : null}
      <ActionRow danger title="Удалить вход" disabled={link} onPress={clear}/>
    </View>
  </Sheet>;
}

function Radio({label, on, onPress, first, disabled}: {label: string; on: boolean; onPress: () => void; first?: boolean; disabled?: boolean}) {
  return <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{selected: on, disabled}} disabled={disabled} onPress={onPress} style={[st.choice, !first && st.rule]}>
    <View style={[st.radio, on && st.radioOn]}>{on ? <View style={st.dot}/> : null}</View><Text style={st.choiceText}>{label}</Text>
  </Pressable>;
}
function Check({label, on, onPress, first, disabled}: {label: string; on: boolean; onPress: () => void; first?: boolean; disabled?: boolean}) {
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{checked: on, disabled}} disabled={disabled} onPress={onPress} style={[st.choice, !first && st.rule]}>
    <View style={[st.box, on && st.boxOn]}>{on ? <Icon name="check" size={16} color="#FFFFFF" strokeWidth={2.4}/> : null}</View><Text style={st.choiceText}>{label}</Text>
  </Pressable>;
}
const st = StyleSheet.create({
  choice: {flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingHorizontal: 16, paddingVertical: 8}, rule: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  choiceText: {flex: 1, fontSize: 16, lineHeight: 21, color: palette.ink},
  radio: {width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'}, radioOn: {borderColor: palette.accent}, dot: {width: 10, height: 10, borderRadius: 5, backgroundColor: palette.accent},
  box: {width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'}, boxOn: {backgroundColor: palette.accent, borderColor: palette.accent},
  search: {paddingHorizontal: 16, paddingVertical: 8}, sheet: {gap: 14, paddingBottom: 8},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
void callOptional; void policyLine;
