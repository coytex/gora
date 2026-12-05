import React, {useEffect, useRef, useState} from 'react';
import {Animated, AppState, BackHandler, Linking, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {bridge, errorCode, errorText, Native} from '../native';
import {isReduced} from '../motion';
import {palette, space, type} from '../theme';
import {Button, IconButton, TextField} from '../ui';
import {AiMarkTile} from '../components/AiMark';
import {applySession, pairWithKey, scanAndPair, useSession} from '../gora/session';
import {markJustPaired} from '../gora/post-pair';
import {useSecureScreen} from '../gora/secure-screen';
import type {OwnerServerConfig, PendingEnrollmentKey} from '../gora/contracts';

/** After these the same QR is useless: the button says «Сканировать заново». */
export const RESCAN = ['PAIR_CODE_DECLINED', 'PAIR_LOCKED', 'UNAUTHORIZED', 'RATE_LIMITED', 'ENROLLMENT_IDENTITY_MISMATCH', 'INVALID_INPUT'];
type Phase = 'idle' | 'key' | 'connecting';
const phaseText: Record<Phase, string> = {idle: '', key: 'Создаём ключ телефона…', connecting: 'Подключаемся к серверу…'};
export const PAIRING_TEXT = {
  title: 'Подключите телефон к Gora',
  intro: 'Проекты, агенты, файлы и беседы работают на вашем сервере.',
  steps: ['1. На компьютере откройте Gora.', '2. Настройки → Сервер и устройства → «Подключить телефон».', '3. Наведите камеру на QR-код.'],
  once: 'QR одноразовый и действует 10 минут.',
  scan: 'Сканировать QR', rescan: 'Сканировать заново', other: 'Другой способ',
  notGora: 'Это не код Gora. Откройте «Подключить телефон» в Gora на компьютере.',
  secure: 'Сначала защитите телефон: задайте PIN, графический ключ или пароль.',
  camera: 'Разрешите камеру',
} as const;

/** The line under the button for a failure: a QR that is not Gora's has its own words, the camera asks for permission, the rest is `errorText`. */
export function pairingFailureText(code: string): string {
  if (code === 'INVALID_INPUT') return PAIRING_TEXT.notGora;
  if (code === 'PAIR_CAMERA_UNAVAILABLE') return PAIRING_TEXT.camera;
  return errorText(code);
}

/**
 * D41 «Сопряжение» (first connection, and «Подключить заново» from D42): the mark, a serif title, one phrase, three short steps in a list
 * without a card, one filled button «Сканировать QR» and the word «Другой способ». No coloured hero, no slogan. A failure is a red word
 * under the button, never a plate. «Другой способ» (D41-M) holds the pasted key and the manual form.
 */
export function PairingScreen({onBack}: {onBack?: () => void}) {
  const session = useSession();
  const [phase, setPhase] = useState<Phase>('idle'), [failure, setFailure] = useState<string | null>(null), [other, setOther] = useState(false);
  const busy = phase !== 'idle';
  // No tab shell here: Back from «Другой способ» returns to the first page; on the first page it goes back to the reconnect screen when it came from there.
  useEffect(() => {
    if (!other && !onBack) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {if (other) {setFailure(null); setOther(false); return true;} onBack?.(); return true;});
    return () => sub.remove();
  }, [other, onBack]);
  async function run(task: () => Promise<string | null>) {
    setFailure(null);
    const code = await task();
    setPhase('idle');
    if (code === null) markJustPaired();
    else if (code !== 'SCAN_CANCELLED' && code !== 'UNLOCK_CANCELLED') setFailure(code);
  }
  const scan = () => void run(() => scanAndPair(setPhase));
  if (other) return <OtherWay onBack={() => {setFailure(null); setOther(false);}} onFailure={setFailure} failure={failure}/>;
  const secure = session.deviceSecure !== false;
  return <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
    {onBack ? <View style={s.back}><IconButton name="arrow-left" label="Назад" onPress={onBack}/></View> : null}
    {!secure ? <View style={s.secure}>
      <Text style={s.secureText}>{PAIRING_TEXT.secure}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Открыть настройки" hitSlop={8} onPress={() => void bridge.openSecuritySettings().catch(() => Linking.openSettings())}><Text style={s.link}>Открыть настройки</Text></Pressable>
    </View> : null}
    <View style={s.center}>
      <AiMarkTile size={56} live={busy}/>
      <Text accessibilityRole="header" style={s.title}>{PAIRING_TEXT.title}</Text>
      <Text style={s.intro}>{PAIRING_TEXT.intro}</Text>
    </View>
    <View style={s.steps}>
      {PAIRING_TEXT.steps.map(step => <Text key={step} style={s.step}>{step}</Text>)}
      <Text style={s.once}>{PAIRING_TEXT.once}</Text>
    </View>
    <View style={s.actions}>
      <Button title={busy ? phaseText[phase] : failure && RESCAN.includes(failure) ? PAIRING_TEXT.rescan : PAIRING_TEXT.scan} icon="camera" size="lg" loading={busy} disabled={!secure} onPress={scan}/>
      {failure ? <View accessibilityRole="alert" style={s.failure}>
        <Text style={s.failureText}>{pairingFailureText(failure)}</Text>
        {failure === 'PAIR_CAMERA_UNAVAILABLE' ? <Pressable accessibilityRole="button" accessibilityLabel="Открыть настройки" hitSlop={8} onPress={() => void Linking.openSettings()}><Text style={s.link}>Открыть настройки</Text></Pressable> : null}
      </View> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={PAIRING_TEXT.other} disabled={busy} style={s.word} onPress={() => {setFailure(null); setOther(true);}}><Text style={s.link}>{PAIRING_TEXT.other}</Text></Pressable>
    </View>
  </ScrollView>;
}

/** D41-M «Другой способ»: the pasted access key, and the manual form for those who know what they do. */
function OtherWay({onBack, onFailure, failure}: {onBack: () => void; onFailure: (code: string | null) => void; failure: string | null}) {
  const session = useSession();
  const [key, setKey] = useState(''), [keyError, setKeyError] = useState(false), [busy, setBusy] = useState(false);
  // The pasted access key is a secret: it leaves the field when the app leaves the screen, and the window is hidden from recents.
  useSecureScreen();
  useEffect(() => {const sub = AppState.addEventListener('change', state => {if (state !== 'active') setKey('');}); return () => sub.remove();}, []);
  async function connect() {
    // The key stays in the field while the call runs: a network failure must not make the owner copy it again.
    const text = key; setKeyError(false); onFailure(null); setBusy(true);
    const code = await pairWithKey(text, () => {});
    setBusy(false);
    if (code === null) {setKey(''); markJustPaired();}
    else if (code === 'INVALID_INPUT') {setKey(''); setKeyError(true);}
    else if (code !== 'SCAN_CANCELLED' && code !== 'UNLOCK_CANCELLED') onFailure(code);
  }
  const secure = session.deviceSecure !== false;
  return <ScrollView contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
    <View style={s.formHead}><IconButton name="arrow-left" label="Назад" onPress={onBack}/><Text accessibilityRole="header" style={s.formTitle}>Другой способ</Text></View>
    <Text accessibilityRole="header" style={s.block}>Вставить ключ доступа</Text>
    <TextField label="Ключ доступа" value={key} onChangeText={value => {setKey(value); setKeyError(false);}} placeholder="gora-pair:…" autoCapitalize="none" autoCorrect={false} multiline
      error={keyError ? 'Ключ не распознан. Скопируйте строку «gora-pair:…» целиком.' : undefined} hint="Кнопка «Скопировать ключ» под QR на компьютере"/>
    <Button title="Подключить" icon="arrow-right" size="lg" loading={busy} disabled={!key.trim() || busy || !secure} onPress={() => void connect()}/>
    {failure ? <Text accessibilityRole="alert" style={s.failureText}>{pairingFailureText(failure)}</Text> : null}
    <Text accessibilityRole="header" style={[s.block, {marginTop: space.lg}]}>Вручную</Text>
    <ManualPairing/>
  </ScrollView>;
}

const HOST = /^[A-Za-z0-9.:-]{1,253}$/, USER = /^[A-Za-z0-9._-]{1,64}$/, FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;
/** The 1.x wizard in one form: phone key → server fields → one-time code. The only shake of the screen is on its «Подключить». */
function ManualPairing() {
  const wizard = useRef('m' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).current;
  const [pending, setPending] = useState<PendingEnrollmentKey | null>(null), [busy, setBusy] = useState(false), [failure, setFailure] = useState<string | null>(null), [copied, setCopied] = useState(false);
  const [form, setForm] = useState({host: '', port: '22', user: 'gora-tunnel', fingerprint: '', serverId: '', profileId: '', code: ''});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const shake = useRef(new Animated.Value(0)).current;
  const nudge = () => {
    if (isReduced()) return;
    Animated.sequence([6, -6, 4, -4, 0].map(to => Animated.timing(shake, {toValue: to, duration: 60, useNativeDriver: true}))).start();
  };
  const set = (field: keyof typeof form) => (value: string) => {setForm(previous => ({...previous, [field]: value})); setErrors(previous => ({...previous, [field]: ''}));};
  async function createKey() {setBusy(true); setFailure(null); try {setPending(await bridge.generatePhoneKey(wizard));} catch (error) {setFailure(errorCode(error));} finally {setBusy(false);}}
  async function enroll() {
    const port = Number(form.port);
    const problems: Record<string, string> = {};
    if (!HOST.test(form.host.trim())) problems.host = 'Адрес сервера: домен или IP';
    if (!Number.isInteger(port) || port < 1 || port > 65535) problems.port = 'Порт от 1 до 65535';
    if (!USER.test(form.user.trim())) problems.user = 'Латиница, цифры, точка, дефис';
    if (!FINGERPRINT.test(form.fingerprint.trim())) problems.fingerprint = 'Формат SHA256:… (43 символа)';
    if (!form.serverId.trim()) problems.serverId = 'Нужен Server ID';
    if (!form.profileId.trim()) problems.profileId = 'Нужен Profile ID';
    if (!form.code.trim()) problems.code = 'Введите одноразовый код';
    setErrors(problems);
    if (Object.keys(problems).length || !pending) {if (Object.keys(problems).length) nudge(); return;}
    const config: OwnerServerConfig = {host: form.host.trim(), port, user: form.user.trim(), fingerprint: form.fingerprint.trim(), serverId: form.serverId.trim(), profileId: form.profileId.trim()};
    const code = form.code.trim(); setForm(previous => ({...previous, code: ''}));
    setBusy(true); setFailure(null);
    try {
      if (!(await bridge.requestUnlock('Подтвердите подключение этого телефона к Gora'))) return;
      applySession(await bridge.enroll(config, code, wizard, pending.keyId));
      markJustPaired();
    } catch (error) {setFailure(errorCode(error)); nudge();} finally {setBusy(false);}
  }
  return <View style={s.manual}>
    <Text style={s.step2}>1. Ключ телефона</Text>
    {pending ? <View style={s.keyBox}>
      <Text style={s.keyText} selectable numberOfLines={4}>{pending.publicKey}</Text>
      <Button title={copied ? 'Скопировано' : 'Скопировать ключ'} icon={copied ? 'check' : 'copy'} variant="secondary" size="sm" onPress={() => void Native.copyText(pending.publicKey).then(() => {setCopied(true); setTimeout(() => setCopied(false), 1200);}).catch(() => {})}/>
      <Text style={s.hintText}>Передайте ключ владельцу сервера: он добавит его пользователю gora-tunnel и выдаст одноразовый код.</Text>
    </View> : <Button title="Создать ключ телефона" icon="key" variant="secondary" loading={busy && !pending} onPress={() => void createKey()}/>}
    <Text style={s.step2}>2. Сервер</Text>
    <TextField label="Адрес" value={form.host} onChangeText={set('host')} placeholder="example.com" autoCapitalize="none" autoCorrect={false} error={errors.host || undefined}/>
    <View style={s.pair}><View style={s.port}><TextField label="Порт" value={form.port} onChangeText={set('port')} keyboardType="number-pad" error={errors.port || undefined}/></View><View style={s.user}><TextField label="Пользователь" value={form.user} onChangeText={set('user')} autoCapitalize="none" autoCorrect={false} error={errors.user || undefined}/></View></View>
    <TextField label="Отпечаток ключа сервера" value={form.fingerprint} onChangeText={set('fingerprint')} placeholder="SHA256:…" autoCapitalize="none" autoCorrect={false} error={errors.fingerprint || undefined}/>
    <TextField label="Server ID" value={form.serverId} onChangeText={set('serverId')} autoCapitalize="none" autoCorrect={false} error={errors.serverId || undefined}/>
    <TextField label="Profile ID" value={form.profileId} onChangeText={set('profileId')} autoCapitalize="none" autoCorrect={false} error={errors.profileId || undefined}/>
    <Text style={s.step2}>3. Одноразовый код</Text>
    <TextField label="Код" value={form.code} onChangeText={set('code')} autoCapitalize="none" autoCorrect={false} error={errors.code || undefined}/>
    {failure ? <Text accessibilityRole="alert" style={s.failureText}>{pairingFailureText(failure)}</Text> : null}
    <Animated.View style={{transform: [{translateX: shake}]}}><Button title="Подключить" icon="arrow-right" size="lg" loading={busy && !!pending} disabled={!pending} onPress={() => void enroll()}/></Animated.View>
  </View>;
}

const s = StyleSheet.create({
  page: {flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xl, paddingVertical: space.xl, gap: space.xl},
  back: {position: 'absolute', top: 8, left: 8, zIndex: 2},
  secure: {gap: 4},
  secureText: {fontSize: 14, lineHeight: 20, color: palette.ink},
  center: {alignItems: 'center', gap: 12},
  title: {fontFamily: 'serif', fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -.3, color: palette.ink, textAlign: 'center', marginTop: 8},
  intro: {...type.body, fontSize: 15, lineHeight: 21, color: palette.muted, textAlign: 'center'},
  steps: {gap: 8},
  step: {...type.body, fontSize: 15, lineHeight: 21, color: palette.ink},
  once: {fontSize: 12, lineHeight: 17, color: palette.muted, marginTop: 4},
  actions: {gap: 12},
  failure: {gap: 6, alignItems: 'flex-start'},
  failureText: {fontSize: 14, lineHeight: 20, color: palette.danger},
  word: {minHeight: 48, alignItems: 'center', justifyContent: 'center'},
  link: {fontSize: 14, fontWeight: '600', color: palette.accent},
  form: {padding: space.lg, paddingBottom: 36, gap: 12},
  formHead: {flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: -8},
  formTitle: {fontSize: 20, fontWeight: '700', color: palette.ink, flexShrink: 1},
  block: {fontSize: 16, fontWeight: '600', color: palette.ink, marginTop: 4},
  manual: {gap: 12},
  step2: {fontSize: 14, fontWeight: '600', color: palette.muted, marginTop: 4},
  keyBox: {gap: 10, paddingVertical: 4},
  keyText: {fontFamily: 'monospace', fontSize: 12, color: palette.ink},
  hintText: {fontSize: 12.5, lineHeight: 18, color: palette.muted},
  pair: {flexDirection: 'row', gap: 10}, port: {flex: 1}, user: {flex: 2},
});
