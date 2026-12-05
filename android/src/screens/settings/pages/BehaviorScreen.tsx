import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, PixelRatio, Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {getAgentMode, setAgentMode, type AgentMode} from '../../../gora/agent-mode';
import {ASK_WAIT_OPTIONS, LIMIT_DEBOUNCE_MS, MODE_OPTIONS, askWaitLabel, stepLimit, type AskWait} from '../../../gora/settings/behavior';
import {rpc} from '../../../gora/settings/rpc';
import type {SubagentPolicy} from '../../../gora/contracts';
import {palette} from '../../../theme';
import {ActionSheet, Icon, Segmented, useToast} from '../../../ui';
import {InfoRow, NavRow, Note, ReadOnlyLine, Section, SettingsPage, SwitchRow, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';

/**
 * C21 «Поведение агентов»: the mode of new agents (this phone only), how long a question waits, how many tasks run at once, the
 * signature of commits, the model of the helpers. Everything is written the moment it is changed; a failed write rolls back.
 */
export function BehaviorScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink(), {access} = useSettingsAccess();
  const wait = useResource<{mode: AskWait}>(rpcPath('runs.askUserWait', {}), {active, cache: false});
  const concurrency = useResource<{limit: number; default: number; min: number; max: number}>(rpcPath('projectOrchestrator.concurrency', {}), {active, cache: false});
  const coauthor = useResource<boolean>(rpcPath('claudeSettings.getIncludeCoAuthoredBy', {}), {active, cache: false});
  const catalog = useResource<{providers: Array<{id: string; label: string; available: boolean; models: Array<{id: string; name: string}>}>}>(rpcPath('subagents.catalog', {}), {active, cache: false});
  const defaults = useResource<SubagentPolicy | null>(rpcPath('subagents.defaults', {}), {active, cache: false});
  const [mode, setMode] = useState<AgentMode>('agent'), [waitMenu, setWaitMenu] = useState(false), [helperMenu, setHelperMenu] = useState(false);
  const [limit, setLimit] = useState<number | null>(null);
  useEffect(() => {void getAgentMode().then(setMode);}, []);
  useEffect(() => {if (concurrency.data) setLimit(concurrency.data.limit);}, [concurrency.data]);
  const can = access.canWrite('settings') && !link.offline;
  const fail = (failure: unknown) => toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error');

  const changeMode = (next: AgentMode) => {setMode(next); void setAgentMode(next);};
  const pickWait = async (value: AskWait) => {
    const before = wait.data;
    wait.setData(() => ({mode: value}));
    try {await rpc('runs.setAskUserWait', {mode: value});} catch (failure) {wait.setData(() => before); fail(failure);}
  };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), pending = useRef<number | null>(null);
  const send = (next: number, back: number | null) => {pending.current = null; return rpc('projectOrchestrator.setConcurrency', {limit: next}).then(() => invalidate('summary')).catch(failure => {if (back !== null) setLimit(back); fail(failure);});};
  // Leaving the page (or the app) within the debounce sends the waiting value at once instead of dropping it.
  const flush = () => {if (timer.current) clearTimeout(timer.current); timer.current = null; if (pending.current !== null) void send(pending.current, null);};
  const flushRef = useRef(flush); flushRef.current = flush;
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') flushRef.current();});
    return () => {sub.remove(); flushRef.current();};
  }, []);
  const step = (delta: number) => {
    const data = concurrency.data;
    if (!data || limit === null) return;
    const next = stepLimit(limit, delta, data.min, data.max);
    if (next === limit) return;
    setLimit(next);
    if (timer.current) clearTimeout(timer.current);
    pending.current = next;
    timer.current = setTimeout(() => {timer.current = null; void send(next, data.limit);}, LIMIT_DEBOUNCE_MS);
  };
  const toggleCoauthor = async (on: boolean) => {
    const before = coauthor.data ?? true;
    coauthor.setData(() => on);
    try {await rpc('claudeSettings.setIncludeCoAuthoredBy', {enabled: on});} catch (failure) {coauthor.setData(() => before); fail(failure);}
  };
  const pickHelper = async (provider: string, model: string | null) => {
    const policy = defaults.data;
    try {const result = await rpc('subagents.saveDefaults', {expectedRevision: policy?.revision ?? 0, provider, model}); defaults.setData(() => result.policy);}
    catch (failure) {
      if (/CONFLICT/i.test(String((failure as {code?: string})?.code ?? '') + String((failure as Error)?.message ?? ''))) {toast.show('Настройку изменили на другом устройстве. Показаны актуальные значения', 'error'); void defaults.reload();}
      else fail(failure);
    }
  };
  const helperName = (() => {
    const policy = defaults.data;
    if (!policy) return 'Не выбрана';
    const provider = catalog.data?.providers.find(item => item.id === policy.provider);
    return [provider?.label, provider?.models.find(item => item.id === policy.model)?.name ?? policy.model].filter(Boolean).join(' · ') || 'Не выбрана';
  })();
  const loading = (wait.loading && !wait.data) && (concurrency.loading && !concurrency.data);
  const reload = useCallback(() => {void wait.reload(); void concurrency.reload(); void coauthor.reload(); void defaults.reload(); void catalog.reload();}, [wait, concurrency, coauthor, defaults, catalog]);
  const large = PixelRatio.getFontScale() >= 1.3;
  const shownReadOnly = !access.canWrite('settings');
  return <SettingsPage title="Поведение агентов" group onRefresh={reload} refreshing={wait.refreshing || concurrency.refreshing}>
    <Section title="Режим новых агентов" note="Применяется к новым беседам, созданным на телефоне. На компьютере режим свой.">
      <View style={st.modeBox}>
        <Text style={st.only}>Только этот телефон</Text>
        <Segmented options={[...MODE_OPTIONS]} value={mode} onChange={value => changeMode(value as AgentMode)}/>
      </View>
    </Section>
    {loading ? <Note text="Читаем настройки сервера…"/> : null}
    {wait.data ? <Section>
      {can ? <NavRow first icon="clock" title="Ожидание ответа на вопрос агента" line={askWaitLabel(wait.data.mode)} onPress={() => setWaitMenu(true)}/>
        : <InfoRow first icon="clock" title="Ожидание ответа на вопрос агента" line={askWaitLabel(wait.data.mode)}/>}
    </Section> : null}
    {concurrency.data && limit !== null ? <Section note={`По умолчанию ${concurrency.data.default}`}>
      <View style={[st.stepRow, large && st.stepColumn]}>
        <View style={st.grow}><Text style={st.stepTitle}>Параллельных задач</Text>{link.offline ? <Text style={st.stepLine}>{NEEDS_LINK}</Text> : null}</View>
        {can ? <Stepper value={limit} min={concurrency.data.min} max={concurrency.data.max} onStep={step}/> : <Text style={st.stepValue}>{limit}</Text>}
      </View>
    </Section> : null}
    {coauthor.data !== null && coauthor.data !== undefined ? <Section>
      {can ? <SwitchRow first icon="pen" title="Подпись коммитов" line="Добавлять «Co-authored-by: Gora» в коммиты агентов" value={coauthor.data} onChange={on => void toggleCoauthor(on)}/>
        : <InfoRow first icon="pen" title="Подпись коммитов" line="Добавлять «Co-authored-by: Gora» в коммиты агентов" value={coauthor.data ? 'Вкл' : 'Выкл'}/>}
    </Section> : null}
    {catalog.data ? <Section title="Помощники агента" note="Какой моделью работают помощники агента.">
      {can ? <NavRow first icon="bot" title="Модель помощников" line={helperName} onPress={() => setHelperMenu(true)}/> : <InfoRow first icon="bot" title="Модель помощников" line={helperName}/>}
    </Section> : null}
    {shownReadOnly ? <ReadOnlyLine/> : null}
    <ActionSheet visible={waitMenu} onClose={() => setWaitMenu(false)} title="Ожидание ответа на вопрос" wrap actions={ASK_WAIT_OPTIONS.map(option => ({label: option.label, detail: option.detail, selected: wait.data?.mode === option.value, onPress: () => void pickWait(option.value)}))}/>
    <ActionSheet visible={helperMenu} onClose={() => setHelperMenu(false)} title="Модель помощников" wrap actions={(catalog.data?.providers ?? []).filter(provider => provider.available).flatMap(provider => provider.models.length
      ? provider.models.map(model => ({label: model.name, detail: provider.label, selected: defaults.data?.provider === provider.id && defaults.data?.model === model.id, onPress: () => void pickHelper(provider.id, model.id)}))
      : [{label: provider.label, detail: 'Модель выбирает провайдер', selected: defaults.data?.provider === provider.id && !defaults.data?.model, onPress: () => void pickHelper(provider.id, null)}])}/>
  </SettingsPage>;
}

