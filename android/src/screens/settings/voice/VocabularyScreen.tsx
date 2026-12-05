import React, {useEffect, useMemo, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {ListSkeleton} from '../../../components/Skeleton';
import type {VocabularyWire} from '../../../gora/contracts';
import {roleForbidden} from '../../../gora/device-access';
import {read} from '../../../gora/settings/access';
import {rpc} from '../../../gora/settings/rpc';
import {VOCAB_EMPTY, VOCAB_MISSING, parseAliases, vocabMatches, vocabularyMissing} from '../../../gora/settings/voice-page';
import {AUTO_SOURCES, SOURCE_LABEL, removable, type VocabularySource} from '../../../gora/vocabulary';
import {animateLayout} from '../../../motion';
import {errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {palette, radius} from '../../../theme';
import {Button, ErrorState, HairRow, IconButton, NoAccess, SearchField, Sheet, StateView, TextField, useToast, type IconName} from '../../../ui';
import {Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';

const SOURCE_ICON: Record<VocabularySource, IconName> = {user: 'bookmark', dossier: 'user', projects: 'folder', boards: 'kanban', habits: 'repeat'};
const byTerm = (a: VocabularyWire, b: VocabularyWire) => a.term.localeCompare(b.term, 'ru');

/**
 * C41 «Словарь»: words and names Gora should know by ear. Own words are added and removed (a removal is undone from its toast);
 * words the server gathers from dossiers, projects, boards and habits are read-only groups, collapsed.
 */
export function VocabularyScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Словарь', 'settings');
  const res = useResource<VocabularyWire[] | null>(rpcPath('voice.vocabulary.list', {}), {active: active && !guard});
  const [query, setQuery] = useState(''), [open, setOpen] = useState<Set<VocabularySource>>(new Set()), [adding, setAdding] = useState(false);
  const [items, setItems] = useState<VocabularyWire[] | null>(null);
  useEffect(() => {if (res.data !== undefined && res.data !== null) setItems(res.data); else if (res.data === null && !res.loading && !res.error) setItems([]);}, [res.data, res.loading, res.error]);
  const needle = query.trim().toLowerCase(), can = access.canWrite('settings') && !link.offline;
  const mine = useMemo(() => (items ?? []).filter(item => item.source === 'user' && vocabMatches(item, needle)).sort(byTerm), [items, needle]);
  const auto = useMemo(() => AUTO_SOURCES.map(source => ({source, items: (items ?? []).filter(item => item.source === source && vocabMatches(item, needle)).sort(byTerm)})).filter(group => group.items.length), [items, needle]);
  if (guard) return guard;
  if (res.forbidden && !items) return <SettingsPage title="Словарь"><NoAccess info={res.forbidden} section="Настройки"/></SettingsPage>;

  const missing = !items && vocabularyMissing(res.code), failure = (error: unknown) => roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : vocabularyMissing((error as {code?: string})?.code) ? VOCAB_MISSING : errorText(error);
  const add = async (term: string, aliases: string[]) => {
    const item = await rpc('voice.vocabulary.add', {term, aliases});
    animateLayout(); setItems(previous => [...(previous ?? []).filter(existing => existing.id !== item.id), item]);
  };
  const remove = async (item: VocabularyWire) => {
    try {
      await rpc('voice.vocabulary.remove', {id: item.id});
      animateLayout(); setItems(previous => (previous ?? []).filter(existing => existing.id !== item.id));
      toast.show('Убрано', 'info', {label: 'Отменить', onPress: () => void add(item.term, item.aliases ?? []).catch(error => toast.show(failure(error), 'error'))});
    } catch (error) {toast.show(failure(error), 'error');}
  };
  const toggle = (source: VocabularySource) => {animateLayout(); setOpen(previous => {const next = new Set(previous); if (next.has(source)) next.delete(source); else next.add(source); return next;});};
  const reload = () => void res.reload();

  return <SettingsPage title="Словарь" onRefresh={reload} refreshing={res.refreshing}
    action={items && can ? <IconButton name="plus" label="Добавить слово" onPress={() => setAdding(true)}/> : undefined}>
    {res.loading && !items && !missing ? <ListSkeleton count={6} rowHeight={56} round={false} style={st.skeleton}/> : null}
    {missing ? <StateView icon="bookmark" title={VOCAB_MISSING} detail="Имена, термины и названия, которые Gora должна узнавать на слух, будут храниться на вашем сервере." action={<Button title="Проверить ещё раз" variant="secondary" icon="refresh" onPress={reload}/>}/> : null}
    {res.error && !items && !missing ? <ErrorState what="словарь" detail={res.error} onRetry={reload}/> : null}
    {items ? <>
      <View style={st.search}><SearchField value={query} onChangeText={setQuery} placeholder="Поиск по словарю"/></View>
      <Section title={`Мои слова${mine.length ? ` · ${mine.length}` : ''}`} note="Gora подстраивает распознавание под эти слова. Укажите, как слово обычно слышится, и Gora поймёт его в следующий раз.">
        {mine.map((item, index) => <HairRow key={item.id} first={index === 0} title={item.term} line={item.aliases?.length ? `Слышится как: ${item.aliases.join(', ')}` : undefined} lines={2} lineLines={3}
          trailing={removable(item) && can ? <IconButton name="trash" label={`Убрать «${item.term}»`} size={44} color={palette.muted} onPress={() => void remove(item)}/> : undefined}/>)}
        {!mine.length ? <View style={st.empty}>
          <Text style={st.emptyText}>{needle ? 'Ничего не найдено' : VOCAB_EMPTY}</Text>
          {!needle && can ? <Button title="Добавить слово" icon="plus" size="sm" variant="secondary" onPress={() => setAdding(true)}/> : null}
        </View> : null}
      </Section>
      {auto.length ? <Section title="Из ваших данных" note="Собирается сервером из досье, проектов, досок и привычек, изменяется там же. Контакты остаются на телефоне.">
        {auto.map((group, index) => <View key={group.source}>
          <HairRow first={index === 0} icon={SOURCE_ICON[group.source]} title={SOURCE_LABEL[group.source]} value={String(group.items.length)} label={`${SOURCE_LABEL[group.source]}, ${group.items.length}, ${open.has(group.source) ? 'развёрнуто' : 'свёрнуто'}`}
            chevron onPress={() => toggle(group.source)}/>
          {open.has(group.source) ? <View style={st.terms}>{group.items.map(item => <View key={item.id} style={st.term}><Text style={st.termText}>{item.term}</Text></View>)}</View> : null}
        </View>)}
      </Section> : null}
      {link.offline ? <Note text={NEEDS_LINK}/> : null}
      {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    </> : null}
    <AddWordSheet visible={adding} onClose={() => setAdding(false)} onAdd={async (term, aliases) => {try {await add(term, aliases); toast.show('Добавлено в словарь'); return null;} catch (error) {return failure(error);}}}/>
  </SettingsPage>;
}

function AddWordSheet({visible, onClose, onAdd}: {visible: boolean; onClose: () => void; onAdd: (term: string, aliases: string[]) => Promise<string | null>}) {
  const [term, setTerm] = useState(''), [aliases, setAliases] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {if (visible) {setTerm(''); setAliases(''); setError('');}}, [visible]);
  const submit = async () => {
    const value = term.trim();
    if (value.length < 2) {setError('Введите хотя бы два символа'); return;}
    setBusy(true); setError('');
    const problem = await onAdd(value, parseAliases(aliases, value));
    setBusy(false);
    if (problem) setError(problem); else onClose();
  };
  return <Sheet visible={visible} onClose={onClose} title="Новое слово" subtitle="Имя, термин или название" footer={<Button title="Добавить" size="lg" loading={busy} disabled={term.trim().length < 2} onPress={() => void submit()}/>}>
    <TextField label="Слово" value={term} onChangeText={setTerm} placeholder="Например: Гора" autoFocus autoCorrect={false} maxLength={80} returnKeyType="next" error={error || undefined}/>
    <TextField label="Как слышится" hint="Через запятую: что Gora понимает вместо этого слова" value={aliases} onChangeText={setAliases} placeholder="Например: гара, кора" autoCorrect={false} maxLength={200} returnKeyType="done" onSubmitEditing={() => void submit()}/>
  </Sheet>;
}

const st = StyleSheet.create({
  skeleton: {paddingHorizontal: 16},
  search: {paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4},
  empty: {paddingHorizontal: 16, paddingVertical: 14, gap: 10, alignItems: 'flex-start'},
  emptyText: {fontSize: 14, lineHeight: 19, color: palette.muted},
  terms: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingLeft: 68, paddingRight: 16, paddingBottom: 12},
  term: {paddingHorizontal: 10, minHeight: 30, borderRadius: radius.pill, backgroundColor: palette.tinted, justifyContent: 'center', maxWidth: '100%'},
  termText: {fontSize: 13.5, color: palette.ink},
});
