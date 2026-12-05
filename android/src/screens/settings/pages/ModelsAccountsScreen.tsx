import React, {useState} from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {choiceText, defaultDetail, modelsApi, purposeDetail, PURPOSES, type ModelChoice, type ModelPurpose, type ModelsPatch} from '../../../gora/models';
import type {ProviderStatus} from '../../../gora/contracts';
import {providerRows, providersSummary} from '../../../gora/settings/providers';
import {Button, ErrorState, LoadingState, StateView, useToast} from '../../../ui';
import {ModelPickerScreen, useModelsData} from '../ModelsScreen';
import {InfoRow, NavRow, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK, ReadOnlyLine} from '../kit';
import {read} from '../../../gora/settings/access';
import {ProvidersScreen} from './ProvidersScreen';
import {LimitsScreen} from './LimitsScreen';
import {limitsSummary} from '../../../gora/settings/limits';
import {isLocalList, LOCAL_TARGET, localSummary} from '../../../gora/local-models';
import {procedureMissing} from '../../../gora/capabilities';
import {LocalModelsScreen} from './LocalModelsScreen';
import type {LimitsOverview} from '../../../gora/contracts';

/**
 * C13 «Модели и аккаунты»: the model by default and its own model for four purposes (the same picker as in a chat, A20), then the
 * providers. Nothing is saved with a button: a pick is written at once, a reset answers «Как по умолчанию».
 * A role that may only read sees the choices as facts; the catalog (chats write) is optional for it.
 */
