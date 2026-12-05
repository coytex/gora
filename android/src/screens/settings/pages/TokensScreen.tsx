import React, {useEffect, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {Native, errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import type {AgentTokenRecord} from '../../../gora/contracts';
import {isOwner, read} from '../../../gora/settings/access';
import {TOKENS_NOTE, TOKEN_DEFAULT_SCOPES, TOKEN_ONCE, TOKEN_REVOKE_TEXT, TOKEN_SCOPES, TOKEN_STATE_WORDS, TOKEN_TERMS, scopeTitle, tokenCreateBody, tokenFacts, tokenLine, tokenRevokeTitle, tokenState} from '../../../gora/settings/devices';
import {rpc} from '../../../gora/settings/rpc';
import {useSecureScreen} from '../../../gora/secure-screen';
import {palette} from '../../../theme';
import {Button, HairRow, Icon, ResourceView, Segmented, Sheet, TextField, useConfirm, useToast} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {InfoRow, Note, NEEDS_LINK, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess} from '../kit';

/**
 * C09 «Токены агентов»: the tokens with their rights and last use; an owner makes a token (the sheet shows it once, with a button to
 * copy it and FLAG_SECURE on) and revokes one (a dialog, it is irreversible). Any other role reads the list.
 */
export function TokensScreen() {
  const active = useScreenActive(), link = useLink(), toast = useToast(), confirm = useConfirm(), {can} = useSettingsAccess();
  const readable = can(read('devices'));
  const tokens = useResource<AgentTokenRecord[]>(readable ? rpcPath('runtime.agentTokens.list', {}) : null, {active, topics: ['devices']});
  const [creating, setCreating] = useState(false), [shown, setShown] = useState<AgentTokenRecord | null>(null);
  const guard = useGuard(read('devices'), 'Токены агентов', 'devices');
  if (guard) return guard;
  const owner = isOwner(), canWrite = owner && !link.offline;
  const revoke = (token: AgentTokenRecord) => confirm.ask({title: tokenRevokeTitle(token), text: TOKEN_REVOKE_TEXT, confirm: 'Отозвать токен', danger: true, onConfirm: () => void (async () => {
    try {await rpc('runtime.agentTokens.revoke', {tokenId: token.id}); invalidate('devices', 'summary'); setShown(null); toast.show('Токен отозван', 'success');}
    catch (failure) {toast.show(errorText(failure), 'error');}
  })()});
  return <SettingsPage title="Токены агентов" onRefresh={() => void tokens.reload()} refreshing={tokens.refreshing}
    footer={owner ? <View style={st.footer}><Button title="Создать токен" icon="plus" size="lg" disabled={!canWrite} onPress={() => setCreating(true)}/>{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}</View> : undefined}>
    <Text style={st.note}>{TOKENS_NOTE}</Text>
    <ResourceView res={tokens} what="токены" section="Токены агентов" skeleton={<ListSkeleton count={3} rowHeight={60}/>}
      empty={{icon: 'key', title: 'Токенов нет', hint: 'Токен нужен, когда другой агент или скрипт должен управлять Gora.'}}>
      {list => <Section>{list.map((token, index) => {
        const state = tokenState(token), word = TOKEN_STATE_WORDS[state];
        return <HairRow key={token.id} first={index === 0} icon="key" title={token.name} line={tokenLine(token)} lines={2} lineLines={3} value={word || undefined} chevron onPress={() => setShown(token)} label={`${token.name}. ${tokenLine(token)}${word ? `. ${word}` : ''}`}/>;
      })}</Section>}
    </ResourceView>
    {!owner ? <ReadOnlyLine/> : null}
    <CreateSheet visible={creating} onClose={() => setCreating(false)}/>
    <TokenSheet token={shown} onClose={() => setShown(null)} onRevoke={owner ? revoke : undefined} offline={link.offline}/>
    {confirm.sheet}
  </SettingsPage>;
}

/** «Новый токен»: name, rights, term; after «Создать токен» the same sheet shows the token once. */
function CreateSheet({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const toast = useToast();
  const [name, setName] = useState(''), [scopes, setScopes] = useState<string[]>(TOKEN_DEFAULT_SCOPES), [term, setTerm] = useState('90');
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [token, setToken] = useState<string | null>(null), [copied, setCopied] = useState(false);
  useSecureScreen(visible && token !== null);
  useEffect(() => {if (!visible) {setName(''); setScopes(TOKEN_DEFAULT_SCOPES); setTerm('90'); setBusy(false); setError(null); setToken(null); setCopied(false);}}, [visible]);
  // A secret leaves the screen with the app (§0.5).
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') {setToken(null); setCopied(false);}});
    return () => sub.remove();
  }, []);
  const toggle = (scope: string) => setScopes(list => list.includes(scope) ? list.filter(item => item !== scope) : [...list, scope]);
  const create = async () => {
    setBusy(true); setError(null);
    try {
      const made = await rpc('runtime.agentTokens.create', tokenCreateBody(name, scopes, TOKEN_TERMS.find(item => item.value === term)?.days ?? null));
      invalidate('devices', 'summary');
      setToken(made.token);
    } catch (failure) {setError(errorText(failure));}
    setBusy(false);
  };
  const copy = () => {void Native.copyText(token ?? '').then(() => {setCopied(true); toast.show('Скопировано', 'success');}).catch(failure => toast.show(errorText(failure), 'error'));};
  if (token !== null) return <Sheet visible={visible} onClose={onClose} title="Токен создан" footer={<View style={st.stack}>
    <Button title={copied ? 'Скопировано' : 'Скопировать токен'} icon={copied ? 'check' : 'copy'} size="lg" onPress={copy}/>
    <Button title="Готово" variant="secondary" size="lg" onPress={onClose}/>
  </View>}>
    <View style={st.sheetBody}>
      <Text selectable={false} style={st.mono}>{token}</Text>
      <Text style={st.muted}>{TOKEN_ONCE}</Text>
    </View>
  </Sheet>;
  return <Sheet visible={visible} onClose={onClose} title="Новый токен" footer={<Button title="Создать токен" size="lg" loading={busy} disabled={!name.trim() || !scopes.length || busy} onPress={() => void create()}/>}>
    <View style={st.sheetBody}>
      <TextField label="Название" value={name} onChangeText={setName} maxLength={120} placeholder="Например, ci" autoCapitalize="none"/>
      <View>{TOKEN_SCOPES.map((item, index) => {
        const on = scopes.includes(item.scope);
        return <HairRow key={item.scope} first={index === 0} title={item.title} line={item.line} lines={2} lineLines={3} onPress={() => toggle(item.scope)} label={`${item.title}. ${on ? 'Включено' : 'Выключено'}`}
          trailing={<View style={[st.box, on && st.boxOn]}>{on ? <Icon name="check" size={16} color={palette.onAccent}/> : null}</View>}/>;
      })}</View>
      <Segmented options={TOKEN_TERMS.map(item => ({value: item.value, label: item.label}))} value={term} onChange={setTerm}/>
      {error ? <Text style={st.error}>{error}</Text> : null}
    </View>
  </Sheet>;
}

/** The sheet of a token: its rights as a list, its dates, «Отозвать токен» for an owner while the token is alive. */
function TokenSheet({token, onClose, onRevoke, offline}: {token: AgentTokenRecord | null; onClose: () => void; onRevoke?: (token: AgentTokenRecord) => void; offline: boolean}) {
  const [last, setLast] = useState<AgentTokenRecord | null>(null);
  useEffect(() => {if (token) setLast(token);}, [token]);
  const shown = token ?? last;
  const alive = !!shown && tokenState(shown) === 'active';
  return <Sheet visible={!!token} onClose={onClose} title={shown?.name ?? ''} subtitle={shown ? TOKEN_STATE_WORDS[tokenState(shown)] || undefined : undefined}
    footer={shown && alive && onRevoke ? <View style={st.stack}><Button title="Отозвать токен" variant="danger" size="lg" disabled={offline} onPress={() => onRevoke(shown)}/>{offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}</View> : undefined}>
    {shown ? <View style={st.sheetBody}>
      <Section title="Права">{shown.scopes.length ? shown.scopes.map((scope, index) => <InfoRow key={scope} first={index === 0} title={scopeTitle(scope) ?? scope}/>) : <Note text="Права не заданы"/>}</Section>
      <Section>{tokenFacts(shown).map((fact, index) => <InfoRow key={fact.title} first={index === 0} title={fact.title} value={fact.value}/>)}</Section>
    </View> : null}
  </Sheet>;
}
const st = StyleSheet.create({
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8},
  footer: {paddingHorizontal: 16, paddingVertical: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  footNote: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
  sheetBody: {paddingBottom: 8, gap: 12},
  stack: {gap: 8},
  mono: {fontFamily: 'monospace', fontSize: 14, lineHeight: 20, color: palette.ink, paddingHorizontal: 16},
  muted: {fontSize: 13.5, lineHeight: 18, color: palette.muted, paddingHorizontal: 16},
  error: {fontSize: 14, lineHeight: 19, color: palette.danger, paddingHorizontal: 16},
  box: {width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'},
  boxOn: {backgroundColor: palette.accent, borderColor: palette.accent},
});
