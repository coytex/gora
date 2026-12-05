import React, {useMemo, useState} from 'react';
import {Animated, FlatList, PixelRatio, Pressable, RefreshControl, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {count, shortDate} from '../../format';
import {amount, usePress} from '../../motion';
import {DUE_CHIPS, PEOPLE_SEARCH_FROM, createPerson, deletePerson, emptyForm, filterPeople, formFromFields, normalizePerson, paths, personRight, personSecondLine, quickForm, setFollowUp, showPeopleSearch, sortPeople, type Person, type PersonRow} from '../../gora/people';
import {errorText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette, space} from '../../theme';
import {Avatar, Button, EnterRow, IconButton, ResourceView, SearchField, StateView, ui, useToast} from '../../ui';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {HairRow} from '../../components/HairRow';
import {SectionLabel} from '../../components/Rows';
import {useMenu, useUndo} from '../../components/Manage';
import {delayAfterSheet} from '../../components/Sheet';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {useUnsentNew} from '../../gora/drafts';
import {DraftLine} from '../../components/DraftLine';
import {FollowUpSheet, QuickPersonSheet} from './PeopleSheets';
import {openPerson, openProfile} from './PersonScreen';

/** D02 chip of the «Связаться» strip: avatar, name, when. Only Press, nothing is selected. */
function DueChip({person, onPress}: {person: Person; onPress: () => void}) {
  const press = usePress(amount.tapScale), when = person.nextFollowUpAt !== null ? shortDate(person.nextFollowUpAt) : '';
  return <Pressable accessibilityRole="button" accessibilityLabel={`Связаться: ${person.name}`} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    <Animated.View style={[s.chip, {transform: [{scale: press.scale}]}]}>
      <Avatar name={person.name} size={32} photoId={person.photoAssetId}/>
      <View style={{maxWidth: 140}}><Text numberOfLines={1} style={s.chipName}>{person.name}</Text><Text numberOfLines={1} style={s.chipWhen}>{when}</Text></View>
    </Animated.View>
  </Pressable>;
}

/**
 * D02 «Досье»: a large header with the live number, search only from eight people or while a query is typed, the strip «Связаться» (up to
 * eight, no «Все»), hairline rows (avatar 44, name, role or the last contact, the word «пора связаться» in ink), the long press menu with
 * accessibility actions. One «+» in the header; the empty state is the only other place with the same word. A viewer loses «+», «Редактировать»,
 * «Напомнить связаться» and «Удалить».
 */
function PeopleBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const res = useResource<PersonRow[]>(paths.list, {active, topics: ['people'], cache: false});
  const dueRes = useResource<PersonRow[]>(paths.due, {active, topics: ['people'], cache: false});
  const [query, setQuery] = useState(''), [creating, setCreating] = useState(false), [followUp, setFollowUpFor] = useState<Person | null>(null), [hidden, setHidden] = useState<string[]>([]), [readOnly, setReadOnly] = useState(false);
  const all = useMemo(() => sortPeople((res.data || []).map(normalizePerson)).filter(person => !hidden.includes(person.id)), [res.data, hidden]);
  const due = useMemo(() => (dueRes.data || []).map(normalizePerson).filter(person => !hidden.includes(person.id)).slice(0, DUE_CHIPS), [dueRes.data, hidden]);
  const shown = useMemo(() => filterPeople(all, query), [all, query]);
  const writable = canWrite && !readOnly, large = PixelRatio.getFontScale() >= 1.3;
  const unsent = useUnsentNew('person', active && !creating);
  const refused = (failure: unknown) => {if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show('Телефон может только смотреть этот раздел', 'error');} else toast.show(errorText(failure), 'error');};
  async function sendUnsent() {
    const form = formFromFields(emptyForm(), unsent.draft?.fields ?? {});
    if (!form.name.trim()) {setCreating(true); return;}
    try {await createPerson(form); unsent.discard(); invalidate('people'); toast.show('Человек добавлен');} catch (failure) {refused(failure);}
  }
  const reload = () => {void res.reload(); void dueRes.reload();};
  async function create(name: string, relationship: string, phone: string) {
    try {
      const created = await createPerson(quickForm(name, relationship, phone));
      toast.show('Добавлено'); invalidate('people');
      if (created?.id) openPerson(nav, created.id);
    } catch (failure) {refused(failure); throw failure;}
  }
  const remind = (person: Person, at: number | null) => setFollowUp(person.id, at).then(() => {toast.show(at === null ? 'Напоминание снято' : `Напомню связаться · ${shortDate(at)}`); invalidate('people');}).catch(refused);
  const remove = (person: Person) => {
    const unhide = () => setHidden(list => list.filter(id => id !== person.id));
    setHidden(list => [...list, person.id]);
    undo.deferred(`«${person.name}»`, () => deletePerson(person.id), unhide, () => {unhide(); invalidate('people');});
  };
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const actionsFor = (person: Person) => [{name: 'open', label: 'Открыть досье'}, ...(writable ? [{name: 'edit', label: 'Редактировать'}, {name: 'remind', label: 'Напомнить связаться'}, {name: 'delete', label: 'Удалить'}] : [])].map(item => ({...item, person}));
  const run = (person: Person, name: string) => {
    if (name === 'open') openPerson(nav, person.id); else if (name === 'edit') openProfile(nav, person.id); else if (name === 'remind') setFollowUpFor(person); else if (name === 'delete') remove(person);
  };
  const openMenu = (person: Person) => menu.open(person.name, [
    {label: 'Открыть досье', icon: 'user', onPress: () => openPerson(nav, person.id)},
    ...(writable ? [
      {label: 'Редактировать', icon: 'edit' as const, onPress: () => later(() => openProfile(nav, person.id))},
      {label: 'Напомнить связаться', icon: 'bell' as const, onPress: () => later(() => setFollowUpFor(person))},
      {label: 'Удалить', icon: 'trash' as const, danger: true, onPress: () => remove(person)},
    ] : []),
  ]);
  const subtitle = res.data ? count(all.length, 'человек', 'человека', 'человек') : undefined;
  const addButton = writable ? <IconButton name="plus" label="Добавить человека" onPress={() => setCreating(true)}/> : undefined;
  const strip = !query.trim() && due.length > 0 ? <View style={s.strip}>
    <SectionLabel title="Связаться" count={due.length}/>
    <FlatList horizontal data={due} keyExtractor={person => person.id} showsHorizontalScrollIndicator={false} contentContainerStyle={{gap: space.sm, paddingHorizontal: 16}} renderItem={({item}) => <DueChip person={item} onPress={() => openPerson(nav, item.id)}/>}/>
  </View> : null;
  return <View style={ui.screen}>
    <HubHeader title="Досье" subtitle={subtitle} back={nav.pop} actions={addButton} collapsed={head.collapsed}/>
    <ResourceView fill res={res} what="досье" section="Досье" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={6} rowHeight={64}/></View>}
      empty={{icon: 'users', title: 'В досье пока никого', hint: 'Добавьте первого человека.', actionLabel: writable ? 'Добавить человека' : undefined, onAction: writable ? () => setCreating(true) : undefined}}
      isEmpty={list => list.length === 0 && !hidden.length}>
      {() => <FlatList data={shown} keyExtractor={person => person.id} keyboardShouldPersistTaps="handled" onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} contentContainerStyle={{paddingBottom: 110, flexGrow: 1}}
        refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}
        ListHeaderComponent={<>
          {unsent.draft ? <DraftLine onSend={() => void sendUnsent()} onDiscard={unsent.discard}/> : null}
          {showPeopleSearch(all.length, query) ? <View style={s.search}><SearchField value={query} onChangeText={setQuery} placeholder="Имя, компания, тег"/></View> : null}
          {strip}
        </>}
        renderItem={({item, index}) => {
          const right = personRight(item), line = personSecondLine(item), acts = actionsFor(item).map(({name, label}) => ({name, label}));
          return <EnterRow index={index} scope="people" itemKey={item.id}>
            <HairRow first={index === 0} leading={<Avatar name={item.name} size={44} photoId={item.photoAssetId}/>} title={item.name} line={large && right.due ? `${line} · ${right.text}` : line}
              titleStrong trailing={!large && right.text ? <Text style={[s.right, right.due && s.rightDue]}>{right.text}</Text> : undefined}
              label={`${item.name}. ${line}${right.due ? '. Пора связаться' : ''}`} actions={acts} onAction={name => run(item, name)} onPress={() => openPerson(nav, item.id)} onLongPress={() => openMenu(item)}/>
          </EnterRow>;
        }}
        ListEmptyComponent={<StateView icon="search" title="Никого не нашли" detail="Попробуйте другое имя, компанию или тег."/>}/>}
    </ResourceView>
    <QuickPersonSheet visible={creating} onClose={() => setCreating(false)} onSubmit={create}/>
    <FollowUpSheet visible={followUp !== null} current={followUp?.nextFollowUpAt ?? null} onClose={() => setFollowUpFor(null)} onSubmit={at => {if (followUp) void remind(followUp, at);}}/>
    {menu.sheet}
  </View>;
}
export function PeopleScreen() {return <ServiceGate area="hub" section="Досье"><PeopleBody/></ServiceGate>;}
export {PEOPLE_SEARCH_FROM};

const s = StyleSheet.create({
  search: {paddingHorizontal: space.lg, paddingBottom: space.sm},
  strip: {paddingBottom: space.md, gap: 4},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingLeft: 6, paddingRight: 14, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, minHeight: 48},
  chipName: {fontSize: 14, fontWeight: '600', color: palette.ink}, chipWhen: {fontSize: 12, color: palette.muted},
  right: {fontSize: 12, color: palette.muted}, rightDue: {color: palette.ink, fontWeight: '600'},
});
