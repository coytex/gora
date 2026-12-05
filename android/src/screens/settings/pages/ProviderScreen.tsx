import React, {useEffect, useState} from 'react';
import {AppState, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {Native, errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import type {ClaudeAccount, ProviderOverview, ProviderStatus} from '../../../gora/contracts';
import {PROVIDER_TITLES, SECRET_NOTE, keyOk, providerRows, type ProviderKey} from '../../../gora/settings/providers';
import {rpc} from '../../../gora/settings/rpc';
import {ActionSheet, Button, ErrorState, LoadingState, Sheet, TextField, useConfirm, useToast} from '../../../ui';
import {ActionRow, InfoRow, Note, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK, ReadOnlyLine} from '../kit';
import {read} from '../../../gora/settings/access';
import {installTarget, loginForProvider, loginTargets, resumable, type LoginTarget} from '../../../gora/settings/login';
import type {LoginSessionView} from '../../../gora/contracts';
import {LoginSheet} from './LoginSheet';

type KeyField = {name: 'apiKey' | 'token'; label: string; secret: true} | {name: 'model' | 'baseUrl'; label: string; secret?: false; hint?: string; required?: boolean};
type KeyForm = {title: string; fields: KeyField[]; initial?: Record<string, string>; /** a key is already stored: «Задан» + «Заменить» */ stored: boolean; save: (values: Record<string, string>) => Promise<unknown>; remove?: () => Promise<unknown>; warning?: string; saveLabel?: string};

/**
 * A form with one secret (area spec C §0.5): the value is written to the server and never read back — a stored key shows «Задан»
 * and «Заменить»; the screen is hidden from screenshots while it is open; the field is cleared when the app goes to the background.
 */
function KeySheet({form, onClose}: {form: KeyForm | null; onClose: () => void}) {
  const toast = useToast(), confirm = useConfirm();
  const [values, setValues] = useState<Record<string, string>>({}), [replacing, setReplacing] = useState(false), [busy, setBusy] = useState(false);
  const shown = useLast(form);
  useEffect(() => {if (form) {setValues(form.initial ?? {}); setReplacing(!form.stored); setBusy(false);}}, [form]);
  useEffect(() => {
    if (!form) return;
    Native.setSecureScreen(true);
    const sub = AppState.addEventListener('change', next => {if (next !== 'active') setValues(previous => ({...previous, apiKey: '', token: ''}));});
    return () => {Native.setSecureScreen(false); sub.remove();};
  }, [form]);
  if (!shown) return null;
  const secret = shown.fields.find(field => field.secret);
  const needsSecret = !!secret && replacing;
  const valid = shown.fields.every(field => field.secret ? !needsSecret || keyOk(values[field.name] ?? '', 3) : !field.required || (values[field.name] ?? '').trim().length > 0);
  const submit = async () => {
    setBusy(true);
    try {await shown.save(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]).filter(([key, value]) => value || (key !== 'apiKey' && key !== 'token')))); invalidate('providers'); toast.show('Сохранено', 'success'); onClose();}
    catch (failure) {toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error'); setBusy(false);}
  };
  const erase = () => confirm.ask({title: `Удалить ключ?`, text: 'Провайдер перестанет работать, пока вы не зададите ключ снова.', confirm: 'Удалить ключ', danger: true, onConfirm: () => void (async () => {
    setBusy(true);
    try {await shown.remove?.(); invalidate('providers'); toast.show('Ключ удалён', 'success'); onClose();}
    catch (failure) {toast.show(errorText(failure), 'error'); setBusy(false);}
  })()});
  return <>
    <Sheet visible={!!form} onClose={onClose} title={shown.title} footer={<View style={{gap: 8}}>
      <Button title={shown.saveLabel ?? 'Сохранить'} size="lg" loading={busy} disabled={!valid} onPress={() => void submit()}/>
      {shown.stored && shown.remove ? <Button title="Удалить ключ" variant="ghost" onPress={erase} disabled={busy}/> : null}
    </View>}>
      {shown.warning ? <Note text={shown.warning}/> : null}
      {shown.fields.map(field => field.secret
        ? (replacing ? <TextField key={field.name} label={field.label} value={values[field.name] ?? ''} onChangeText={text => setValues(previous => ({...previous, [field.name]: text}))} secureTextEntry autoCorrect={false} autoCapitalize="none" autoComplete="off" importantForAutofill="no" hint={SECRET_NOTE}/>
          : <InfoRow key={field.name} title={field.label} value="Задан" onPress={() => setReplacing(true)} line="Нажмите, чтобы заменить"/>)
        : <TextField key={field.name} label={field.label} value={values[field.name] ?? ''} onChangeText={text => setValues(previous => ({...previous, [field.name]: text}))} autoCorrect={false} autoCapitalize="none" hint={(field as {hint?: string}).hint}/>)}
    </Sheet>
    {confirm.sheet}
  </>;
}
function useLast<T>(value: T | null): T | null {const ref = React.useRef<T | null>(null); if (value) ref.current = value; return value ?? ref.current;}

