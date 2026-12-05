import React, {useCallback, useEffect, useState} from 'react';
import {AppState, Keyboard, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {errorText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {Button, Icon, ListGroup, ListItem, ScreenHeader, Segmented, Skeleton, StateView, ui, useToast} from '../../ui';
import {EFFORT_OPTIONS, PURPOSES, choiceText, defaultDetail, isLocalProvider, isPicked, modelsApi, pickerSections, purposeDetail, type ModelCatalog, type ModelCatalogProvider, type ModelChoice, type ModelEffort, type ModelPurpose, type ModelsPatch, type ModelsState} from '../../gora/models';

/**
 * 2.0.0-beta.29 «Модели» (owner: «непонятно, как задать модель по умолчанию»). One screen, three plain sections:
 *  - По умолчанию — one row (model · effort); tap → the picker grouped by provider with one-line purposes and availability;
 *  - Для отдельных случаев — Ассистент / Новые задачи / Голосовой режим / Аналитика и советы: «как по умолчанию» or its own choice, with a reset;
 *  - Подключения — which providers work, read-only, with the reason when one doesn't.
 * The same `models.config` as the desktop; effort is Быстро / Обычно / Глубоко, never a raw id.
 * 2.0.0-beta.37 (server eeab150): local connections are providers too («Локальные» in the picker, no effort), for every purpose the
 * server lists in `purposes` — «Аналитика и советы» runs on Kimi, Codex or a local model as well, with Claude as the fallback.
 */
export function useModelsData(active = true) {
  const [state, setState] = useState<ModelsState | null>(null), [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const load = useCallback(async (refresh = false) => {
    setLoading(true); setError('');
    try {const [next, list] = await Promise.all([modelsApi.config(), modelsApi.catalog(refresh)]); setState(next); setCatalog(list);}
    catch (failure) {setError(errorText(failure));}
    finally {setLoading(false);}
  }, []);
  useEffect(() => {if (active) void load();}, [active, load]);
  // 2.0.0-beta.36: the server is the only truth (the desktop may change it meanwhile) — re-read on every return to the app too.
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {if (next === 'active' && active) void load();});
    return () => sub.remove();
  }, [active, load]);
  return {state, catalog, error, loading, load, setState};
}

export function ModelsScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast();
  const {state, catalog, error, loading, load, setState} = useModelsData(active);
  const [busy, setBusy] = useState(false);
  const save = async (patch: ModelsPatch, done = 'Сохранено') => {
    if (!state) return;
    setBusy(true);
    try {setState(await modelsApi.save(patch, state.config.revision)); toast.show(done, 'success');}
    catch (failure) {toast.show(errorText(failure), 'error'); void load();}
    finally {setBusy(false);}
  };
  const pick = (purpose: ModelPurpose | null) => nav.push(<ModelPickerScreen purpose={purpose} catalog={catalog} current={purpose ? state?.config.purposes[purpose] ?? null : state?.config.default ?? null}
    fallback={purpose ? state?.config.default ?? null : null} onPick={choice => save(purpose ? {purposes: {[purpose]: choice}} : {default: choice})}/>);
  const fallback = state?.config.default;
  const providers = catalog?.providers ?? [];
  return <View style={ui.screen}>
    <ScreenHeader back={nav.pop} title="Модели" subtitle={fallback ? choiceText(fallback, catalog) : undefined}/>
    <ScrollView contentContainerStyle={ui.content} refreshControl={<RefreshControl refreshing={loading && !!state} onRefresh={() => void load(true)} colors={[palette.accent]}/>}>
      {loading && !state ? <Skeleton height={56} count={5}/> : null}
      {error && !state ? <StateView icon="alert" title="Не удалось загрузить модели" detail={error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void load()}/>}/> : null}
      {state ? <>
        <ListGroup title="По умолчанию" footer={fallback ? 'Этой моделью работает всё, для чего ниже не выбрано своё.' : 'Пока не выбрана: каждый чат работает своей моделью, как раньше. Выберите — и она станет общей.'}>
          <ListItem title={fallback ? choiceText(fallback, catalog) : 'Выбрать модель по умолчанию'} icon="sparkles" detail={defaultDetail(state, catalog) ?? undefined} onPress={busy ? undefined : () => pick(null)}/>
        </ListGroup>
        <ListGroup title="Для отдельных случаев" footer="Необязательно. Например, быстрая модель для голоса, а для задач в проектах — самая сильная.">
          {PURPOSES.map(purpose => {
            const own = state.config.purposes[purpose.id];
            return <ListItem key={purpose.id} title={purpose.title} detail={purposeDetail(purpose.id, state, catalog)} onPress={busy ? undefined : () => pick(purpose.id)}
              trailing={own ? <Pressable accessibilityRole="button" accessibilityLabel={`${purpose.title}: как по умолчанию`} hitSlop={8} disabled={busy} onPress={() => void save({purposes: {[purpose.id]: null}}, 'Как по умолчанию')} style={s.reset}>
                <Text style={s.resetText}>Сбросить</Text>
              </Pressable> : undefined}/>;
          })}
        </ListGroup>
        <ListGroup title="Подключения" footer="Подключить или войти в провайдера можно в Gora на компьютере: Настройки → Подключения.">
          {providers.map(provider => <ListItem key={provider.id} title={provider.label} icon={provider.available ? 'check' : 'alert'}
            detail={provider.available ? `${isLocalProvider(provider) ? 'Локально' : 'Подключён'} · ${modelCount(provider.models.length)}` : provider.reason ?? 'Не подключён'}/>)}
          {!providers.length ? <ListItem title="Нет подключённых провайдеров" icon="alert"/> : null}
        </ListGroup>
      </> : null}
    </ScrollView>
  </View>;
}

