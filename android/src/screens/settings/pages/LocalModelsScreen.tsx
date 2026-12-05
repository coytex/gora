import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {procedureMissing} from '../../../gora/capabilities';
import {roleForbidden} from '../../../gora/device-access';
import {isOwner, read} from '../../../gora/settings/access';
import {rpc} from '../../../gora/settings/rpc';
import {canStart, canStop, inProgress, isLocalList, LOCAL_POLL_MS, LOCAL_TARGET, modelDetail, modelLine, progressOf, resourcesLine, statusOf, STOP_CONFIRM} from '../../../gora/local-models';
import type {LocalInstalling, LocalModelView, LocalResources} from '../../../gora/contracts';
import {palette} from '../../../theme';
import {EmptyState, ErrorState, HairRow, LoadingState, NoAccess, ProgressBar, useConfirm, useToast} from '../../../ui';
import {Note, NEEDS_LINK, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess} from '../kit';
import {Spinner} from '../spinner';

/** The word at the right of a row: «Запустить», «Остановить», or a spinner while the call runs. */
function RowAction({label, busy, onPress}: {label: string; busy: boolean; onPress: () => void}) {
  return busy ? <Spinner/> : <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress} style={st.action}><Text style={st.actionText}>{label}</Text></Pressable>;
}

/**
 * «Локальные модели»: the models the server runs itself, with their state and size, «Запустить» and «Остановить» (owner only, a stop asks
 * first). A model on its way shows its progress, read-only. No search, no install, no removal: those stay on the desktop. A server without
 * `localModels` says so in one sentence.
 */
export function LocalModelsScreen() {
  const active = useScreenActive(), link = useLink(), toast = useToast(), confirm = useConfirm(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Локальные модели', 'settings');
  const [busyId, setBusyId] = useState<string | null>(null);
  const res = useResource<{models: LocalModelView[]}>(guard ? null : rpcPath('localModels.list', {target: LOCAL_TARGET}), {active: active && !guard, cache: false, poll: LOCAL_POLL_MS, topics: ['localModels']});
  const models = isLocalList(res.data) ? res.data.models : null, coming = !!models?.some(inProgress);
  const installing = useResource<LocalInstalling[]>(guard || !coming ? null : rpcPath('localModels.installing', {}), {active, cache: false, poll: LOCAL_POLL_MS});
  const resources = useResource<LocalResources>(guard ? null : rpcPath('localModels.resources', {target: LOCAL_TARGET}), {active: active && !guard, cache: false});
  const can = access.canWrite('settings') && isOwner() && !link.offline;
  if (guard) return guard;
  if (res.forbidden && !res.data) return <SettingsPage title="Локальные модели"><NoAccess info={res.forbidden} section="Настройки"/></SettingsPage>;
  const old = !res.data && !!res.code && procedureMissing({code: res.code});
  const run = async (model: LocalModelView, kind: 'start' | 'stop') => {
    setBusyId(model.id);
    try {await rpc(kind === 'start' ? 'localModels.start' : 'localModels.stop', {id: model.id}); invalidate('localModels'); await res.reload();}
    catch (error) {toast.show(roleForbidden(error) ? 'Недостаточно прав: управлять моделями может только владелец' : procedureMissing(error) ? 'Обновите Gora на сервере' : errorText(error), 'error'); await res.reload();}
    finally {setBusyId(null);}
  };
  const stop = (model: LocalModelView) => confirm.ask({...STOP_CONFIRM(model.name), danger: true, onConfirm: () => void run(model, 'stop')});
  const space = resourcesLine(resources.data);
  return <SettingsPage title="Локальные модели" onRefresh={() => {void res.reload(); void resources.reload();}} refreshing={res.refreshing}>
    {res.loading && !res.data ? <LoadingState rows={3} rowHeight={64}/> : null}
    {old ? <Note text="Этот сервер ещё не умеет запускать локальные модели. Обновите Gora на сервере."/> : null}
    {res.error && !res.data && !old ? <ErrorState what="модели" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {models && !models.length ? <EmptyState icon="cpu" title="Локальных моделей нет" hint="Модели устанавливаются на компьютере: здесь их можно запускать и останавливать."/> : null}
    {models?.length ? <Section note="Модель запускается на сервере и появляется в списке моделей чата. Устанавливать и удалять модели можно на компьютере.">
      {models.map((model, index) => {
        const progress = inProgress(model) ? progressOf(model, installing.data) : null, state = statusOf(model);
        const action = canStart(model) ? {label: 'Запустить', press: () => void run(model, 'start')} : canStop(model) ? {label: 'Остановить', press: () => stop(model)} : null;
        return <View key={model.id}>
          <HairRow first={index === 0} icon="cpu" title={model.name} line={[modelLine(model, installing.data), modelDetail(model)].filter(Boolean).join('\n')} lines={2} lineLines={3} lineTone={state === 'error' ? 'warning' : 'muted'}
            trailing={action && can ? <RowAction label={action.label} busy={busyId === model.id} onPress={action.press}/> : undefined}/>
          {progress && progress.percent > 0 ? <View style={st.progress}><ProgressBar value={progress.percent}/></View> : null}
        </View>;
      })}
    </Section> : null}
    {space ? <Note text={space}/> : null}
    {link.offline && models?.length ? <Note text={NEEDS_LINK}/> : null}
    {models?.length && !access.canWrite('settings') ? <ReadOnlyLine/> : null}
    {confirm.sheet}
  </SettingsPage>;
}
const st = StyleSheet.create({
  action: {minHeight: 44, justifyContent: 'center', paddingLeft: 8}, actionText: {fontSize: 15, fontWeight: '600', color: palette.accent},
  progress: {paddingLeft: 64, paddingRight: 16, paddingBottom: 12},
});
