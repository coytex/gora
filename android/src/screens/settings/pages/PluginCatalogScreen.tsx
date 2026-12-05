import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {procedureMissing} from '../../../gora/capabilities';
import {roleForbidden} from '../../../gora/device-access';
import {isOwner, read} from '../../../gora/settings/access';
import {hostOf, safeHomepage} from '../../../gora/settings/extensions';
import {rpc} from '../../../gora/settings/rpc';
import {badgesOf, CATALOG_PAGE, CATALOG_POLL_MS, catalogBusy, catalogCategories, categoryName, CONFLICT_TEXT, contentsFor, contentsLine, errorLine, filterCatalog, installConfirm, installedFor, installedCount, isBusy, isInstalled, limitNotes, missingLine, moreLabel, removeConfirm, STATE_TEXT, STATE_TONE, stateOf, summaryOf, willNeedLine, worksLine} from '../../../gora/plugins';
import type {CatalogEntry, CatalogStatusEntry, PluginCatalogView, PluginInfo} from '../../../gora/contracts';
import {palette} from '../../../theme';
import {Button, Chip, ChipRow, EmptyState, ErrorState, LinkButton, LoadingState, NoAccess, Pill, SearchField, Sheet, useConfirm, useToast} from '../../../ui';
import {Note, NEEDS_LINK, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess} from '../kit';
import {PluginScreen} from './PluginScreens';

const OLD_SERVER = 'Этот сервер ещё не отдаёт каталог плагинов. Обновите Gora на сервере.';