/** «−  3  +» in the range the server allows; 44 dp targets. */
function Stepper({value, min, max, onStep}: {value: number; min: number; max: number; onStep: (delta: number) => void}) {
  return <View accessibilityLabel={`Параллельных задач: ${value}`} style={st.stepper}>
    <Pressable accessibilityRole="button" accessibilityLabel="Меньше параллельных задач" accessibilityState={{disabled: value <= min}} disabled={value <= min} hitSlop={4} onPress={() => onStep(-1)} style={[st.btn, value <= min && {opacity: .4}]}><Icon name="chevron-left" size={18} color={palette.ink}/></Pressable>
    <Text style={st.stepValue}>{value}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Больше параллельных задач" accessibilityState={{disabled: value >= max}} disabled={value >= max} hitSlop={4} onPress={() => onStep(1)} style={[st.btn, value >= max && {opacity: .4}]}><Icon name="chevron-right" size={18} color={palette.ink}/></Pressable>
  </View>;
}
const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  modeBox: {paddingHorizontal: 16, paddingBottom: 8, gap: 8},
  only: {fontSize: 13, lineHeight: 18, color: palette.muted},
  stepRow: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8},
  stepColumn: {flexDirection: 'column', alignItems: 'flex-start'},
  stepTitle: {fontSize: 16, lineHeight: 21, color: palette.ink}, stepLine: {fontSize: 13, color: palette.muted},
  stepper: {flexDirection: 'row', alignItems: 'center', gap: 6},
  btn: {width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.tinted},
  stepValue: {minWidth: 36, textAlign: 'center', fontSize: 17, fontWeight: '600', color: palette.ink},
});
