import React, {useMemo, useState} from 'react';
import {Linking, PixelRatio, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {shortDate, time} from '../../format';
import {IMPORTANCE, TIMELINE_PAGE, addFact, createEntityLink, deleteEntityLink, emptySections, entityKind, entityLinksPath, followUpDate, personMeta, phoneDigits, pickPersonPhoto, removePersonPhoto, sectionsAllEmpty, setPersonPhoto, type EntityKind, type EntityLink, addInteraction, createLink, deleteFact, deleteInteraction, deleteLink, deletePerson, kindOf, linkRelationLabel, normalizePerson, paths, setFollowUp, sortPeople, subline, toMs, updatePerson, type BoardItem, type Interaction, type PersonForm, type PersonLink, type PersonRow} from '../../gora/people';
import {call, errorText, Native} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette, space} from '../../theme';
import {ActionSheet, Avatar, Button, EnterRow, Icon, IconButton, ScreenHeader, StateView, ui, useToast, type IconName} from '../../ui';
import {useMenu, useUndo} from '../../components/Manage';
import {HairRow} from '../../components/HairRow';
import {SectionLabel} from '../../components/Rows';
import {CardSkeleton, SkeletonBlock} from '../../components/Skeleton';
import {NoAccess, ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {delayAfterSheet} from '../../components/Sheet';
import {useCanWrite} from '../../components/ServiceGate';
import {setHideFromHome} from '../../gora/today';
import {useTabs} from '../../tabs';
import {isNote, parentOf} from '../../gora/files';
import {ChatScreen} from '../chat/ChatScreens';
import {NoteEditor} from '../files/NoteEditor';
import {FolderScreen} from '../files/FilesScreens';
import {NoteScreen} from '../spaces/NoteScreen';
import {EntityLinkSheet, FactSheet, FollowUpSheet, InteractionSheet, LinkEditSheet, LinkSheet} from './PeopleSheets';
import {PersonProfileScreen} from './PersonProfile';

type Nav = ReturnType<typeof useNav>;
/** Opens a dossier on the current tab's stack (Home, search, chat links). */
export function openPerson(nav: Nav, id: string) {nav.push(<PersonScreen id={id}/>);}
/** D04-F: the profile page, the one place to edit what is known about a person. */
export function openProfile(nav: Nav, id: string) {nav.push(<PersonProfileScreen id={id}/>);}

const updateInteraction = (id: string, type: string, summary: string, happenedAt: number) => call<Interaction>('people.interactionUpdate', {id, type, summary, happenedAt}, true);
const updateFact = (id: string, title: string, body: string) => call<BoardItem>('people.boardUpdate', {id, title, body}, true);
const updateLink = (id: string, relation: string, note: string) => call<PersonLink>('people.linkUpdate', {id, relation, note: note || null}, true);

type SheetName = '' | 'interaction' | 'fact' | 'followup' | 'link' | 'photo' | 'entity' | 'add';
function monthTitle(ms: number) {return new Date(ms).toLocaleDateString('ru-RU', {month: 'long', year: 'numeric'}).replace(' г.', '').replace(/^./, letter => letter.toUpperCase());}

/** The three actions of D03: a glyph over a word, a hairline between the columns (a 2×2 grid at a large font or 320 dp). */
function ActionColumn({icon, label, onPress, disabled, grid}: {icon: IconName; label: string; onPress: () => void; disabled?: boolean; grid?: boolean}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled: !!disabled}} disabled={disabled} onPress={onPress} style={({pressed}) => [s.action, grid && s.actionGrid, disabled && {opacity: .4}, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <Icon name={icon} size={22} color={palette.ink} strokeWidth={1.7}/><Text numberOfLines={1} style={s.actionText}>{label}</Text>
  </Pressable>;
}
/** A hairline row with its long press menu repeated as accessibility actions (ОП-8). */
function Line({children, label, onPress, onMenu, first}: {children?: never; label: string; onPress?: () => void; onMenu?: () => void; first?: boolean}) {void children; void label; void onPress; void onMenu; void first; return null;}
void Line;

/**
 * D03 «Человек»: header with one «⋯», the card (avatar 72, name, «Друг · важный · контакт 3 дня назад»), Позвонить / Написать / Записать,
 * «Следующий контакт» as one row, then only the sections that have content, each with its own «+»; a new person gets one line
 * «Добавить: факт, связь, привязку…». Phone and email are copied by a tap (calling is the button). A viewer sees the same without «+» and «⋯».
 */
export function PersonScreen({id}: {id: string}) {
  const nav = useNav(), tabs = useTabs(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub');
  const opts = {active, topics: ['people'], cache: false};
  const personRes = useResource<PersonRow | null>(paths.get(id), opts);
  const interRes = useResource<Interaction[]>(paths.interactions(id), opts);
  const boardRes = useResource<BoardItem[]>(paths.board(id), opts);
  const linksRes = useResource<PersonLink[]>(paths.links(id), opts);
  const entityRes = useResource<EntityLink[]>(entityLinksPath(id), opts);
  const listRes = useResource<PersonRow[]>(paths.list, {active, topics: ['people'], cache: false});
  const [sheet, setSheet] = useState<SheetName>(''), [hiddenIds, setHiddenIds] = useState<string[]>([]), [editing, setEditing] = useState<{interaction?: Interaction; fact?: BoardItem; link?: PersonLink} | null>(null);
  const [showAll, setShowAll] = useState(false), [bioOpen, setBioOpen] = useState(false), [readOnly, setReadOnly] = useState(false), [photoOpen, setPhotoOpen] = useState(false);
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const writable = canWrite && !readOnly, grid = PixelRatio.getFontScale() >= 1.3;

  const person = useMemo(() => personRes.data ? normalizePerson(personRes.data) : null, [personRes.data]);
  const [hideOverride, setHideOverride] = useState<boolean | null>(null);
  const hiddenFromHome = hideOverride ?? !!person?.profile.hideFromHome;
  const refused = (failure: unknown) => {if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');} else toast.show(errorText(failure), 'error');};
  async function setHidden(on: boolean) {
    setHideOverride(on);
    try {await setHideFromHome(id, on); invalidate('people');}
    catch (failure) {setHideOverride(!on); refused(failure);}
  }
  const visible = <T extends {id: string}>(list: T[] | null) => (list || []).filter(item => !hiddenIds.includes(item.id));
  const interactions = visible(interRes.data), facts = visible(boardRes.data).filter(item => item.type === 'fact' || item.type === 'note'), links = visible(linksRes.data), entities = visible(entityRes.data);
  const groups = useMemo(() => {
    const out: {key: string; title: string; items: Interaction[]}[] = [];
    for (const item of [...interactions].sort((a, b) => (toMs(b.happenedAt) || 0) - (toMs(a.happenedAt) || 0)).slice(0, showAll ? undefined : TIMELINE_PAGE)) {
      const ms = toMs(item.happenedAt) || 0, title = monthTitle(ms), last = out[out.length - 1];
      if (last && last.title === title) last.items.push(item); else out.push({key: title + out.length, title, items: [item]});
    }
    return out;
  }, [interRes.data, hiddenIds, showAll]); // eslint-disable-line react-hooks/exhaustive-deps
  const candidates = useMemo(() => sortPeople((listRes.data || []).map(normalizePerson)).filter(other => other.id !== id && !links.some(link => link.peerId === other.id)), [listRes.data, linksRes.data, id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function mutate(apply: () => void, run: () => Promise<unknown>, done?: string): Promise<boolean> {
    const before = {p: personRes.data, i: interRes.data, b: boardRes.data, l: linksRes.data, e: entityRes.data};
    apply();
    try {await run(); if (done) toast.show(done); return true;}
    catch (failure) {personRes.setData(() => before.p); interRes.setData(() => before.i); boardRes.setData(() => before.b); linksRes.setData(() => before.l); entityRes.setData(() => before.e); refused(failure); return false;}
    finally {invalidate('people');}
  }
  const strict = async (ok: Promise<boolean>) => {if (!(await ok)) throw new Error('failed');};
  const patchPerson = (patch: Partial<PersonRow>) => personRes.setData(previous => previous && {...previous, ...patch});

  if (personRes.forbidden) return <View style={ui.screen}><ScreenHeader title="Досье" back={nav.pop}/><NoAccess info={personRes.forbidden} section="Досье" onBack={nav.pop}/></View>;
  if (!person) {
    const failed = !!personRes.error && !personRes.data, missing = !personRes.loading && !failed;
    return <View style={ui.screen}>
      <ScreenHeader title="Досье" back={nav.pop}/>
      {failed ? <StateView icon="alert" title="Досье недоступно" detail={personRes.error} action={<Button title="Повторить" variant="secondary" onPress={() => void personRes.reload()}/>}/>
        : missing ? <StateView icon="users" title="Человек не найден" detail="Возможно, запись удалили на другом устройстве." action={<Button title="Назад" variant="secondary" onPress={nav.pop}/>}/>
        : <View style={[ui.content, {gap: 16}]}><View style={{alignItems: 'center', gap: 8}}><SkeletonBlock w={72} h={72} radius={36}/><SkeletonBlock w={160} h={20}/><SkeletonBlock w={220} h={14}/></View><CardSkeleton count={2} height={92}/></View>}
    </View>;
  }

  const open = async (url: string) => {try {await Linking.openURL(url);} catch {toast.show('Не удалось открыть приложение', 'error');}};
  const message = person.email ? () => void open(`mailto:${person.email}`) : person.phone ? () => void open(`sms:${phoneDigits(person.phone)}`) : undefined;
  const copy = (value: string) => {void Native.copyText(value).then(() => toast.show('Скопировано', 'info')).catch(() => {});};

  const logContact = (type: string, summary: string, at: number) => strict(mutate(
    () => {interRes.setData(previous => [{id: `temp-${Date.now()}`, personId: id, type, summary, happenedAt: at}, ...(previous || [])]); patchPerson({lastContactAt: Math.max(at, person.lastContactAt || 0)});},
    () => addInteraction(id, type, summary, at), 'Контакт записан'));
  const addFactNow = (title: string, body: string) => strict(mutate(
    () => boardRes.setData(previous => [{id: `temp-${Date.now()}`, personId: id, type: 'fact', title, body}, ...(previous || [])]), () => addFact(id, title, body), 'Факт добавлен'));
  const changeFollowUp = (at: number | null) => void mutate(() => patchPerson({nextFollowUpAt: at}), () => setFollowUp(id, at), at === null ? 'Напоминание снято' : `Напомню связаться · ${shortDate(at)}`);
  const addLink = (peerId: string, relation: string) => strict(mutate(
    () => {const peer = candidates.find(item => item.id === peerId); linksRes.setData(previous => [{id: `temp-${Date.now()}`, fromPersonId: id, toPersonId: peerId, relation, note: null, direction: 'out', peerId, peerName: peer?.name || '…', peerRelationship: peer?.relationship || 'other'}, ...(previous || [])]);},
    () => createLink(id, peerId, relation), 'Связь добавлена'));
  async function changePhoto(source: 'camera' | 'gallery') {
    let picked;
    try {picked = await pickPersonPhoto(source);} catch (failure) {toast.show(errorText(failure), 'error'); return;}
    if (!picked) return;
    const photo = picked;
    await mutate(() => {}, async () => {const saved = await setPersonPhoto(id, photo.base64, photo.name); patchPerson({photoAssetId: saved.photoAssetId, photoUrl: saved.photoUrl});}, 'Фото обновлено');
  }
  const dropPhoto = () => void mutate(() => patchPerson({photoAssetId: null, photoUrl: null}), () => removePersonPhoto(id), 'Фото удалено');
  const addEntity = async (kind: EntityKind, target: {id: string; label: string}, note: string) => {
    const created = await createEntityLink(id, kind, target.id, note);
    entityRes.setData(previous => [created, ...(previous || []).filter(item => item.id !== created.id)]);
    toast.show('Связано'); invalidate('people');
  };
  function openEntity(link: EntityLink) {
    if (link.missing) {toast.show('Объект удалён — связь можно отвязать'); return;}
    const title = link.label || 'Без названия';
    if (link.kind === 'project') tabs.openProject(link.targetId);
    else if (link.kind === 'chat') nav.push(<ChatScreen chatId={link.targetId} title={title}/>);
    else if (link.kind === 'document') nav.push(<NoteScreen id={link.targetId} spaceId="" title={title}/>);
    else if (isNote(link.targetId)) nav.push(<NoteEditor path={link.targetId}/>);
    else nav.push(<FolderScreen path={parentOf(link.targetId)}/>);
  }
  const editInteraction = (item: Interaction, type: string, summary: string, at: number) => strict(mutate(
    () => interRes.setData(previous => previous && previous.map(entry => entry.id === item.id ? {...entry, type, summary, happenedAt: at} : entry)), () => updateInteraction(item.id, type, summary, at), 'Запись сохранена'));
  const editFact = (item: BoardItem, title: string, body: string) => strict(mutate(
    () => boardRes.setData(previous => previous && previous.map(entry => entry.id === item.id ? {...entry, title, body} : entry)), () => updateFact(item.id, title, body), 'Факт сохранён'));
  const editLink = (item: PersonLink, relation: string, note: string) => strict(mutate(
    () => linksRes.setData(previous => previous && previous.map(entry => entry.id === item.id ? {...entry, relation, note: note || null} : entry)), () => updateLink(item.id, relation, note), 'Связь изменена'));
  function deferDelete(item: {id: string}, label: string, commit: () => Promise<unknown>) {
    setHiddenIds(list => [...list, item.id]);
    undo.deferred(label, commit, () => setHiddenIds(list => list.filter(key => key !== item.id)), () => invalidate('people'));
  }
  const removePerson = () => {const name = person.name; nav.pop(); undo.deferred(`«${name}»`, () => deletePerson(id), () => invalidate('people'), () => invalidate('people'));};
  const editInter = (item: Interaction) => later(() => {setEditing({interaction: item}); setSheet('interaction');});
  const editFactSheet = (item: BoardItem) => later(() => {setEditing({fact: item}); setSheet('fact');});
  const editLinkSheet = (item: PersonLink) => later(() => {setEditing({link: item}); setSheet('link');});
  const interactionMenu = (item: Interaction) => menu.open(kindOf(item.type).label, [{label: 'Изменить', icon: 'edit', onPress: () => editInter(item)}, {label: 'Удалить', icon: 'trash', danger: true, onPress: () => deferDelete(item, 'запись из хронологии', () => deleteInteraction(item.id))}]);
  const factMenu = (item: BoardItem) => menu.open(item.title, [{label: 'Изменить', icon: 'edit', onPress: () => editFactSheet(item)}, {label: 'Удалить', icon: 'trash', danger: true, onPress: () => deferDelete(item, `факт «${item.title}»`, () => deleteFact(item.id))}]);
  const linkMenu = (item: PersonLink) => menu.open(item.peerName, [{label: 'Открыть досье', icon: 'user', onPress: () => openPerson(nav, item.peerId)}, {label: 'Изменить связь', icon: 'edit', onPress: () => editLinkSheet(item)}, {label: 'Убрать связь', icon: 'trash', danger: true, onPress: () => deferDelete(item, `связь с ${item.peerName}`, () => deleteLink(item.id))}]);
  const entityMenu = (item: EntityLink) => menu.open(item.label || entityKind(item.kind).label, [!item.missing && {label: 'Открыть', icon: 'external', onPress: () => openEntity(item)}, {label: 'Отвязать', icon: 'link', danger: true, onPress: () => deferDelete(item, `связь: ${item.label || entityKind(item.kind).label}`, () => deleteEntityLink(item.id))}]);
  const personMenu = () => menu.open(person.name, [
    {label: 'Редактировать профиль', icon: 'edit', onPress: () => later(() => openProfile(nav, id))},
    {label: 'Фото…', icon: 'camera', onPress: () => later(() => setPhotoOpen(true))},
    {label: 'Не предлагать на главной', icon: 'eye-off', selected: hiddenFromHome, onPress: () => void setHidden(!hiddenFromHome)},
    {label: 'Удалить человека', icon: 'trash', danger: true, onPress: removePerson},
  ]);

  const profileRows = ([
    {label: 'Телефон', value: (person.profile.phones?.map(item => item.value) || (person.phone ? [person.phone] : [])).join(', '), copy: true},
    {label: 'Email', value: (person.profile.emails?.map(item => item.value) || (person.email ? [person.email] : [])).join(', '), copy: true},
    {label: 'День рождения', value: person.profile.birthday || ''},
    {label: 'Город', value: person.profile.geography || ''},
    {label: 'Должность', value: person.role}, {label: 'Компания', value: person.company},
    {label: 'Соцсети', value: (person.profile.socials || []).map(item => `${item.network} ${item.handle}`).join(', ')},
    {label: 'Теги', value: person.tags.join(', ')},
  ] as {label: string; value: string; copy?: boolean}[]).filter(row => row.value.trim());
  const bio = [person.profile.bio, person.notes].filter(text => text && text.trim()) as string[];
  const empty = emptySections({profile: profileRows.length + bio.length > 0, facts: facts.length, interactions: interactions.length, links: links.length, entities: entities.length});
  const nothing = sectionsAllEmpty({profile: profileRows.length + bio.length > 0, facts: facts.length, interactions: interactions.length, links: links.length, entities: entities.length});
  const loadingParts = (interRes.loading && !interRes.data) || (boardRes.loading && !boardRes.data);
  const add = (label: string, action: () => void) => writable ? <IconButton name="plus" label={label} size={36} onPress={action}/> : undefined;
  const dueMs = person.nextFollowUpAt, overdue = dueMs !== null && dueMs <= Date.now();
  const meta = personMeta(person);
  const actions = [
    {icon: 'phone' as const, label: 'Позвонить', disabled: !person.phone, onPress: () => void open(`tel:${phoneDigits(person.phone)}`)},
    {icon: 'send' as const, label: 'Написать', disabled: !message, onPress: () => message?.()},
    ...(writable ? [{icon: 'check-circle' as const, label: 'Записать', disabled: false, onPress: () => {setEditing(null); setSheet('interaction');}}] : []),
  ];

  return <View style={ui.screen}>
    <ScreenHeader title={person.name} subtitle={subline(person)} back={nav.pop} action={writable ? <IconButton name="more" label="Ещё" onPress={personMenu}/> : undefined}/>
    <ScrollView contentContainerStyle={{paddingBottom: 48}} refreshControl={<RefreshControl refreshing={personRes.refreshing} onRefresh={() => {void personRes.reload(); void interRes.reload(); void boardRes.reload(); void linksRes.reload(); void entityRes.reload();}} colors={[palette.accent]} tintColor={palette.accent}/>}>
      <View style={s.hero}>
        <Pressable accessibilityRole={writable ? 'button' : undefined} accessibilityLabel={writable ? 'Фото' : undefined} disabled={!writable} onPress={() => setPhotoOpen(true)}>
          <Avatar name={person.name} size={72} photoId={person.photoAssetId}/>
        </Pressable>
        <Text style={s.name}>{person.name}</Text>
        {meta ? <Text style={s.meta}>{meta}</Text> : null}
      </View>
      <View style={[s.actions, grid && s.actionsGrid]}>{actions.map((item, index) => <React.Fragment key={item.label}>
        {index > 0 && !grid ? <View style={s.actionLine}/> : null}<ActionColumn {...item} grid={grid}/></React.Fragment>)}</View>

      <SectionLabel title="Следующий контакт"/>
      <HairRow first icon="bell" title={dueMs !== null ? followUpDate(dueMs) : 'Не назначен'} line={writable ? (dueMs !== null ? 'Нажмите, чтобы изменить или снять' : 'Назначьте дату, чтобы не забыть связаться') : undefined}
        trailing={overdue ? <Text style={s.overdue}>просрочено</Text> : undefined} onPress={writable ? () => setSheet('followup') : undefined}/>

      {loadingParts ? <View style={s.pad}><CardSkeleton count={2} height={64}/></View> : null}
      {!loadingParts && !empty.profile ? <>
        <SectionLabel title="Профиль"/>
        {profileRows.map((row, index) => <HairRow key={row.label} first={index === 0} title={row.value} line={row.label} lines={3} onPress={row.copy ? () => copy(row.value) : undefined}/>)}
        {bio.map((text, index) => <Pressable key={index} accessibilityRole="button" accessibilityLabel={bioOpen ? 'Свернуть' : 'Показать полностью'} onPress={() => setBioOpen(open => !open)} style={s.bio}><Text numberOfLines={bioOpen ? undefined : 6} style={s.bioText} selectable>{text}</Text>{!bioOpen && text.length > 220 ? <Text style={s.more}>Показать полностью</Text> : null}</Pressable>)}
      </> : null}

      {!empty.facts ? <>
        <SectionLabel title="Факты" count={facts.length} right={add('Добавить факт', () => {setEditing(null); setSheet('fact');})}/>
        {facts.map((item, index) => <EnterRow key={item.id} index={index} scope={`person-${id}`} itemKey={item.id}><HairRow first={index === 0} title={item.title} line={item.body || undefined} lines={2} lineLines={3}
          actions={writable ? [{name: 'edit', label: 'Изменить'}, {name: 'delete', label: 'Удалить'}] : undefined} onAction={name => name === 'edit' ? editFactSheet(item) : deferDelete(item, `факт «${item.title}»`, () => deleteFact(item.id))}
          onPress={writable ? () => {setEditing({fact: item}); setSheet('fact');} : undefined} onLongPress={writable ? () => factMenu(item) : undefined}/></EnterRow>)}
      </> : null}

      {!empty.interactions ? <>
        <SectionLabel title="Хронология" count={interactions.length}/>
        {groups.map(group => <View key={group.key}><Text style={s.month}>{group.title}</Text>{group.items.map((item, index) => {
          const kind = kindOf(item.type), at = toMs(item.happenedAt);
          return <HairRow key={item.id} first={index === 0} icon={kind.icon} title={item.summary} lines={3} line={`${kind.label}${at ? ` · ${shortDate(at)}, ${time(at)}` : ''}`}
            actions={writable ? [{name: 'edit', label: 'Изменить'}, {name: 'delete', label: 'Удалить'}] : undefined} onAction={name => name === 'edit' ? editInter(item) : deferDelete(item, 'запись из хронологии', () => deleteInteraction(item.id))}
            onPress={writable ? () => {setEditing({interaction: item}); setSheet('interaction');} : undefined} onLongPress={writable ? () => interactionMenu(item) : undefined}/>;
        })}</View>)}
        {interactions.length > TIMELINE_PAGE && !showAll ? <View style={s.pad}><Button title="Показать ещё" variant="secondary" onPress={() => setShowAll(true)}/></View> : null}
      </> : null}

      {!empty.links ? <>
        <SectionLabel title="Связи" count={links.length} right={add('Добавить связь', () => {setEditing(null); setSheet('link');})}/>
        {links.map((link, index) => <HairRow key={link.id} first={index === 0} leading={<Avatar name={link.peerName} size={36} photoId={listRes.data?.find(row => row.id === link.peerId)?.photoAssetId}/>} title={link.peerName}
          line={`${linkRelationLabel(link.relation)}${link.note ? ` · ${link.note}` : ''}`} chevron label={`${link.peerName}, ${linkRelationLabel(link.relation)}`}
          actions={writable ? [{name: 'edit', label: 'Изменить связь'}, {name: 'delete', label: 'Убрать связь'}] : undefined} onAction={name => name === 'edit' ? editLinkSheet(link) : deferDelete(link, `связь с ${link.peerName}`, () => deleteLink(link.id))}
          onPress={() => openPerson(nav, link.peerId)} onLongPress={writable ? () => linkMenu(link) : undefined}/>)}
      </> : null}

      {!empty.entities ? <>
        <SectionLabel title="Связано" count={entities.length} right={add('Связать с проектом, беседой, документом или файлом', () => setSheet('entity'))}/>
        {entities.map((link, index) => {
          const kind = entityKind(link.kind), name = link.missing ? kind.label : link.label || 'Без названия';
          return <HairRow key={link.id} first={index === 0} icon={kind.icon} title={name} lines={2} line={link.missing ? 'удалён' : link.note || kind.label} chevron={!link.missing} label={`${kind.label}: ${name}${link.missing ? ', удалён' : ''}`}
            actions={writable ? [{name: 'open', label: 'Открыть'}, {name: 'unlink', label: 'Отвязать'}] : [{name: 'open', label: 'Открыть'}]} onAction={name => name === 'open' ? openEntity(link) : deferDelete(link, `связь: ${name}`, () => deleteEntityLink(link.id))}
            onPress={() => openEntity(link)} onLongPress={writable ? () => entityMenu(link) : undefined}/>;
        })}
      </> : null}

      {nothing && !loadingParts && writable ? <View style={{marginTop: 8}}><HairRow first icon="plus" title="Добавить: факт, связь, привязку…" onPress={() => setSheet('add')}/></View> : null}
    </ScrollView>

    <InteractionSheet visible={sheet === 'interaction'} interaction={editing?.interaction ?? null} draftScope={person.id} onClose={() => setSheet('')} onSubmit={editing?.interaction ? (type, summary, at) => editInteraction(editing.interaction!, type, summary, at) : logContact}/>
    <FactSheet visible={sheet === 'fact'} fact={editing?.fact ?? null} draftScope={person.id} onClose={() => setSheet('')} onSubmit={editing?.fact ? (title, body) => editFact(editing.fact!, title, body) : addFactNow}/>
    <LinkEditSheet visible={sheet === 'link' && !!editing?.link} link={editing?.link ?? null} onClose={() => setSheet('')} onSubmit={(relation, note) => editing?.link ? editLink(editing.link, relation, note) : Promise.resolve()}/>
    <FollowUpSheet visible={sheet === 'followup'} current={person.nextFollowUpAt} onClose={() => setSheet('')} onSubmit={changeFollowUp}/>
    <EntityLinkSheet visible={sheet === 'entity'} onClose={() => setSheet('')} onSubmit={addEntity}/>
    <ActionSheet visible={photoOpen} onClose={() => setPhotoOpen(false)} title="Фото" actions={[
      {label: 'Камера', icon: 'camera', onPress: () => void changePhoto('camera')}, {label: 'Галерея', icon: 'image', onPress: () => void changePhoto('gallery')},
      ...(person.photoAssetId ? [{label: 'Удалить фото', icon: 'trash' as IconName, danger: true, onPress: dropPhoto}] : []),
    ]}/>
    <ActionSheet visible={sheet === 'add'} onClose={() => setSheet('')} title="Добавить" actions={[
      {label: 'Факт', icon: 'pen', onPress: () => later(() => {setEditing(null); setSheet('fact');})},
      {label: 'Связь', icon: 'users', onPress: () => later(() => {setEditing(null); setSheet('link');})},
      {label: 'Связать с проектом, беседой, документом…', icon: 'link', onPress: () => later(() => setSheet('entity'))},
      {label: 'Профиль', icon: 'edit', onPress: () => later(() => openProfile(nav, id))},
    ]}/>
    <LinkSheet visible={sheet === 'link' && !editing?.link} candidates={candidates} onClose={() => setSheet('')} onSubmit={addLink}/>
    {menu.sheet}
  </View>;
}
void IMPORTANCE; void updatePerson; void space;
export type {PersonForm};

const s = StyleSheet.create({
  hero: {alignItems: 'center', gap: 4, paddingTop: 8, paddingBottom: 12, paddingHorizontal: 16},
  name: {fontSize: 22, lineHeight: 28, fontWeight: '600', color: palette.ink, textAlign: 'center', marginTop: 6},
  meta: {fontSize: 14, lineHeight: 19, color: palette.muted, textAlign: 'center'},
  actions: {flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line, marginBottom: 8},
  actionsGrid: {flexWrap: 'wrap'},
  action: {flex: 1, minHeight: 64, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4},
  actionGrid: {flexBasis: '50%', flexGrow: 0, width: '50%'},
  actionLine: {width: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginVertical: 10},
  actionText: {fontSize: 13, fontWeight: '600', color: palette.ink},
  overdue: {fontSize: 13, fontWeight: '600', color: palette.ink},
  month: {fontSize: 13, color: palette.muted, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2},
  bio: {paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  bioText: {fontSize: 15, lineHeight: 21, color: palette.text}, more: {fontSize: 13, fontWeight: '600', color: palette.accent, marginTop: 4},
  pad: {paddingHorizontal: 16, paddingVertical: 8},
});