/** One card of the catalog: name and state, one line of what it does, the badges on their own row, what it brings. A tap opens its sheet. */
export function CatalogCard({entry, status, first, onOpen}: {entry: CatalogEntry; status?: CatalogStatusEntry; first: boolean; onOpen: () => void}) {
  const state = stateOf(status), badges = badgesOf(entry, status);
  return <Pressable accessibilityRole="button" accessibilityLabel={`${entry.name}. ${summaryOf(entry)}`} onPress={onOpen} style={({pressed}) => [st.card, first && st.first, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <View style={st.head}>
      <Text numberOfLines={1} style={st.name}>{entry.name}</Text>
      {state !== 'absent' ? <Pill label={STATE_TEXT[state]} tone={STATE_TONE[state]}/> : null}
    </View>
    <Text numberOfLines={2} style={st.summary}>{summaryOf(entry)}</Text>
    {badges.length ? <View style={st.badges}>{badges.map(badge => <Pill key={badge.id} label={badge.label} tone={badge.id === 'code' ? 'warning' : 'neutral'} icon={badge.id === 'key' ? 'key' : undefined}/>)}</View> : null}
    <Text numberOfLines={1} style={st.contents}>{contentsLine(contentsFor(entry, status))}</Text>
  </Pressable>;
}

/** The sheet of an entry: what it is, what it brings and where it does not fully work, where it comes from; install or remove below. */
export function CatalogSheet({entry, status, installed, canChange, offline, onClose, onInstall, onRemove, onOpenInstalled}: {entry: CatalogEntry | null; status?: CatalogStatusEntry; installed?: PluginInfo; canChange: boolean; offline: boolean; onClose: () => void; onInstall: (entry: CatalogEntry) => void; onRemove: (entry: CatalogEntry) => void; onOpenInstalled: (plugin: PluginInfo) => void}) {
  const last = useRef<CatalogEntry | null>(null);
  if (entry) last.current = entry;
  const shown = entry ?? last.current;
  const toast = useToast();
  if (!shown) return <Sheet visible={false} onClose={onClose}><View/></Sheet>;
  const state = stateOf(status), contents = contentsFor(shown, status), notes = limitNotes(contents), badges = badgesOf(shown, status), home = safeHomepage(shown.homepage);
  const need = missingLine(status?.missingVariables) ?? willNeedLine(contents?.variables), failure = state === 'error' ? errorLine(status?.error) : null;
  const source = [shown.repo, shown.commit ? shown.commit.slice(0, 7) : '', shown.license ?? ''].filter(Boolean).join(' · ');
  const action = !canChange ? null : isInstalled(state) && state !== 'outdated' ? null : <Button title={state === 'outdated' ? 'Обновить' : state === 'error' ? 'Повторить' : isBusy(state) ? STATE_TEXT[state] : 'Установить'} size="lg" loading={isBusy(state)} disabled={isBusy(state) || state === 'conflict' || offline} onPress={() => onInstall(shown)}/>;
  return <Sheet visible={!!entry} onClose={onClose} title={shown.name} subtitle={[shown.version ? `версия ${shown.version}` : '', shown.author ?? '', categoryName(shown.category)].filter(Boolean).join(' · ')}
    footer={<View style={st.footer}>
      {action}
      {canChange && isInstalled(state) ? <Button title="Удалить" variant="secondary" size="lg" disabled={offline} onPress={() => onRemove(shown)}/> : null}
      {canChange && state === 'error' ? <Button title="Удалить" variant="secondary" size="lg" disabled={offline} onPress={() => onRemove(shown)}/> : null}
      {canChange && installed ? <Button title="Настройки плагина" variant="ghost" size="lg" onPress={() => onOpenInstalled(installed)}/> : null}
      {!canChange ? <Text style={st.footNote}>Ставить и удалять плагины может только владелец</Text> : offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    </View>}>
    <View style={st.body}>
      <Text style={st.desc}>{summaryOf(shown)}</Text>
      {badges.length ? <View style={st.badges}>{badges.map(badge => <Pill key={badge.id} label={badge.label} tone={badge.id === 'code' ? 'warning' : 'neutral'} icon={badge.id === 'key' ? 'key' : undefined}/>)}</View> : null}
      <View style={st.block}><Text style={st.label}>Что внутри</Text><Text style={st.text}>{contentsLine(contents)}</Text><Text style={st.muted}>{worksLine(contents)}</Text></View>
      {notes.length ? <View style={st.block}><Text style={st.label}>Ограничения</Text>{notes.map(note => <Text key={note} style={st.muted}>{note}</Text>)}</View> : null}
      {need ? <Text style={st.text}>{need}</Text> : null}
      {state === 'conflict' ? <Text style={st.muted}>{CONFLICT_TEXT}</Text> : null}
      {failure ? <Text style={st.error}>{failure}</Text> : null}
      <View style={st.block}><Text style={st.label}>Источник</Text><Text style={st.text}>{source}</Text>
        {home ? <LinkButton title={hostOf(home)} onPress={() => void Linking.openURL(home).catch(() => toast.show('Не удалось открыть браузер', 'error'))}/> : null}</View>
    </View>
  </Sheet>;
}

/**
 * «Каталог плагинов»: what the server can install for the agents, from its own allow-list. Search, categories, a card each, a sheet with
 * the contents, the limits and the source. Install and remove ask first (what runs, or that nobody knows) and belong to the owner; the
 * list follows an install in progress every two seconds. A server without the catalog says so in one sentence.
 */
export function PluginCatalogScreen() {
  const nav = useNav(), active = useScreenActive(), link = useLink(), toast = useToast(), confirm = useConfirm(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Каталог плагинов', 'settings');
  const [query, setQuery] = useState(''), [category, setCategory] = useState('all'), [shown, setShown] = useState(CATALOG_PAGE), [openId, setOpenId] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const catalog = useResource<PluginCatalogView>(guard ? null : rpcPath('plugins.catalog', {}), {active: active && !guard, cache: false});
  const status = useResource<Record<string, CatalogStatusEntry>>(guard ? null : rpcPath('plugins.catalogStatus', {}), {active: active && !guard, cache: false, poll: polling ? CATALOG_POLL_MS : undefined, topics: ['plugins']});
  const plugins = useResource<PluginInfo[]>(guard ? null : rpcPath('plugins.list', {}), {active: active && !guard, cache: false, topics: ['plugins']});
  const busy = catalogBusy(status.data), wasBusy = useRef(false);
  useEffect(() => {setPolling(busy);}, [busy]);
  useEffect(() => {if (wasBusy.current && !busy) invalidate('plugins'); wasBusy.current = busy;}, [busy]);
  useEffect(() => {setShown(CATALOG_PAGE);}, [query, category]);
  const items = catalog.data?.items ?? [], canChange = access.canWrite('settings') && isOwner();
  const categories = useMemo(() => catalogCategories(items), [items]);
  const list = useMemo(() => filterCatalog(items, status.data, query, category), [items, status.data, query, category]);
  if (guard) return guard;
  if (catalog.forbidden && !catalog.data) return <SettingsPage title="Каталог плагинов"><NoAccess info={catalog.forbidden} section="Настройки"/></SettingsPage>;
  const old = !catalog.data && !!catalog.code && procedureMissing({code: catalog.code});
  const open = openId ? items.find(item => item.entry.id === openId)?.entry ?? null : null;
  const start = async (entry: CatalogEntry, kind: 'install' | 'remove') => {
    try {await rpc(kind === 'install' ? 'plugins.catalogInstall' : 'plugins.catalogRemove', {id: entry.id}); toast.show(kind === 'install' ? 'Устанавливаем…' : 'Удаляем…', 'info'); setPolling(true); await status.reload();}
    catch (error) {toast.show(roleForbidden(error) ? 'Недостаточно прав: ставить плагины может только владелец' : procedureMissing(error) ? 'Обновите Gora на сервере' : errorText(error), 'error');}
  };
  const ask = (entry: CatalogEntry, kind: 'install' | 'remove') => {
    setOpenId(null);
    const text = kind === 'install' ? installConfirm(entry, stateOf(status.data?.[entry.id])) : removeConfirm(entry);
    confirm.ask({...text, danger: kind === 'remove', onConfirm: () => void start(entry, kind)});
  };
  return <SettingsPage title="Каталог плагинов" subtitle={installedCount(status.data) ? `${installedCount(status.data)} установлено` : undefined} onRefresh={() => {void catalog.reload(); void status.reload();}} refreshing={catalog.refreshing || status.refreshing}>
    {catalog.loading && !catalog.data ? <LoadingState rows={5} rowHeight={96}/> : null}
    {old ? <Note text={OLD_SERVER}/> : null}
    {catalog.error && !catalog.data && !old ? <ErrorState what="каталог" detail={catalog.error} onRetry={() => void catalog.reload()}/> : null}
    {items.length ? <>
      <View style={st.search}><SearchField value={query} onChangeText={setQuery} placeholder="Найти плагин"/></View>
      <ChipRow>
        <Chip label="Все" selected={category === 'all'} count={items.length} onPress={() => setCategory('all')}/>
        <Chip label="Установлены" selected={category === 'installed'} count={installedCount(status.data)} onPress={() => setCategory('installed')}/>
        {categories.map(item => <Chip key={item.id} label={item.label} selected={category === item.id} count={item.count} onPress={() => setCategory(item.id)}/>)}
      </ChipRow>
      {!list.length ? <EmptyState icon="search" title="Ничего не найдено" hint="Попробуйте другое слово или категорию."/> : null}
      <Section>{list.slice(0, shown).map((item, index) => <CatalogCard key={item.entry.id} first={index === 0} entry={item.entry} status={status.data?.[item.entry.id]} onOpen={() => setOpenId(item.entry.id)}/>)}</Section>
      {list.length > shown ? <View style={st.more}><LinkButton title={moreLabel(list.length - shown)} onPress={() => setShown(count => count + CATALOG_PAGE)}/></View> : null}
      {link.offline ? <Note text={NEEDS_LINK}/> : null}
      {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    </> : null}
    <CatalogSheet entry={open} status={open ? status.data?.[open.id] : undefined} installed={open ? installedFor(plugins.data, open) : undefined} canChange={canChange} offline={link.offline}
      onClose={() => setOpenId(null)} onInstall={entry => ask(entry, 'install')} onRemove={entry => ask(entry, 'remove')}
      onOpenInstalled={plugin => {setOpenId(null); nav.push(<PluginScreen source={plugin.source}/>);}}/>
    {confirm.sheet}
  </SettingsPage>;
}
const st = StyleSheet.create({
  search: {paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8}, more: {paddingHorizontal: 16, paddingVertical: 12, alignItems: 'flex-start'},
  card: {paddingHorizontal: 16, paddingVertical: 14, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, first: {borderTopWidth: 0},
  head: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12}, name: {flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  summary: {fontSize: 14.5, lineHeight: 20, color: palette.ink}, badges: {flexDirection: 'row', flexWrap: 'wrap', gap: 6}, contents: {fontSize: 13, lineHeight: 18, color: palette.muted},
  body: {paddingHorizontal: 16, paddingBottom: 8, gap: 14}, desc: {fontSize: 15, lineHeight: 22, color: palette.ink}, block: {gap: 4},
  label: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted}, text: {fontSize: 15, lineHeight: 21, color: palette.ink}, muted: {fontSize: 13.5, lineHeight: 19, color: palette.muted}, error: {fontSize: 14, lineHeight: 19, color: palette.danger},
  footer: {gap: 8}, footNote: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
});
