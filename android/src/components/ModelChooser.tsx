import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {LimitsOverview} from '../gora/contracts';
import type {CatalogState} from '../gora/chat-model';
import {HUB_LABELS, MODE_HINT, SEARCH_FROM, chooserSections, fitLevel, isCurrentModel, levelIdOf, levelSetFor, modelOf, withLevel, type ChooserProvider, type RowAction, type SaveScope} from '../gora/model-chooser';
import type {ModelCatalogModel, ModelChoice, ModelPurpose, ReasoningCapability} from '../gora/models';
import {palette} from '../theme';
import {Button, Chip, ChipRow, Icon, SearchField, Sheet, Skeleton} from '../ui';
import {Segmented} from './Segments';

/**
 * A20 «Модель и усилие»: ONE sheet (78% high) for a conversation and for «Модели» (C13). Top to bottom: «Режим» (Агент | План, only
 * where the chat has one), «Насколько думать» (the model's real levels and «Ультракод», or Быстро · Обычно · Глубоко, or nothing),
 * a search field from eight models, the list by providers (an unavailable provider is grey with its reason and what to do), and the
 * foot: «Сделать по умолчанию» (in Gora two words: «Для ассистента» | «По умолчанию») and the link «Все модели и провайдеры».
 * A tap on a model applies at once with the chosen level and closes the sheet; a tap on a level applies to the current model.
 * The sheet only reports (`onPick`); the screen that owns the chat saves it (chat-model.ts) and shows the toast with «Отменить».
 */
export type ChooserHub = {voice: boolean; /** the chat has a model of its own (the row «Как в настройках» removes it) */ hasOwn: boolean; /** the role can write settings: «Для ассистента» and «По умолчанию» are there */ canSettings: boolean};
export type ModelChooserProps = {
  visible: boolean;
  onClose: () => void;
  /** «Этот чат» (the conversation) or «Модель по умолчанию» (C13). */
  title: string;
  /** «сейчас: Агент · Opus · Глубоко» */
  currentText: string;
  current: ModelChoice | null;
  state: CatalogState;
  limits?: LimitsOverview | null;
  /** what the chat must be able to run (project tasks: no local models) */
  fit?: ModelPurpose | null;
  mode?: {value: 'agent' | 'plan'; onChange: (mode: 'agent' | 'plan') => void} | null;
  offline?: boolean;
  /** «Сделать по умолчанию» is there (the role can write settings; C13 has no such switch: the screen sets the scope) */
  canDefault?: boolean;
  hub?: ChooserHub | null;
  /** levels read apart from the catalog (`acpEngine.reasoningOptions`), by provider and base model */
  extraReasoning?: (provider: string, model: string | null) => ReasoningCapability | null;
  /** `keepOpen`: a change of the level only — the sheet stays so two levels can be tried; a tap on a model closes it */
  onPick: (choice: ModelChoice, scope: SaveScope, keepOpen?: boolean) => void;
  onAsSettings?: () => void;
  onAction?: (kind: RowAction['kind'] | 'all') => void;
  /** which pages exist (a link to nothing is not shown) */
  has?: {login?: boolean; limits?: boolean; all?: boolean};
  onBlocked?: (text: string) => void;
};

