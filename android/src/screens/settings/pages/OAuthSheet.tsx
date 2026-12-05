import React, {useEffect, useRef, useState} from 'react';
import {AppState, Linking, PixelRatio, StyleSheet, View} from 'react-native';
import {Native} from '../../../native';
import {useSecureScreen} from '../../../gora/secure-screen';
import {McpOAuthRun, NOT_A_RETURN, type OAuthInput, type OAuthSnapshot} from '../../../gora/settings/oauth';
import {realOAuthDeps} from '../../../gora/settings/oauth-deps';
import {Button, LinkButton, Sheet, TextField, useToast} from '../../../ui';
import {Muted, PopCheck, RedLine} from '../parts';
import {NEEDS_LINK, useLink} from '../kit';

export type OAuthTarget = OAuthInput & {title: string};
const IDLE: OAuthSnapshot = {phase: 'preparing', error: '', host: null, listening: false, portBusy: false};

/**
 * C28 «Вход OAuth для MCP»: open the page of the server's sign-in, wait for the browser to come back. With the loopback receiver (N2)
 * the return is caught by the app; if the port is taken, or the app is older, «Вставить адрес возврата» takes the address from the
 * browser's bar. The receiver lives only while this sheet is open.
 */
export function OAuthSheet({target, onClose, onDone}: {target: OAuthTarget | null; onClose: () => void; onDone: () => void}) {
  const toast = useToast(), link = useLink();
  const [snap, setSnap] = useState<OAuthSnapshot>(IDLE), [pasteOpen, setPasteOpen] = useState(false), [pasted, setPasted] = useState(''), [pasteError, setPasteError] = useState('');
  const run = useRef<McpOAuthRun | null>(null), generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  useSecureScreen(!!target);
  useEffect(() => {
    if (!target || link.offline) return;
    const mine = ++generation.current;
    setSnap(IDLE); setPasted(''); setPasteError(''); setPasteOpen(false);
    const current = new McpOAuthRun(realOAuthDeps(), {serverName: target.serverName, projectPath: target.projectPath, credential: target.credential}, next => {
      if (generation.current !== mine) return;
      setSnap(next);
      if (next.phase === 'success') setTimeout(() => {if (generation.current === mine) {toast.show('Вход выполнен', 'success'); onDone();}}, 1200);
    });
    run.current = current;
    void current.start();
    return () => {generation.current++; current.cancel(); run.current = null;};
  }, [target?.serverName, target?.projectPath, attempt, link.offline]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!target) return;
    const sub = AppState.addEventListener('change', next => {if (next !== 'active') {setPasted(''); setPasteError('');}});
    return () => sub.remove();
  }, [target]);
  const shown = useRef(target); if (target) shown.current = target;
  const current = target ?? shown.current;
  if (!current) return null;
  const large = PixelRatio.getFontScale() >= 1.3;
  const paste = async (text: string) => {
    setPasted(text);
    if (!text.trim()) {setPasteError(''); return;}
    const message = await run.current?.submitPasted(text);
    setPasteError(message ?? ''); if (message === null) setPasted('');
  };
  const failed = snap.phase === 'error';
  const body = link.offline ? <Muted text={NEEDS_LINK}/>
    : snap.phase === 'success' ? <PopCheck text="Вход выполнен"/>
    : failed ? <View style={st.stack}><RedLine text={snap.error}/>
      <View style={[st.row, large && st.column]}><Button title="Попробовать снова" onPress={() => setAttempt(value => value + 1)}/><Button title="Закрыть" variant="secondary" onPress={onClose}/></View></View>
    : snap.phase === 'preparing' ? <Muted text="Готовим вход…"/>
    : <View style={st.stack}>
      <View style={st.step}><Button title="Открыть страницу входа" size="lg" onPress={() => {void reopen();}}/>{snap.host ? <Muted text={`Откроется ${snap.host}`}/> : null}</View>
      <Muted text="Ждём подтверждения в браузере…"/>
      {snap.portBusy ? <RedLine text="Порт 21321 занят другим приложением. Используйте вставку адреса возврата ниже"/> : null}
      <View style={st.step}>
        <LinkButton title="Вставить адрес возврата" onPress={() => setPasteOpen(value => !value)}/>
        {pasteOpen ? <View style={st.field}><TextField label="Адрес из адресной строки браузера" hint="После входа браузер покажет ошибку страницы: скопируйте её адрес, он начинается с http://127.0.0.1:21321/callback. Удерживайте поле и выберите «Вставить»" value={pasted} onChangeText={text => void paste(text)} multiline autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" secureTextEntry={false} error={pasteError || undefined}/></View> : null}
      </View>
      <LinkButton title="Отмена" onPress={onClose}/>
    </View>;
  async function reopen() {
    try {const url = run.current?.openUrl; if (url) await Linking.openURL(url);} catch {toast.show('Не удалось открыть браузер', 'error');}
  }
  return <Sheet visible={!!target} onClose={onClose} title={current.title}>{body}</Sheet>;
}
export {NOT_A_RETURN, Native};
const st = StyleSheet.create({stack: {gap: 16, paddingBottom: 8}, step: {gap: 8, alignItems: 'flex-start'}, row: {flexDirection: 'row', gap: 8}, column: {flexDirection: 'column'}, field: {alignSelf: 'stretch'}});