/** C15 «Провайдер»: sign out, replace the key, switch the account, check. Signing in (code on the phone) arrives with its own sheet. */
export function ProviderScreen({provider}: {provider: ProviderKey}) {
  const active = useScreenActive(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const overview = useResource<ProviderOverview>(rpcPath('providerConnect.overview', {}), {active, cache: false, topics: ['providers']});
  const status = useResource<ProviderStatus>(rpcPath('providers.status', {}), {active, cache: false, topics: ['providers']});
  const accounts = useResource<ClaudeAccount[]>(provider === 'claude' ? rpcPath('providerConnect.listClaudeAccounts', {}) : null, {active, cache: false, topics: ['providers']});
  const current = useResource<ClaudeAccount | null>(provider === 'claude' ? rpcPath('providerConnect.activeClaudeAccount', {}) : null, {active, cache: false, topics: ['providers']});
  const [form, setForm] = useState<KeyForm | null>(null), [menu, setMenu] = useState<ClaudeAccount | null>(null), [rename, setRename] = useState<ClaudeAccount | null>(null), [name, setName] = useState('');
  const [checking, setChecking] = useState(false), [checked, setChecked] = useState('');
  const [login, setLogin] = useState<LoginTarget | null>(null), [resume, setResume] = useState<LoginSessionView | null>(null);
  const latest = useResource<LoginSessionView | null>(rpcPath('providerConnect.latestSession', {providerKey: provider}), {active: active && !login, cache: false});
  const catalog = useResource<{providers: Array<{id: string; models: unknown[]}>}>(rpcPath('models.catalog', {}), {active, cache: false});
  const guard = useGuard(read('settings'), PROVIDER_TITLES[provider], 'settings');
  const can = access.canWrite('settings') && !link.offline, ov = overview.forbidden ? null : overview.data;
  const row = providerRows(ov, status.data).find(item => item.key === provider);
  const title = PROVIDER_TITLES[provider];
  const act = async (run: () => Promise<unknown>, done: string) => {
    try {await run(); invalidate('providers'); toast.show(done, 'success');}
    catch (failure) {toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error');}
  };
  const check = async () => {
    setChecking(true); setChecked('');
    try {await rpc('providerConnect.refresh', {}); invalidate('providers'); setChecked('Проверено только что');}
    catch (failure) {setChecked(errorText(failure));}
    finally {setChecking(false);}
  };
  const signOut = (what: string, run: () => Promise<unknown>) => confirm.ask({title: `Выйти из ${what}?`, text: 'Сессия на сервере закончится, потребуется войти снова.', confirm: 'Выйти', danger: true, onConfirm: () => void act(run, `Вы вышли из ${what}`)});
  const loading = !row && (overview.loading || status.loading);
  const sharedSlot = ov?.sharedCustomModelSlot ?? null;
  if (guard) return guard;
  const running = resumable(latest.data) ? latest.data! : null;
  const startLogin = (target: LoginTarget, existing: LoginSessionView | null = null) => {setResume(existing); setLogin(target);};
  const loginDone = () => {setLogin(null); setResume(null); invalidate('providers'); void overview.reload(); void status.reload(); void accounts.reload(); void latest.reload();};
  const loginActions: Array<{title: string; target: LoginTarget}> = !can ? [] : provider === 'claude' ? [{title: 'Войти в аккаунт Claude', target: loginTargets.claude()}]
    : provider === 'codex' ? [{title: 'Вход через ChatGPT', target: loginTargets.codex()}]
    : provider === 'kimi' ? (ov && !ov.kimi.installed ? [installTarget('kimi', ov)].flatMap(target => target ? [{title: 'Установить на сервер', target}] : []) : [{title: 'Войти в Kimi', target: loginTargets.kimi()}])
    : provider === 'cursor' ? (ov && !ov.cursor.cliInstalled ? [installTarget('cursor', ov)].flatMap(target => target ? [{title: 'Установить на сервер', target}] : []) : []) : [];
  const manual = provider === 'kimi' && ov && !ov.kimi.installed && !installTarget('kimi', ov) ? ov.kimi.manualInstall : provider === 'cursor' && ov && !ov.cursor.cliInstalled && !installTarget('cursor', ov) ? ov.cursor.manualInstall : null;
  const catalogId = {claude: 'claude-code', codex: 'codex', kimi: 'kimi', cursor: 'cursor', openrouter: 'openrouter'}[provider];
  const modelCount = catalog.data?.providers?.find(item => item.id === catalogId)?.models.length;

  const keyForms: Partial<Record<ProviderKey, KeyForm>> = {
    claude: {title: 'Свой ключ или эндпоинт', stored: !!ov?.claude.customModel, initial: {baseUrl: ov?.claude.customModel?.baseUrl ?? 'https://api.anthropic.com', model: ov?.claude.customModel?.model ?? ''}, saveLabel: sharedSlot === 'openrouter' ? 'Заменить' : 'Сохранить',
      warning: sharedSlot === 'openrouter' ? 'Это заменит ваш ключ OpenRouter' : undefined, fields: [{name: 'apiKey', label: 'API-ключ', secret: true}, {name: 'model', label: 'Модель', required: true}, {name: 'baseUrl', label: 'Адрес', hint: 'По умолчанию api.anthropic.com'}],
      save: values => rpc('providers.setCustomModel', {model: values.model, baseUrl: values.baseUrl || 'https://api.anthropic.com', ...(values.apiKey ? {token: values.apiKey} : {})}), remove: () => rpc('providers.clearCustomModel', {})},
    codex: {title: 'API-ключ Codex', stored: false, fields: [{name: 'apiKey', label: 'API-ключ', secret: true}], save: values => rpc('providers.setCodexApiKey', {apiKey: values.apiKey}), remove: () => rpc('providers.clearCodexApiKey', {})},
    kimi: {title: 'API-ключ Kimi', stored: !!ov?.kimi.apiKey, initial: {model: ov?.kimi.apiKey?.model ?? ov?.kimi.defaults?.model ?? '', baseUrl: ov?.kimi.apiKey?.baseUrl ?? ov?.kimi.defaults?.baseUrl ?? ''},
      fields: [{name: 'apiKey', label: 'API-ключ', secret: true}, {name: 'model', label: 'Модель'}, {name: 'baseUrl', label: 'Адрес'}], save: values => rpc('providerConnect.setKimiApiKey', values), remove: () => rpc('providerConnect.clearKimiApiKey', {})},
    cursor: {title: 'API-ключ Cursor', stored: false, fields: [{name: 'apiKey', label: 'API-ключ', secret: true}], save: values => rpc('providers.setCursorApiKey', {apiKey: values.apiKey}), remove: () => rpc('providers.clearCursorApiKey', {})},
    openrouter: {title: 'Ключ OpenRouter', stored: !!ov?.openRouter.connected, initial: {model: ov?.openRouter.model ?? ''}, saveLabel: sharedSlot === 'anthropic-api-key' ? 'Заменить' : 'Сохранить',
      warning: sharedSlot === 'anthropic-api-key' ? 'Это заменит ваш Anthropic API-ключ' : undefined, fields: [{name: 'apiKey', label: 'Ключ OpenRouter', secret: true}, {name: 'model', label: 'Модель', required: true}],
      save: values => rpc('providers.setCustomModel', {model: values.model, baseUrl: 'https://openrouter.ai/api', ...(values.apiKey ? {token: values.apiKey} : {})}), remove: () => rpc('providers.clearCustomModel', {})},
  };
  const keyForm = keyForms[provider];
  const keyLine = provider === 'claude' ? (ov?.claude.customModel ? 'Anthropic API · ключ задан' : 'Не задан') : provider === 'kimi' ? (ov?.kimi.apiKey ? 'Ключ задан' : 'Не задан') : provider === 'openrouter' ? (ov?.openRouter.connected ? 'Ключ задан' : 'Не задан') : 'Задайте ключ, если нет входа';

  return <SettingsPage title={title} subtitle={row?.line} onRefresh={() => {void overview.reload(); void status.reload();}} refreshing={overview.refreshing}>
    {loading ? <LoadingState rows={4} rowHeight={56}/> : null}
    {!row && !loading ? <ErrorState what="провайдера" detail={status.error || overview.error} onRetry={() => {void overview.reload(); void status.reload();}}/> : null}
    {row ? <>
      {running && can ? <Section><ActionRow first title="Идёт вход… Продолжить" onPress={() => startLogin(loginForProvider(provider, running), running)}/></Section> : null}
      {provider === 'claude' && accounts.data?.length ? <Section title="Аккаунты">
        {accounts.data.map((account, index) => {
          const on = current.data?.id === account.id;
          return <InfoRow key={account.id} first={index === 0} icon={on ? 'check' : undefined} title={account.displayName || account.email || 'Аккаунт'} line={account.email && account.displayName ? account.email : on ? 'Используется' : undefined}
            onPress={can ? () => {if (!on) void act(() => rpc('providerConnect.setActiveClaudeAccount', {accountId: account.id}), 'Аккаунт выбран'); else setMenu(account);} : undefined}/>;
        })}
        {can ? <Note text="Нажмите на аккаунт, чтобы сделать его активным; на активном — переименовать или удалить."/> : null}
      </Section> : null}
      {loginActions.length ? <Section>{loginActions.map((action, index) => <ActionRow key={action.title} first={index === 0} title={action.title} disabled={link.offline} line={link.offline ? NEEDS_LINK : undefined} onPress={() => startLogin(action.target)}/>)}</Section> : null}
      {manual ? <Note text={`Установите на сервере: ${manual}`}/> : null}
      {keyForm ? <Section title="Ключ">
        <InfoRow first icon="key" title={provider === 'claude' ? 'Свой ключ или эндпоинт' : 'API-ключ'} line={link.offline ? NEEDS_LINK : keyLine} onPress={can ? () => setForm(keyForm) : undefined}/>
      </Section> : null}
      <Section>
        {modelCount !== undefined ? <InfoRow first title="Модели" value={`${modelCount}`} line={modelCount ? undefined : 'Список появится после входа'}/> : null}
        {row.state === 'connected' && can && provider === 'claude' && ov?.claude.hasSubscription ? <ActionRow first danger title="Выйти из Claude" onPress={() => signOut('Claude', () => rpc('providerConnect.disconnectClaude', {}))}/> : null}
        {row.state === 'connected' && can && provider === 'codex' ? <ActionRow first danger title="Выйти из Codex" onPress={() => signOut('Codex', () => rpc('providerConnect.signOutCodex', {}))}/> : null}
        {row.state === 'connected' && can && provider === 'kimi' && ov?.kimi.loggedIn ? <ActionRow first danger title="Выйти из Kimi" onPress={() => signOut('Kimi', () => rpc('providerConnect.signOutKimi', {}))}/> : null}
        <ActionRow title={checking ? 'Проверяем…' : 'Проверить'} disabled={!can || checking} line={checked || undefined} onPress={() => void check()}/>
      </Section>
      {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    </> : null}
    <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.displayName || menu?.email || 'Аккаунт'} actions={[
      {label: 'Переименовать', icon: 'edit', onPress: () => {setName(menu?.displayName ?? ''); setRename(menu);}},
      {label: 'Удалить аккаунт', icon: 'trash', danger: true, onPress: () => {const target = menu; if (target) confirm.ask({title: 'Удалить аккаунт?', text: 'Он пропадёт из списка. Последний аккаунт удаляется через «Выйти из Claude».', confirm: 'Удалить аккаунт', danger: true, onConfirm: () => void act(() => rpc('providerConnect.removeClaudeAccount', {accountId: target.id}), 'Аккаунт удалён')});}},
    ]}/>
    <Sheet visible={!!rename} onClose={() => setRename(null)} title="Переименовать аккаунт" footer={<Button title="Сохранить" size="lg" disabled={!name.trim()} onPress={() => {const target = rename; setRename(null); if (target) void act(() => rpc('providerConnect.renameClaudeAccount', {accountId: target.id, displayName: name.trim()}), 'Сохранено');}}/>}>
      <TextField label="Название" value={name} onChangeText={setName} autoFocus/>
    </Sheet>
    <KeySheet form={form} onClose={() => setForm(null)}/>
    <LoginSheet target={login} resume={resume} onClose={() => {setLogin(null); setResume(null); void latest.reload();}} onDone={loginDone}/>
    {confirm.sheet}
  </SettingsPage>;
}