export function ModelChooser(props: ModelChooserProps) {
  const {visible, onClose, title, currentText, current, state, limits = null, fit = null, mode = null, offline = false, canDefault = false, hub = null, extraReasoning, onPick, onAsSettings, onAction, has = {}, onBlocked} = props;
  const [query, setQuery] = useState(''), [asDefault, setAsDefault] = useState(false), [hubScope, setHubScope] = useState<'purpose' | 'default' | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {if (visible) {setQuery(''); setAsDefault(false); setHubScope(null); setWanted(null);}}, [visible]);
  const catalog = state.catalog;
  const found = modelOf(catalog, current);
  // the levels of a model the catalog gave none for: read apart (the parent re-renders when they arrive)
  const extra = found.provider && current && found.model && !found.model.reasoning ? extraReasoning?.(found.provider.id, current.model) ?? null : null;
  const at = extra && found.model ? {...found, model: {...found.model, reasoning: extra}} : found;
  const set = levelSetFor(at.provider, at.model);
  const levelId = wanted ?? levelIdOf(current, set);
  const sections = useMemo(() => chooserSections(catalog, {fit, limits, query}), [catalog, fit, limits, query]);
  const showSearch = sections.count > SEARCH_FROM || !!query;
  const scope: SaveScope = hub ? hubScope ?? 'chat' : asDefault ? 'default' : 'chat';
  const blocked = () => {onBlocked?.('Нет связи'); };

  const pick = (provider: ChooserProvider, model: ModelCatalogModel | null) => {
    if (offline) {blocked(); return;}
    const base: ModelChoice = {provider: provider.provider.id, model: model?.id ?? null, effort: current?.effort ?? 'normal'};
    const next = levelSetFor(provider.provider, model ? withExtra(model, provider.provider.id, extraReasoning) : null);
    onPick(withLevel(base, fitLevel(levelId, next, model)), scope);
  };
  const setLevel = (id: string) => {
    setWanted(id);
    if (!current || !at.provider?.available) return;      // nothing to apply it to yet: the next tap on a model takes it
    if (offline) {blocked(); return;}
    onPick(withLevel(current, id), scope, true);
  };

  const levelOptions = set.options.map(option => ({value: option.id, label: option.label}));
  const levelSegment = set.kind === 'none' ? null : levelOptions.length > 4
    ? <ChipRow>{levelOptions.map(option => <Chip key={option.value} label={option.label} selected={option.value === levelId} onPress={() => setLevel(option.value)}/>)}</ChipRow>
    : <Segmented options={levelOptions} value={levelId ?? levelOptions[0].value} onChange={setLevel}/>;

  const header = <View style={s.header}>
    {mode ? <View style={s.block}>
      <Text style={s.label}>Режим</Text>
      <Segmented options={[{value: 'agent', label: 'Агент'}, {value: 'plan', label: 'План'}]} value={mode.value} onChange={value => mode.onChange(value as 'agent' | 'plan')}/>
      <Text style={s.hint}>{MODE_HINT[mode.value]}</Text>
    </View> : null}
    {set.kind !== 'none' ? <View style={s.block}>
      <Text style={s.label}>Насколько думать</Text>
      {levelSegment}
    </View> : set.note ? <Text style={s.hint}>{set.note}</Text> : null}
    {showSearch ? <SearchField value={query} onChangeText={setQuery} placeholder="Найти модель"/> : null}
  </View>;

  const footer = <View style={s.footer}>
    {hub ? <View style={s.block}>
      {hub.canSettings ? <>
        <ChipRow>
          <Chip label={hub.voice ? HUB_LABELS.voice : HUB_LABELS.assistant} selected={hubScope === 'purpose'} onPress={() => setHubScope(hubScope === 'purpose' ? null : 'purpose')}/>
          <Chip label={HUB_LABELS.fallback} selected={hubScope === 'default'} onPress={() => setHubScope(hubScope === 'default' ? null : 'default')}/>
        </ChipRow>
        <Text style={s.hint}>{hubScope === 'purpose' ? 'Модель станет общей для ассистента' : hubScope === 'default' ? 'Модель станет общей для всего' : 'Только для этого чата'}</Text>
      </> : null}
      {hub.hasOwn && onAsSettings ? <Pressable accessibilityRole="button" accessibilityLabel="Как в настройках" onPress={onAsSettings} style={s.linkRow}><Icon name="refresh" size={18} color={palette.accent}/><Text style={s.link}>Как в настройках</Text></Pressable> : null}
    </View> : canDefault ? <Pressable accessibilityRole="switch" accessibilityState={{checked: asDefault}} accessibilityLabel="Сделать по умолчанию" onPress={() => setAsDefault(value => !value)} style={s.switchRow}>
      <View style={s.grow}><Text style={s.rowTitle}>Сделать по умолчанию</Text><Text style={s.hint}>{asDefault ? 'Эта модель станет общей для всех чатов' : 'Только для этого чата'}</Text></View>
      <View style={[s.track, asDefault && s.trackOn]}><View style={[s.knob, asDefault && s.knobOn]}/></View>
    </Pressable> : null}
    {has.all && onAction ? <Pressable accessibilityRole="button" accessibilityLabel="Все модели и провайдеры" onPress={() => onAction('all')} style={s.linkRow}><Text style={s.link}>Все модели и провайдеры</Text><Icon name="chevron-right" size={16} color={palette.accent}/></Pressable> : null}
  </View>;

  const loading = state.loading && !catalog;
  const failed = !!state.error && !catalog;
  return <Sheet visible={visible} onClose={onClose} fixedHeight title={title} subtitle={`сейчас: ${currentText}`} header={header} footer={footer}>
    {offline ? <Text style={s.hint}>Нет связи. Показаны сохранённые модели.</Text> : null}
    {loading ? <View accessibilityLabel="Загружаем модели"><Skeleton height={44} count={3}/></View> : null}
    {failed ? <View style={s.failed}>
      <Text style={s.rowTitle}>Не удалось загрузить модели</Text>
      <Text style={s.hint}>Выбранное остаётся: {currentText}</Text>
      <Button title="Повторить" icon="refresh" variant="secondary" onPress={state.reload}/>
    </View> : null}
    {catalog && !sections.groups.length && !sections.local.length ? <Text style={s.empty}>{query.trim() ? 'Ничего не найдено' : 'Нет подключённых провайдеров'}</Text> : null}
    {sections.groups.map(group => <Group key={group.provider.id} group={group} current={current} onPick={pick} has={has} onAction={onAction}/>)}
    {sections.local.length ? <View>
      <Text style={s.provider}>Локальные</Text>
      {sections.local.map(group => <Group key={group.provider.id} group={group} current={current} local onPick={pick} has={has} onAction={onAction}/>)}
    </View> : null}
  </Sheet>;
}

