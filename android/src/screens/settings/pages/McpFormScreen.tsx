import React, {useEffect, useRef, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {Native, errorText, failureText, rpcPath} from '../../../native';
import {useNav} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {GLOBAL_ORIGIN, draftFromServer, draftsEqual, dropDraft, emptyDraft, loadDraft, mcpApi, parsePasted, saveDraft, validateDraft, type EnvRow, type McpDraft} from '../../../gora/settings/mcp';
import type {McpServerInfo} from '../../../gora/contracts';
import {write} from '../../../gora/settings/access';
import {ActionSheet, Button, LinkButton, Segmented, TextField, useToast} from '../../../ui';
import {SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';

const SECRET_NOTE = 'Хранится на сервере, телефону не отдаётся';
const DRAFT_KEY = 'new';

/**
 * C25 «Новый MCP-сервер» / «Изменить «name»»: one form, a word on the button, nothing asked twice. A draft of a new server comes
 * back without its secrets. In edit mode the old env values and the token are not on the phone: the names stay, a value is
 * «задан» until the owner replaces them; an unchanged secret is never sent.
 */
export function McpFormScreen({server, projectPath, projectName}: {server?: McpServerInfo; projectPath?: string; projectName?: string}) {
  const nav = useNav(), toast = useToast(), link = useLink(), {access} = useSettingsAccess();
  const mode: 'new' | 'edit' = server ? 'edit' : 'new';
  const initial = useRef<McpDraft>(server ? draftFromServer(server) : loadDraft(DRAFT_KEY) ?? emptyDraft(projectPath)).current;
  const [draft, setDraft] = useState<McpDraft>(initial);
  const [pasteOpen, setPasteOpen] = useState(false), [pasted, setPasted] = useState(''), [pasteError, setPasteError] = useState('');
  const [projectMenu, setProjectMenu] = useState(false), [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [touched, setTouched] = useState(false);
  const projects = useResource<Array<{id: string; name: string; path?: string}>>(rpcPath('projects.list', {}), {cache: false});
  const set = <K extends keyof McpDraft>(key: K, value: McpDraft[K]) => {setDraft(previous => ({...previous, [key]: value})); setFailure('');};
  const errors = validateDraft(draft, mode), valid = !Object.keys(errors).length;
  const changed = mode === 'new' ? draft.name.trim().length > 0 || draft.command.trim().length > 0 || draft.url.trim().length > 0 : !draftsEqual(draft, initial) || draft.envChanged;
  const can = access.canWrite('settings') && !link.offline;
  const guard = useGuard(write('settings'), mode === 'new' ? 'Новый MCP-сервер' : 'Изменить сервер', 'settings');
  // The draft of a new server is remembered (without secrets) and the secret fields are cleared when the app leaves the screen.
  useEffect(() => {if (mode === 'new') saveDraft(DRAFT_KEY, draft);}, [draft, mode]);
  useEffect(() => {
    Native.setSecureScreen(true);
    const sub = AppState.addEventListener('change', next => {if (next !== 'active') setDraft(previous => ({...previous, token: '', env: previous.env.map(row => ({...row, value: ''}))}));});
    return () => {Native.setSecureScreen(false); sub.remove();};
  }, []);

  const applyPaste = (text: string) => {
    setPasted(text);
    if (!text.trim()) {setPasteError(''); return;}
    const result = parsePasted(text);
    if (!result.ok) {setPasteError(result.error); return;}
    setPasteError(''); setDraft(previous => ({...previous, ...result.draft}));
    setPasteOpen(false); setPasted('');
  };
  const submit = async () => {
    setTouched(true);
    if (!valid || !changed || !can) return;
    setBusy(true); setFailure('');
    try {
      if (server) await mcpApi.update(server, draft); else await mcpApi.add(draft);
      invalidate('mcp'); dropDraft(DRAFT_KEY);
      toast.show(mode === 'new' ? 'Сервер добавлен' : 'Сохранено', 'success');
      if (server) nav.pop();
      else {
        nav.pop();
        // The new server opens (on «Нужен вход» the way in is one tap away). Required late: the server page itself opens this form.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const {McpServerScreen} = require('./McpServerScreen') as typeof import('./McpServerScreen');
        if (draft.engine === 'claude') setTimeout(() => nav.push(<McpServerScreen serverRef={{engine: draft.engine, origin: draft.scope === 'project' ? draft.projectPath : GLOBAL_ORIGIN, name: draft.name.trim()}}/>), 260);
      }
    } catch (error) {
      setFailure(roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : failureText(error) || errorText(error)); setBusy(false);
    }
  };
  const setEnv = (index: number, patch: Partial<EnvRow>) => {setDraft(previous => ({...previous, envChanged: true, env: previous.env.map((row, at) => at === index ? {...row, ...patch} : row)})); setFailure('');};
  const projectName2 = projects.data?.find(item => item.path === draft.projectPath)?.name ?? (draft.projectPath ? draft.projectPath.split('/').pop() : null) ?? projectName;
  const shown = (key: keyof typeof errors) => touched || (key === 'name' && draft.name.length > 0) ? errors[key] : undefined;
  if (guard) return guard;
  const footer = <View style={st.footer}>
    {failure ? <Text accessibilityRole="alert" style={st.fail}>{failure}</Text> : null}
    {link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    <Button title={mode === 'new' ? 'Добавить' : 'Сохранить'} size="lg" loading={busy} disabled={!can || !changed || (touched && !valid)} onPress={() => void submit()}/>
  </View>;
  return <SettingsPage title={mode === 'new' ? 'Новый MCP-сервер' : `Изменить «${server!.ref.name}»`} footer={footer}>
    <View style={st.form}>
      {mode === 'new' ? <View style={{gap: 6}}>
        <LinkButton title="Вставить из буфера" onPress={() => setPasteOpen(value => !value)}/>
        {pasteOpen ? <TextField label="Вставьте JSON сервера" hint="Удерживайте поле и выберите «Вставить»" value={pasted} onChangeText={applyPaste} multiline autoCorrect={false} autoCapitalize="none" error={pasteError || undefined} style={st.mono}/> : null}
      </View> : null}
      {mode === 'new' ? <View style={st.block}><Text style={st.label}>Для кого</Text><Segmented options={[{value: 'claude', label: 'Claude Code'}, {value: 'codex', label: 'Codex'}]} value={draft.engine} onChange={value => set('engine', value as 'claude' | 'codex')}/></View> : null}
      <TextField label="Название" value={draft.name} onChangeText={text => set('name', text)} autoCapitalize="none" autoCorrect={false} editable={mode === 'new' || draft.engine === 'claude'} error={shown('name')}/>
      <View style={st.block}><Text style={st.label}>Тип</Text><Segmented options={[{value: 'stdio', label: 'Команда'}, {value: 'http', label: 'Адрес'}]} value={draft.transport} onChange={value => set('transport', value as 'stdio' | 'http')}/></View>
      {draft.transport === 'stdio' ? <>
        <TextField label="Команда" value={draft.command} onChangeText={text => set('command', text)} autoCapitalize="none" autoCorrect={false} placeholder="npx" hint="Эта команда запустится на сервере" error={shown('command')} style={st.mono}/>
        <TextField label="Аргументы" value={draft.argsText} onChangeText={text => set('argsText', text)} multiline autoCapitalize="none" autoCorrect={false} hint="По одному в строке" error={shown('args')} style={st.mono}/>
        {draft.engine === 'codex' && mode === 'new' ? null : <View style={st.block}>
          <Text style={st.label}>Переменные</Text>
          {mode === 'edit' && !draft.envChanged && draft.env.length ? <View style={{gap: 6}}>
            {draft.env.map(row => <Text key={row.name} style={st.mono2}>{row.name} = задан</Text>)}
            <LinkButton title="Заменить все" onPress={() => set('envChanged', true)}/><Text style={st.hint}>{SECRET_NOTE}</Text>
          </View> : <>
            {draft.env.map((row, index) => <View key={index} style={st.envRow}>
              <View style={st.grow}><TextField value={row.name} onChangeText={text => setEnv(index, {name: text})} placeholder="ИМЯ" autoCapitalize="characters" autoCorrect={false} accessibilityLabel={`Имя переменной ${index + 1}`}/></View>
              <View style={st.grow}><TextField value={row.value} onChangeText={text => setEnv(index, {value: text})} placeholder="значение" secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" accessibilityLabel={`Значение переменной ${index + 1}`}/></View>
              <LinkButton title="Убрать" onPress={() => {setDraft(previous => ({...previous, envChanged: true, env: previous.env.filter((_, at) => at !== index)}));}}/>
            </View>)}
            <LinkButton title="Добавить переменную" onPress={() => {setDraft(previous => ({...previous, envChanged: true, env: [...previous.env, {name: '', value: ''}]}));}}/>
            {draft.env.length ? <Text style={st.hint}>{SECRET_NOTE}</Text> : null}
          </>}
        </View>}
      </> : <>
        <TextField label="Адрес" value={draft.url} onChangeText={text => set('url', text)} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…" error={shown('url')} style={st.mono}/>
        {draft.engine === 'claude' ? <View style={st.block}><Text style={st.label}>Авторизация</Text>
          <Segmented options={[{value: 'none', label: 'Нет'}, {value: 'oauth', label: 'OAuth'}, {value: 'bearer', label: 'Токен'}]} value={draft.authType} onChange={value => set('authType', value as McpDraft['authType'])}/></View> : null}
        {draft.engine === 'claude' && draft.authType === 'bearer' ? (mode === 'edit' && draft.tokenSet && !draft.token
          ? <View style={{gap: 4}}><Text style={st.mono2}>Токен задан</Text><LinkButton title="Заменить" onPress={() => set('tokenSet', false)}/></View>
          : <TextField label="Токен" value={draft.token} onChangeText={text => set('token', text)} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" hint={SECRET_NOTE} error={shown('token')}/>) : null}
      </>}
      {draft.engine === 'claude' && mode === 'new' ? <View style={st.block}><Text style={st.label}>Где работает</Text>
        <Segmented options={[{value: 'global', label: 'Для всех проектов'}, {value: 'project', label: 'Только проект…'}]} value={draft.scope} onChange={value => {set('scope', value as 'global' | 'project'); if (value === 'project' && !draft.projectPath) setProjectMenu(true);}}/>
        {draft.scope === 'project' ? <LinkButton title={projectName2 ? `Проект: ${projectName2}` : 'Выбрать проект'} onPress={() => setProjectMenu(true)}/> : null}
        {shown('project') ? <Text style={st.error}>{shown('project')}</Text> : null}
      </View> : null}
    </View>
    <ActionSheet visible={projectMenu} onClose={() => setProjectMenu(false)} title="Проект" actions={(projects.data ?? []).filter(item => item.path).map(item => ({label: item.name, selected: item.path === draft.projectPath, onPress: () => set('projectPath', item.path!)}))}/>
  </SettingsPage>;
}
const st = StyleSheet.create({
  form: {paddingHorizontal: 16, paddingTop: 12, gap: 16},
  block: {gap: 8}, label: {fontSize: 14, lineHeight: 19, fontWeight: '600', color: palette.text},
  hint: {fontSize: 13, lineHeight: 18, color: palette.muted}, error: {fontSize: 13, color: palette.danger},
  mono: {fontFamily: 'monospace', fontSize: 15}, mono2: {fontFamily: 'monospace', fontSize: 14, color: palette.ink},
  envRow: {flexDirection: 'column', gap: 4}, grow: {flex: 1, minWidth: 0},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  fail: {fontSize: 13, lineHeight: 18, color: palette.danger}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