/** «1 модель», «3 модели», «12 моделей». */
function modelCount(n: number): string {
  const tens = n % 100, ones = n % 10;
  return `${n} ${tens >= 11 && tens <= 14 ? 'моделей' : ones === 1 ? 'модель' : ones >= 2 && ones <= 4 ? 'модели' : 'моделей'}`;
}

/**
 * Picks a model and its effort. Providers are groups; a model row shows its plain-Russian purpose; an unavailable provider is greyed
 * with the reason (never an error after the fact). For a purpose the first row is «Как по умолчанию».
 * 2.0.0-beta.37: local connections sit together under «Локальные» (a row per model, the connection's name under it) and take no
 * effort. `fit` greys what the server can't run for a chat's purpose (the hub chip: «Ассистент»; project and task chats: «tasks»)
 * without the «Как по умолчанию» row.
 */
export function ModelPickerScreen({purpose, fit, catalog, current, fallback, onPick, title}: {purpose: ModelPurpose | null; fit?: ModelPurpose | null; catalog: ModelCatalog | null; current: ModelChoice | null; fallback?: ModelChoice | null;
  onPick: (choice: ModelChoice | null) => Promise<void> | void; title?: string}) {
  const nav = useNav();
  const [effort, setEffort] = useState<ModelEffort>(current?.effort ?? 'normal'), [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<ModelCatalog | null>(catalog);
  useEffect(() => {if (!catalog) void modelsApi.catalog().then(setLoaded).catch(() => {});}, [catalog]);
  catalog = loaded;
  const target = purpose ?? fit ?? null;
  const heading = title ?? (purpose ? PURPOSES.find(item => item.id === purpose)?.title ?? 'Модель' : 'Модель по умолчанию');
  const choose = async (choice: ModelChoice | null) => {setBusy(true); try {await onPick(choice); nav.pop();} finally {setBusy(false);}};
  const sections = pickerSections(catalog, target), [showOff, setShowOff] = useState(false);
  // The chat's text field may still hold the keyboard when this screen opens over it: there is nothing to type here.
  useEffect(() => {Keyboard.dismiss();}, []);
  const check = (provider: ModelCatalogProvider, model: string | null) => isPicked(current, provider, model) ? <Icon name="check" size={20} color={palette.accent}/> : undefined;
  return <View style={ui.screen}>
    <ScreenHeader back={nav.pop} title={heading} subtitle={current ? choiceText(current, catalog) : purpose ? 'как по умолчанию' : 'не выбрана'}/>
    <ScrollView contentContainerStyle={ui.content}>
      {sections.ready.length ? <View style={s.effort}>
        <Text style={ui.itemTitle}>Насколько думать</Text>
        <Segmented options={EFFORT_OPTIONS} value={effort} onChange={value => setEffort(value as ModelEffort)}/>
        <Text style={ui.itemDetail}>{effort === 'fast' ? 'Быстрее и дешевле — для коротких ответов и голоса.' : effort === 'deep' ? 'Дольше думает — для сложных задач и кода.' : 'Обычный режим — подходит почти всегда.'}</Text>
      </View> : null}
      {purpose ? <ListGroup>
        <ListItem title="Как по умолчанию" detail={fallback ? choiceText(fallback, catalog) : 'общая модель не выбрана'} icon="refresh" onPress={busy ? undefined : () => void choose(null)}
          trailing={!current ? <Icon name="check" size={20} color={palette.accent}/> : undefined}/>
      </ListGroup> : null}
      {!catalog ? <Skeleton height={56} count={4}/> : null}
      {sections.ready.map(({provider, why}) => {
        const usable = !why;
        return <ListGroup key={provider.id} title={provider.label} footer={why ?? undefined}>
          {provider.models.map(model => <View key={model.id} style={!usable && s.off}>
            <ListItem title={model.name} detail={model.blurb} onPress={usable && !busy ? () => void choose({provider: provider.id, model: model.id, effort}) : undefined} trailing={check(provider, model.id)}/>
          </View>)}
          {!provider.models.length ? <View style={!usable && s.off}><ListItem title="Модель выбирает провайдер" onPress={usable && !busy ? () => void choose({provider: provider.id, model: null, effort}) : undefined}
            trailing={check(provider, null)}/></View> : null}
        </ListGroup>;
      })}
      {sections.local.length ? <ListGroup title="Локальные" footer="Модели на вашем сервере из «Подключения». Глубина для них не настраивается.">
        {sections.local.map(({provider, model, why}) => <View key={`${provider.id}:${model.id}`} style={!!why && s.off}>
          <ListItem title={model.name} detail={why ? `${provider.label}: ${why}` : `${provider.label}${model.id === provider.defaultModel ? ' · модель подключения' : ''}`}
            onPress={!why && !busy ? () => void choose({provider: provider.id, model: model.id, effort: 'normal'}) : undefined} trailing={check(provider, model.id)}/>
        </View>)}
      </ListGroup> : null}
      {catalog && sections.off.length ? <ListGroup>
        <ListItem title={`Не подключены · ${sections.off.length}`} detail={showOff ? undefined : 'Подключаются в разделе «Подключения»'} icon={showOff ? 'chevron-down' : 'chevron-right'} onPress={() => setShowOff(value => !value)}/>
        {showOff ? sections.off.map(({provider, why}) => <View key={provider.id} style={s.off}><ListItem title={provider.label} detail={why}/></View>) : null}
      </ListGroup> : null}
    </ScrollView>
  </View>;
}

const s = StyleSheet.create({
  reset: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, backgroundColor: palette.tinted},
  resetText: {fontSize: 13, fontWeight: '600', color: palette.accent},
  effort: {gap: 8, paddingHorizontal: 4, paddingBottom: 16},
  off: {opacity: .45},
});
