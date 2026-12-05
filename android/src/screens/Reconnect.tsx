import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Linking, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {bridge, errorText} from '../native';
import {retriesQuietly, retryDelay} from '../gora/reconnect';
import {BUTTONS, RETRY_VISIBLE_MS, reconnectCopy, reconnectKind, retryVisible} from '../gora/reconnect-view';
import {reconnect, unlockAndRestore, useSession, wasLockedHere} from '../gora/session';
import {useSecureScreen} from '../gora/secure-screen';
import type {EnrollmentInfo} from '../gora/contracts';
import {palette, space, type} from '../theme';
import {Button, HairRow, Sheet, useConfirm} from '../ui';
import {AiMarkTile} from '../components/AiMark';
import {PairingScreen} from './PairingScreen';

/**
 * D42 «Переподключение» and D43 «Блокировка»: one screen, the branch is decided by `reconnectView`. A saved connection that is not live
 * (cold start, a long background, a dropped tunnel, the owner's lock) connects at once, without a prompt while the device authorisation
 * is fresh, and shows buttons only when that fails. No link is retried quietly with a growing pause. Coming back to the app tries once
 * more by itself (also after a cancelled prompt). No coloured hero: the mark, a title, one line, buttons with words.
 */
export function Reconnect() {
  const session = useSession();
  const [failure, setFailure] = useState<string | null>(null), [busy, setBusy] = useState(false), [pairing, setPairing] = useState(false), [tries, setTries] = useState(0);
  const [others, setOthers] = useState<EnrollmentInfo[] | null>(null);
  const confirm = useConfirm();
  // «Повторить сейчас» pressed while an attempt is still running: the next attempt starts the moment this one ends (the wait between attempts is skipped).
  const again = useRef(false);
  const attempt = useCallback(async (prompt: boolean) => {
    setBusy(true); setFailure(null);
    const code = prompt ? await unlockAndRestore() : await reconnect();
    setBusy(false);
    if (code) {setFailure(code); if (retriesQuietly(code)) setTries(count => count + 1);} else setTries(0);
    if (again.current) {again.current = false; if (code) void attempt(false);}
  }, []);
  const tried = useRef(false);
  useEffect(() => {if (!tried.current) {tried.current = true; void attempt(false);}}, [attempt]);
  // Back in the app after the background: one automatic try (a cancelled prompt asks again only now, not on its own).
  // The screen mounts WHILE the app is in the background after a device lock (the session locked itself): that already counts as «away»,
  // otherwise the first `active` after the phone is unlocked is ignored and the owner is left on «Gora заблокирована» to tap.
  const away = useRef(AppState.currentState !== 'active'), live = useRef({busy, failure}); live.current = {busy, failure};
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') {away.current = true; return;}
      if (away.current && !live.current.busy) {away.current = false; void attempt(false);}
    });
    return () => sub.remove();
  }, [attempt]);
  // The `active` event can arrive while the first try (started under the keyguard, its timers frozen with the process) is still
  // unresolved: it is then skipped above, so retry as soon as that try ends and the app is in front.
  useEffect(() => {
    if (!busy && away.current && tried.current && AppState.currentState === 'active') {away.current = false; void attempt(false);}
  }, [busy, attempt]);
  // No network is not a lock: retry quietly with a growing delay, no prompt, no button to press.
  const offline = !busy && retriesQuietly(failure);
  useEffect(() => {if (!offline) return; const timer = setTimeout(() => void attempt(false), retryDelay(tries - 1)); return () => clearTimeout(timer);}, [offline, tries, attempt]);
  const problem = failure ?? session.problem;
  const working = busy || session.busy || session.restoring || session.phase === 'connecting';
  const lockedByUs = wasLockedHere();
  const kind = reconnectKind({working, problem, lockedByUs, tries});
  // The splash never hides «Повторить сейчас» for longer than RETRY_VISIBLE_MS: the timer restarts with each new «working» stretch; an outage (a failed try) shows it at once.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (kind !== 'working') {setWaited(false); return;}
    const timer = setTimeout(() => setWaited(true), RETRY_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [kind]);
  const copy = reconnectCopy(kind, {problem, tries, retryVisible: retryVisible(waited ? RETRY_VISIBLE_MS : 0, tries)}, errorText);
  // While Gora is locked or its connection is asked about, the window is hidden from recents and screenshots.
  useSecureScreen(kind === 'lock' || kind === 'confirm' || kind === 'keystore');
  async function forget(item?: EnrollmentInfo) {
    try {
      const list = item ? [item] : (await bridge.listEnrollments()).filter(entry => entry.active);
      for (const entry of list) await bridge.removeEnrollment(entry.id);
    } catch (error) {setFailure(errorCodeOf(error));}
  }
  const askForget = (item?: EnrollmentInfo) => {
    setOthers(null);
    confirm.ask({title: `Забыть подключение к «${item?.server || session.serverLabel || 'серверу'}»?`, text: 'Телефон перестанет пытаться подключиться.', confirm: 'Забыть подключение', danger: true, onConfirm: () => void forget(item)});
  };
  async function openOthers() {
    try {setOthers(await bridge.listEnrollments());} catch {setOthers([]);}
  }
  async function switchTo(item: EnrollmentInfo) {
    setOthers(null);
    try {await bridge.switchEnrollment(item.id);} catch (error) {setFailure(errorCodeOf(error)); return;}
    void attempt(false);
  }
  if (pairing) return <PairingScreen onBack={() => setPairing(false)}/>;
  const secure = session.deviceSecure !== false;
  const run = (action: 'unlock' | 'retry' | 'pair' | null) => {if (action === 'pair') setPairing(true); else if (action === 'retry') {if (live.current.busy) again.current = true; else void attempt(false);} else if (action === 'unlock') void attempt(true);};
  const label = (action: 'unlock' | 'retry' | 'pair') => action === 'unlock' ? (kind === 'lock' ? BUTTONS.unlockLock : BUTTONS.unlock) : action === 'retry' ? BUTTONS.retry : BUTTONS.pair;
  const manyConnections = session.enrollmentsCount > 1;
  return <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled" accessibilityLiveRegion="polite">
    {!secure ? <View style={s.secure}><Text style={s.secureText}>Сначала защитите телефон: задайте PIN, графический ключ или пароль.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Открыть настройки" hitSlop={8} onPress={() => void bridge.openSecuritySettings().catch(() => Linking.openSettings())}><Text style={s.link}>Открыть настройки</Text></Pressable></View> : null}
    <View style={s.center}>
      <AiMarkTile size={56} live={kind === 'working'}/>
      <Text accessibilityRole="header" style={s.title}>{copy.title}</Text>
      <Text numberOfLines={5} style={s.text}>{copy.text}</Text>
      {copy.note ? <Text style={s.note}>{copy.note}</Text> : null}
    </View>
    <View style={s.actions}>
      {copy.primary ? <Button title={label(copy.primary)} icon={copy.primary === 'pair' ? 'camera' : copy.primary === 'retry' ? 'refresh' : 'unlock'} size="lg" disabled={!secure && copy.primary === 'unlock'} onPress={() => run(copy.primary)}/> : null}
      {kind === 'offline' ? <Button title={BUTTONS.retry} icon="refresh" variant="secondary" onPress={() => run('retry')}/> : null}
      {copy.secondary ? <Button title={label(copy.secondary)} icon={copy.secondary === 'pair' ? 'camera' : 'refresh'} variant="secondary" onPress={() => run(copy.secondary)}/> : null}
      {copy.forget ? <Pressable accessibilityRole="button" accessibilityLabel={BUTTONS.forget} style={s.word} onPress={() => askForget()}><Text style={s.wordText}>{BUTTONS.forget}</Text></Pressable> : null}
      {manyConnections && kind !== 'working' ? <Pressable accessibilityRole="button" accessibilityLabel={BUTTONS.other} style={s.word} onPress={() => void openOthers()}><Text style={s.wordText}>{BUTTONS.other}</Text></Pressable> : null}
    </View>
    <Sheet visible={others !== null} onClose={() => setOthers(null)} title={BUTTONS.other}>
      {(others ?? []).map((item, index) => <HairRow key={item.id} first={index === 0} icon="server" title={item.server} line={item.active ? 'активно' : item.profile} lines={2}
        onPress={() => void switchTo(item)} trailing={<Pressable accessibilityRole="button" accessibilityLabel={`Забыть ${item.server}`} hitSlop={8} style={s.forgetHit} onPress={() => askForget(item)}><Text style={s.wordText}>Забыть</Text></Pressable>}/>)}
    </Sheet>
    {confirm.sheet}
  </ScrollView>;
}

const errorCodeOf = (error: unknown) => (error as {code?: string} | null)?.code ?? 'RPC_ERROR';

const s = StyleSheet.create({
  page: {flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xl, paddingVertical: space.xl, gap: space.xl},
  center: {alignItems: 'center', gap: 12},
  title: {fontFamily: 'serif', fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -.3, color: palette.ink, textAlign: 'center', marginTop: 8},
  text: {...type.body, fontSize: 15, lineHeight: 21, color: palette.muted, textAlign: 'center'},
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
  actions: {alignSelf: 'stretch', gap: 10},
  word: {minHeight: 48, alignItems: 'center', justifyContent: 'center'},
  wordText: {fontSize: 14, color: palette.muted},
  forgetHit: {minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center'},
  secure: {gap: 4, paddingBottom: space.md},
  secureText: {fontSize: 14, lineHeight: 20, color: palette.ink},
  link: {fontSize: 14, fontWeight: '600', color: palette.accent},
});
