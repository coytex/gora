import React, {useEffect, useState} from 'react';
import {AppState, Linking, PixelRatio, StyleSheet, Text, View} from 'react-native';
import {Animated} from 'react-native';
import {Native} from '../../../native';
import {palette} from '../../../theme';
import {useSecureScreen} from '../../../gora/secure-screen';
import {authLink, codeGroups, failureLine, loginTargets, tailLines, type LoginTarget} from '../../../gora/settings/login';
import {useLoginSession} from '../../../gora/settings/use-login';
import type {LoginSessionView} from '../../../gora/contracts';
import {Button, LinkButton, Sheet, TextField, useToast} from '../../../ui';
import {Mono, Muted, PopCheck, RedLine, useShake} from '../parts';
import {NEEDS_LINK, useLink} from '../kit';

/**
 * C16 «Вход»: the sign-in (or install) of a provider on the server, led to the end on the phone: open the link, see the code, bring a
 * code back. Closing the sheet leaves the session alive on the server («Идёт вход… Продолжить» on the provider's page); «Отмена» ends it.
 * While it is open the window is hidden from screenshots; the field for the code of the browser is cleared when the app leaves.
 */
export function LoginSheet({target, resume, onClose, onDone}: {target: LoginTarget | null; resume?: LoginSessionView | null; onClose: () => void; onDone: (target: LoginTarget) => void}) {
  const toast = useToast(), link = useLink();
  const shown = useLast(target);
  const login = useLoginSession(target, resume ?? null, current => {toast.show(current.successText, 'success'); onDone(current);});
  const [code, setCode] = useState(''), [showOutput, setShowOutput] = useState(false), [refused, setRefused] = useState('');
  const shake = useShake(login.rejected);
  useSecureScreen(!!target);
  useEffect(() => {
    if (!target) return;
    const sub = AppState.addEventListener('change', next => {if (next !== 'active') setCode('');});
    return () => sub.remove();
  }, [target]);
  useEffect(() => {if (!target) {setCode(''); setShowOutput(false); setRefused('');}}, [target]);
  if (!shown) return null;
  const session = login.session, auth = authLink(session?.urls), install = shown.kind === 'install';
  const wantsCode = !!session && session.state === 'running' && !session.deviceCode && /claude/i.test(`${session.kind} ${session.providerKey}`);
  const open = () => {if (auth) void Linking.openURL(auth.url).catch(() => toast.show('Не удалось открыть браузер', 'error'));};
  const send = async () => {
    setRefused('');
    const ok = await login.sendCode(code);
    if (ok) setCode(''); else setRefused('Код не подошёл. Проверьте его и попробуйте снова');
  };
  const cancel = async () => {await login.cancel(); onClose();};
  const output = tailLines(session?.output);
  const large = PixelRatio.getFontScale() >= 1.3;
  const body = login.phase === 'success' ? <PopCheck text={shown.successText}/>
    : login.phase === 'error' ? <View style={st.stack}>
      <RedLine text={login.error ? login.error.split('\n')[0].slice(0, 240) : failureLine(session)}/>
      <View style={[st.buttons, large && st.column]}><Button title="Попробовать снова" onPress={login.retry}/><Button title="Закрыть" variant="secondary" onPress={onClose}/></View>
    </View>
    : link.offline || login.phase === 'offline' ? <Muted text={NEEDS_LINK}/>
    : login.phase === 'starting' || !session ? <Muted text={install ? 'Запускаем установку…' : 'Запускаем вход…'}/>
    : <View style={st.stack}>
      {auth ? <View style={st.step}><Button title="Открыть страницу входа" size="lg" onPress={open}/><Muted text={`Откроется ${auth.host}`}/></View>
        : !install && !session.deviceCode ? <Muted text="Ждём ссылку для входа…"/> : null}
      {session.deviceCode ? <View style={st.step}>
        <View accessibilityLabel={`Код: ${session.deviceCode}`} style={st.codeBox}>{codeGroups(session.deviceCode).map((group, index) => <Mono key={index} size={28} strong>{group}</Mono>)}</View>
        <LinkButton title="Скопировать код" onPress={() => void Native.copyText(session.deviceCode!).then(() => toast.show('Скопировано', 'success')).catch(() => {})}/>
        <Muted text="Введите этот код на открывшейся странице"/>
      </View> : null}
      {install ? <Muted text="Идёт установка на сервере. Это может занять пару минут."/> : null}
      {wantsCode ? <Animated.View style={[st.step, {transform: [{translateX: shake}]}]}>
        <TextField label="Код из браузера" value={code} onChangeText={text => {setCode(text); setRefused('');}} autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" secureTextEntry error={refused || undefined}/>
        <Button title="Отправить" loading={login.sending} disabled={!code.trim()} onPress={() => void send()}/>
      </Animated.View> : null}
      {output ? <View style={st.step}>
        <LinkButton title={showOutput ? 'Скрыть вывод' : 'Показать вывод'} onPress={() => setShowOutput(value => !value)}/>
        {showOutput ? <Mono size={12}>{output}</Mono> : null}
      </View> : null}
      <LinkButton title="Отмена" onPress={() => void cancel()}/>
    </View>;
  return <Sheet visible={!!target} onClose={onClose} title={shown.title}>{body}</Sheet>;
}
function useLast<T>(value: T | null): T | null {const ref = React.useRef<T | null>(null); if (value) ref.current = value; return value ?? ref.current;}
export {loginTargets};
const st = StyleSheet.create({
  stack: {gap: 16, paddingBottom: 8}, step: {gap: 8, alignItems: 'flex-start'},
  codeBox: {flexDirection: 'row', flexWrap: 'wrap', paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line, alignSelf: 'stretch'},
  buttons: {flexDirection: 'row', gap: 8}, column: {flexDirection: 'column'},
});
void Text;