export function ModelsAccountsScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), {access, can} = useSettingsAccess();
  const {state, catalog, error, loading, load, setState} = useModelsData(active);
  const status = useResource<ProviderStatus>(rpcPath('providers.status', {}), {active, cache: false});
  const limits = useResource<LimitsOverview>(rpcPath('limits.overview', {}), {active, cache: false});
  // «Локальные модели»: the row shows where the server has them (a missing procedure or a refusal hides it quietly).
  const local = useResource<{models: unknown[]}>(can(read('settings')) ? rpcPath('localModels.list', {target: LOCAL_TARGET}) : null, {active, cache: false});
  const localShown = can(read('settings')) && !local.forbidden && !(local.code && procedureMissing({code: local.code})) && isLocalList(local.data);
  const localLine = isLocalList(local.data) ? localSummary(local.data.models as never) : null;
  const [busy, setBusy] = useState(false);
  const guard = useGuard(read('chats'), 'Модели и аккаунты', 'chats');
  const canPick = access.canWrite('settings') && !link.offline;
  const save = async (patch: ModelsPatch, done = 'Сохранено') => {
    if (!state) return;
    setBusy(true);
    try {setState(await modelsApi.save(patch, state.config.revision)); if (done) toast.show(done, 'success');}
    catch (failure) {toast.show(/CONFLICT|изменили на другом/iu.test(`${(failure as {code?: string})?.code} ${(failure as Error)?.message}`) ? 'Настройку изменили на другом устройстве. Показаны актуальные значения' : errorText(failure), 'error'); void load();}
    finally {setBusy(false);}
  };
  const pick = (purpose: ModelPurpose | null) => nav.push(<ModelPickerScreen purpose={purpose} catalog={catalog} current={purpose ? state?.config.purposes[purpose] ?? null : state?.config.default ?? null}
    fallback={purpose ? state?.config.default ?? null : null} onPick={(choice: ModelChoice | null) => save(purpose ? {purposes: {[purpose]: choice}} : {default: choice}, '')}/>);
  if (guard) return guard;
  const rows = providerRows(null, status.data), providersLine = status.data ? providersSummary(rows) : status.error ? 'Не удалось прочитать' : '…';
  const nothing = !!state && !!status.data && rows.length > 0 && !rows.some(row => row.state === 'connected');
  const fallback = state?.config.default;
  const summary = limits.data ? limitsSummary(limits.data) : null;
  const limitLine = limits.forbidden ? {text: undefined, tone: 'muted' as const} : summary ? summary : limits.data ? {text: 'Лимиты провайдеров', tone: 'muted' as const} : limits.error ? {text: 'Не удалось прочитать', tone: 'muted' as const} : {text: '…', tone: 'muted' as const};
  return <SettingsPage title="Модели и аккаунты" group onRefresh={() => {void load(true); void status.reload();}} refreshing={loading && !!state}>
    {loading && !state ? <LoadingState rows={5} rowHeight={56}/> : null}
    {error && !state ? <ErrorState what="модели" detail={error} onRetry={() => void load()}/> : null}
    {state && nothing ? <StateView icon="target" title="Нет подключённых моделей" detail="Подключите Claude, Codex или другого провайдера"
      action={<Button title="Открыть провайдеров" variant="secondary" onPress={() => nav.push(<ProvidersScreen/>)}/>}/> : null}
    {state && !nothing ? <>
      <Section title="По умолчанию" note={link.offline ? NEEDS_LINK : fallback ? 'Этой моделью работает всё, для чего ниже не выбрано своё.' : 'Пока не выбрана: каждый чат работает своей моделью, как раньше.'}>
        {canPick
          ? <NavRow first icon="target" title={fallback ? choiceText(fallback, catalog).split(' · ')[0] : 'Выбрать модель по умолчанию'} line={fallback ? defaultDetail(state, catalog) ?? choiceText(fallback, catalog).split(' · ').slice(1).join(' · ') : undefined} disabled={busy} onPress={() => pick(null)}/>
          : <InfoRow first icon="target" title={fallback ? choiceText(fallback, catalog).split(' · ')[0] : 'Не выбрана'} line={fallback ? choiceText(fallback, catalog).split(' · ').slice(1).join(' · ') : undefined}/>}
      </Section>
      <Section title="Для отдельных случаев" note="Необязательно. Например, быстрая модель для голоса, а для задач в проектах самая сильная.">
        {PURPOSES.map((purpose, index) => {
          const own = state.config.purposes[purpose.id], line = purposeDetail(purpose.id, state, catalog);
          const reset = own && canPick ? <Pressable accessibilityRole="button" accessibilityLabel={`${purpose.title}: как по умолчанию`} hitSlop={8} disabled={busy} onPress={() => void save({purposes: {[purpose.id]: null}}, 'Как по умолчанию')} style={st.reset}><Text style={st.resetText}>Сбросить</Text></Pressable> : undefined;
          return canPick
            ? <NavRow key={purpose.id} icon={PURPOSE_ICON[purpose.id]} first={index === 0} title={purpose.title} line={line} disabled={busy} onPress={() => pick(purpose.id)} extra={reset}/>
            : <InfoRow key={purpose.id} icon={PURPOSE_ICON[purpose.id]} first={index === 0} title={purpose.title} line={line}/>;
        })}
        {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
      </Section>
    </> : null}
    <Section>
      {can(read('settings')) ? <NavRow first icon="key" title="Провайдеры и входы" line={providersLine} onPress={() => nav.push(<ProvidersScreen/>)}/> : null}
      {!limits.forbidden ? <NavRow first={!can(read('settings'))} icon="gauge" title="Лимиты" line={limitLine.text} tone={limitLine.tone} onPress={() => nav.push(<LimitsScreen/>)}/> : null}
      {localShown && localLine ? <NavRow first={!can(read('settings')) && !!limits.forbidden} icon="cpu" title="Локальные модели" line={localLine.text} tone={localLine.tone} onPress={() => nav.push(<LocalModelsScreen/>)}/> : null}
    </Section>
  </SettingsPage>;
}

const PURPOSE_ICON = {hub: 'chat', tasks: 'tasks', voice: 'mic', oneshot: 'idea'} as const;
const st = StyleSheet.create({
  reset: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, minHeight: 32, justifyContent: 'center'},
  resetText: {fontSize: 13, fontWeight: '600', color: palette.accent},
});