const withExtra = (model: ModelCatalogModel, provider: string, extra?: ModelChooserProps['extraReasoning']): ModelCatalogModel => {
  if (model.reasoning || !extra) return model;
  const found = extra(provider, model.id);
  return found ? {...model, reasoning: found} : model;
};

function Group({group, current, local = false, onPick, has, onAction}: {group: ChooserProvider; current: ModelChoice | null; local?: boolean; onPick: (provider: ChooserProvider, model: ModelCatalogModel | null) => void; has: NonNullable<ModelChooserProps['has']>; onAction?: ModelChooserProps['onAction']}) {
  const {provider, models, why, action} = group;
  const off = !!why;
  const showAction = action && onAction && (action.kind === 'login' ? has.login : action.kind === 'limits' ? has.limits : has.login);
  return <View style={s.group}>
    {local ? null : <Text style={[s.provider, off && s.off]}>{provider.label}</Text>}
    {off ? <View style={s.whyRow}>
      <Text style={[s.why, local && {marginLeft: 0}]}>{why}</Text>
      {showAction ? <Pressable accessibilityRole="button" accessibilityLabel={`${action!.label}: ${provider.label}`} hitSlop={6} onPress={() => onAction!(action!.kind)} style={s.actionButton}><Text style={s.link}>{action!.label}</Text></Pressable> : null}
    </View> : null}
    {models.map(model => <ModelRow key={model.id} model={model} dim={off} picked={isCurrentModel(current, provider, model.id)} onPress={off ? undefined : () => onPick(group, model)} local={local ? provider.label : null}/>)}
    {!provider.models.length && !off ? <ModelRowBare title="Модель выбирает провайдер" picked={isCurrentModel(current, provider, null)} onPress={() => onPick(group, null)}/> : null}
  </View>;
}

function ModelRow({model, picked, dim, onPress, local}: {model: ModelCatalogModel; picked: boolean; dim: boolean; onPress?: () => void; local: string | null}) {
  return <Pressable accessibilityRole="button" accessibilityState={{selected: picked, disabled: !onPress}} accessibilityLabel={`${model.name}${model.blurb ? `. ${model.blurb}` : ''}${picked ? '. Выбрано' : ''}`} disabled={!onPress} onPress={onPress} style={({pressed}) => [s.model, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <View style={s.grow}>
      <Text numberOfLines={2} style={[s.rowTitle, dim && s.off]}>{model.name}</Text>
      {model.blurb || local ? <Text numberOfLines={2} style={[s.hint, dim && s.off]}>{local ? `Подключение: ${local}` : model.blurb}</Text> : null}
    </View>
    {picked ? <Icon name="check" size={20} color={palette.accent}/> : null}
  </Pressable>;
}
function ModelRowBare({title, picked, onPress}: {title: string; picked: boolean; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityState={{selected: picked}} accessibilityLabel={`${title}${picked ? '. Выбрано' : ''}`} onPress={onPress} style={({pressed}) => [s.model, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <View style={s.grow}><Text style={s.rowTitle}>{title}</Text></View>
    {picked ? <Icon name="check" size={20} color={palette.accent}/> : null}
  </Pressable>;
}

const s = StyleSheet.create({
  header: {gap: 14, paddingBottom: 8},
  block: {gap: 8},
  label: {fontSize: 14, fontWeight: '600', color: palette.ink},
  hint: {fontSize: 13, lineHeight: 18, color: palette.muted},
  grow: {flex: 1, minWidth: 0},
  group: {marginBottom: 6},
  provider: {fontSize: 14, fontWeight: '600', color: palette.muted, paddingTop: 10, paddingBottom: 2},
  off: {opacity: .5},
  whyRow: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4, minHeight: 36},
  why: {fontSize: 13.5, color: palette.muted, flexShrink: 1},
  actionButton: {minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 8},
  model: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 8, borderRadius: 10},
  rowTitle: {fontSize: 16, lineHeight: 21, color: palette.ink},
  link: {fontSize: 14, fontWeight: '600', color: palette.accent},
  linkRow: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44},
  empty: {fontSize: 14, color: palette.muted, textAlign: 'center', paddingVertical: 24},
  failed: {gap: 10, paddingVertical: 12, alignItems: 'flex-start'},
  footer: {gap: 4, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingTop: 6},
  switchRow: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56},
  track: {width: 46, height: 28, borderRadius: 14, backgroundColor: palette.sunken, padding: 3, justifyContent: 'center'},
  trackOn: {backgroundColor: palette.accent},
  knob: {width: 22, height: 22, borderRadius: 11, backgroundColor: palette.onAccent},
  knobOn: {alignSelf: 'flex-end'},
});
