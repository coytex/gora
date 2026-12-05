import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import {DatePickerSheet} from '../../components/DatePicker';
import {delayAfterSheet} from '../../components/Sheet';
import {DateTimeField} from '../../components/Manage';
import {addDays, isoDay, longDate} from '../../format';
import {useResource} from '../../api';
import {fm, isNote, parentOf, type FileEntry, type Root} from '../../gora/files';
import {useOverview} from '../../gora/projects';
import {errorText, rpcPath} from '../../native';
import {ENTITY_KINDS, FOLLOW_UP_CHOICES, QUICK_RELATIONSHIPS, documentSearchPath, KINDS, type EntityKind, type LibraryItem, LINK_RELATIONS, linkRelationLabel, relationshipLabel, subline, toMs, type BoardItem, type Interaction, type Person, type PersonLink} from '../../gora/people';
import {palette} from '../../theme';
import {draftKey, fieldsDraft, useDraft} from '../../gora/drafts';
import {DraftLine} from '../../components/DraftLine';
import {Avatar, Button, Chip, ChipRow, Icon, Notice, SearchField, Sheet, StateView, TextField, ui, type IconName} from '../../ui';

const Label = ({text}: {text: string}) => <Text style={ui.label}>{text}</Text>;

/**
 * D04-A «Новый человек»: three fields (Имя, Кто это, Телефон) and one word «Добавить». The rest of the profile is a page (D04-F).
 * A rejection keeps the sheet open with the typed text; the typed form is a draft on the phone until the server took it (ОП-9).
 */
export function QuickPersonSheet({visible, onClose, onSubmit}: {visible: boolean; onClose: () => void; onSubmit: (name: string, relationship: string, phone: string) => Promise<void>}) {
  const [name, setName] = useState(''), [relationship, setRelationship] = useState('other'), [phone, setPhone] = useState(''), [busy, setBusy] = useState(false), [touched, setTouched] = useState(false);
  useEffect(() => {if (visible) {setName(''); setRelationship('other'); setPhone(''); setBusy(false); setTouched(false);}}, [visible]);
  const valid = name.trim().length > 0;
  const draft = useDraft({key: draftKey('person'), active: visible, values: fieldsDraft({name, relationship, phone}), baseline: fieldsDraft({name: '', relationship: 'other', phone: ''}),
    onRestore: saved => {setName(saved.fields.name ?? ''); setRelationship(saved.fields.relationship || 'other'); setPhone(saved.fields.phone ?? '');}, onDiscard: () => {setName(''); setRelationship('other'); setPhone('');}});
  async function submit() {
    setTouched(true); if (!valid || busy) return;
    setBusy(true);
    try {await onSubmit(name.trim(), relationship, phone.trim()); draft.clear(); onClose();} catch {/* the parent already explained the failure */} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Новый человек" subtitle="Остальное можно позже" footer={<Button title="Добавить" loading={busy} onPress={() => void submit()}/>}>
    {draft.unsent ? <DraftLine onSend={() => void submit()} onDiscard={draft.discard} busy={busy}/> : null}
    <TextField label="Имя" value={name} onChangeText={setName} autoFocus autoCapitalize="words" error={touched && !valid ? 'Укажите имя' : undefined}/>
    <Label text="Кто это"/>
    <ChipRow>{QUICK_RELATIONSHIPS.map(item => <Chip key={item.value} label={item.label} selected={relationship === item.value} onPress={() => setRelationship(item.value)}/>)}</ChipRow>
    <TextField label="Телефон" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="Необязательно"/>
  </Sheet>;
}

/**
 * Log a contact (`interaction` null) or edit a timeline entry (2.0.0-beta.15, `people.interactionUpdate`): kind chips,
 * date-time through the shared sheet, notes. `onSubmit(type, summary, happenedAt)` is unchanged for callers.
 */
export function InteractionSheet({visible, interaction = null, draftScope, onClose, onSubmit}: {visible: boolean; interaction?: Interaction | null; /** the person it belongs to: one unsent new contact per person */ draftScope?: string; onClose: () => void; onSubmit: (type: string, summary: string, happenedAt: number) => Promise<void>}) {
  const [kind, setKind] = useState('call'), [notes, setNotes] = useState(''), [when, setWhen] = useState<number>(() => Date.now()), [busy, setBusy] = useState(false);
  useEffect(() => {if (visible) {setKind(interaction?.type || 'call'); setNotes(interaction?.summary ?? ''); setWhen(toMs(interaction?.happenedAt) ?? Date.now()); setBusy(false);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const draft = useDraft({key: draftKey('interaction', interaction?.id ?? (draftScope ? `new-${draftScope}` : null)), active: visible, values: fieldsDraft({kind, notes, when: String(when)}),
    baseline: fieldsDraft({kind: interaction?.type || 'call', notes: interaction?.summary ?? '', when: String(toMs(interaction?.happenedAt) ?? when)}),
    onRestore: saved => {setKind(saved.fields.kind || 'call'); setNotes(saved.fields.notes ?? ''); const at = Number(saved.fields.when); if (Number.isFinite(at) && at > 0) setWhen(at);},
    onDiscard: () => {setKind(interaction?.type || 'call'); setNotes(interaction?.summary ?? ''); setWhen(toMs(interaction?.happenedAt) ?? Date.now());}});
  async function submit() {
    if (busy) return;
    setBusy(true);
    try {await onSubmit(kind, notes.trim() || KINDS.find(item => item.value === kind)!.label, when); draft.clear(); onClose();} catch {/* explained by the parent */} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={interaction ? 'Изменить запись' : 'Записать контакт'} footer={<Button title={interaction ? 'Сохранить' : 'Записать'} icon="check" loading={busy} onPress={() => void submit()}/>}>
    {draft.unsent ? <DraftLine onSend={() => void submit()} onDiscard={draft.discard} busy={busy}/> : null}
    <Label text="Что было"/>
    <ChipRow>{KINDS.map(item => <Chip key={item.value} label={item.label} icon={item.icon} selected={kind === item.value} onPress={() => setKind(item.value)}/>)}</ChipRow>
    <DateTimeField label="Когда" value={when} onChange={value => {if (value !== null) setWhen(value);}}/>
    <TextField label="Заметки" value={notes} onChangeText={setNotes} multiline placeholder="О чём говорили, о чём договорились"/>
  </Sheet>;
}

/** New fact (`fact` null) or edit (2.0.0-beta.15, `people.boardUpdate`). */
export function FactSheet({visible, fact = null, draftScope, onClose, onSubmit}: {visible: boolean; fact?: BoardItem | null; /** the person it belongs to: one unsent new fact per person */ draftScope?: string; onClose: () => void; onSubmit: (title: string, body: string) => Promise<void>}) {
  const [title, setTitle] = useState(''), [body, setBody] = useState(''), [busy, setBusy] = useState(false), [touched, setTouched] = useState(false);
  useEffect(() => {if (visible) {setTitle(fact?.title ?? ''); setBody(fact?.body ?? ''); setBusy(false); setTouched(false);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const draft = useDraft({key: draftKey('fact', fact?.id ?? (draftScope ? `new-${draftScope}` : null)), active: visible, values: fieldsDraft({title, body}), baseline: fieldsDraft({title: fact?.title ?? '', body: fact?.body ?? ''}),
    onRestore: saved => {setTitle(saved.fields.title ?? ''); setBody(saved.fields.body ?? '');}, onDiscard: () => {setTitle(fact?.title ?? ''); setBody(fact?.body ?? '');}});
  async function submit() {
    setTouched(true); if (!title.trim() || busy) return;
    setBusy(true);
    try {await onSubmit(title.trim(), body.trim()); draft.clear(); onClose();} catch {/* explained by the parent */} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={fact ? 'Изменить факт' : 'Новый факт'} subtitle="Любая деталь, которую стоит помнить" footer={<Button title={fact ? 'Сохранить' : 'Добавить факт'} icon={fact ? 'check' : 'plus'} loading={busy} onPress={() => void submit()}/>}>
    {draft.unsent ? <DraftLine onSend={() => void submit()} onDiscard={draft.discard} busy={busy}/> : null}
    <TextField label="Факт" value={title} onChangeText={setTitle} placeholder="Например, не ест глютен" error={touched && !title.trim() ? 'Опишите факт' : undefined}/>
    <TextField label="Подробности" value={body} onChangeText={setBody} multiline/>
  </Sheet>;
}

/** 2.0.0-beta.15: edit an existing relationship link — who they are to this person and a note (`people.linkUpdate`). */
export function LinkEditSheet({visible, link, onClose, onSubmit}: {visible: boolean; link: PersonLink | null; onClose: () => void; onSubmit: (relation: string, note: string) => Promise<void>}) {
  const [relation, setRelation] = useState('friend'), [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {if (visible) {setRelation(link?.relation || 'friend'); setNote(link?.note ?? ''); setBusy(false);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  async function submit() {
    if (busy) return; setBusy(true);
    try {await onSubmit(relation, note.trim()); onClose();} catch {/* explained by the parent */} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Связь" subtitle={link ? `${link.peerName} · ${linkRelationLabel(link.relation)}` : undefined} footer={<Button title="Сохранить" icon="check" loading={busy} onPress={() => void submit()}/>}>
    <Label text="Кем приходится"/>
    <ChipRow>{LINK_RELATIONS.map(item => <Chip key={item.value} label={item.label} selected={relation === item.value} onPress={() => setRelation(item.value)}/>)}</ChipRow>
    <TextField label="Заметка" value={note} onChangeText={setNote} placeholder="Например, «познакомились в универе»"/>
  </Sheet>;
}

/**
 * D04-E «Напомнить связаться»: a choice is the decision, so a chip saves and closes at once (no «Сохранить»). «Выбрать дату…» closes this
 * sheet and opens the date sheet after the exit (one sheet at a time); «Снять» only while a date stands.
 */
export function FollowUpSheet({visible, current, onClose, onSubmit}: {visible: boolean; current: number | null; onClose: () => void; onSubmit: (at: number | null) => void}) {
  const [calendar, setCalendar] = useState(false);
  const pick = (date: Date) => {onClose(); onSubmit(toMs(isoDay(date)));};
  const openCalendar = () => {onClose(); setTimeout(() => setCalendar(true), delayAfterSheet() + 20);};
  return <>
    <Sheet visible={visible} onClose={onClose} title="Напомнить связаться" subtitle={current ? `Сейчас: ${longDate(current)}` : 'Дата не назначена'}>
      <ChipRow>
        {FOLLOW_UP_CHOICES.map(item => <Chip key={item.id} label={item.label} onPress={() => pick(addDays(item.days))}/>)}
        <Chip label="Выбрать дату…" icon="calendar" onPress={openCalendar}/>
        {current !== null ? <Chip label="Снять" icon="close" onPress={() => {onClose(); onSubmit(null);}}/> : null}
      </ChipRow>
    </Sheet>
    <DatePickerSheet visible={calendar} value={current ? new Date(current).toISOString() : null} title="Дата напоминания" allowClear={false}
      onClose={() => setCalendar(false)} onChange={value => {setCalendar(false); if (value) onSubmit(toMs(value));}}/>
  </>;
}

/** Pick another person and the kind of relationship. */
export function LinkSheet({visible, candidates, onClose, onSubmit}: {visible: boolean; candidates: Person[]; onClose: () => void; onSubmit: (personId: string, relation: string) => Promise<void>}) {
  const [relation, setRelation] = useState('friend'), [query, setQuery] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {if (visible) {setRelation('friend'); setQuery(''); setBusy(false);}}, [visible]);
  const shown = useMemo(() => {const q = query.trim().toLocaleLowerCase('ru-RU'); return candidates.filter(person => !q || person.name.toLocaleLowerCase('ru-RU').includes(q)).slice(0, 40);}, [candidates, query]);
  async function choose(person: Person) {
    if (busy) return; setBusy(true);
    try {await onSubmit(person.id, relation); onClose();} catch {/* explained by the parent */} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Новая связь" subtitle="Выберите человека и кем он приходится">
    <ChipRow>{LINK_RELATIONS.map(item => <Chip key={item.value} label={item.label} selected={relation === item.value} onPress={() => setRelation(item.value)}/>)}</ChipRow>
    <SearchField value={query} onChangeText={setQuery} placeholder="Найти человека"/>
    {shown.length ? shown.map(person => <Pressable key={person.id} accessibilityRole="button" accessibilityLabel={`Связать: ${person.name}`} disabled={busy} onPress={() => void choose(person)} style={({pressed}) => [ui.row, {paddingVertical: 8}, pressed && {opacity: .6}]}>
      <Avatar name={person.name} size={40}/>
      <View style={ui.grow}><Text numberOfLines={1} style={ui.rowTitle}>{person.name}</Text><Text numberOfLines={1} style={[ui.rowDetail, {color: palette.muted}]}>{subline(person) || relationshipLabel(person.relationship)}</Text></View>
    </Pressable>) : <StateView icon="users" title="Некого добавить" detail="В досье нет других людей по этому запросу."/>}
  </Sheet>;
}

/* ───────────── «Связать»: project / chat / document / file ───────────── */
type Target = {id: string; label: string};
type ChatRow = {id: string; name: string | null; projectId: string; kind?: string | null};
const norm = (text: string) => text.trim().toLocaleLowerCase('ru-RU');
function useDebounced<T>(value: T, ms: number): T {
  const [out, setOut] = useState(value);
  useEffect(() => {const timer = setTimeout(() => setOut(value), ms); return () => clearTimeout(timer);}, [value, ms]);
  return out;
}
function PickLine({icon, title, detail, selected, onPress}: {icon: IconName; title: string; detail?: string; selected?: boolean; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityState={{selected: !!selected}} accessibilityLabel={title} onPress={onPress} style={({pressed}) => [ui.row, {paddingVertical: 9, paddingHorizontal: 6, borderRadius: 12}, selected && {backgroundColor: palette.accentSoft}, pressed && {opacity: .6}]}>
    <Icon name={icon} size={20} color={selected ? palette.accent : palette.muted}/>
    <View style={ui.grow}><Text numberOfLines={1} style={ui.rowTitle}>{title}</Text>{!!detail && <Text numberOfLines={1} style={[ui.rowDetail, {color: palette.muted}]}>{detail}</Text>}</View>
    {selected ? <Icon name="check" size={18} color={palette.accent}/> : null}
  </Pressable>;
}
const Failed = ({text}: {text: string}) => <StateView icon="alert" title="Не удалось загрузить" detail={text}/>;

function ProjectPicker({visible, selected, onPick}: {visible: boolean; selected: string; onPick: (target: Target) => void}) {
  const res = useOverview(visible, 0), [query, setQuery] = useState('');
  const shown = (res.data || []).filter(project => !norm(query) || norm(project.name).includes(norm(query)));
  return <>
    <SearchField value={query} onChangeText={setQuery} placeholder="Найти проект"/>
    {res.error && !res.data ? <Failed text={res.error}/> : shown.length ? shown.map(project => <PickLine key={project.id} icon="kanban" title={project.name} detail={project.path} selected={selected === project.id} onPress={() => onPick({id: project.id, label: project.name})}/>)
      : <StateView icon="kanban" title={res.loading ? 'Загрузка…' : 'Проектов нет'}/>}
  </>;
}
function ChatPicker({visible, selected, onPick}: {visible: boolean; selected: string; onPick: (target: Target) => void}) {
  const res = useResource<ChatRow[]>(rpcPath('chats.list', {}), {active: visible, topics: ['chats'], cache: false});
  const projects = useResource<{id: string; name: string}[]>(rpcPath('projects.list', {}), {active: visible, topics: ['projects'], cache: false});
  const names = useMemo(() => new Map((projects.data || []).map(project => [project.id, project.name])), [projects.data]);
  const [query, setQuery] = useState('');
  const shown = (res.data || []).filter(chat => chat.kind !== 'hub').filter(chat => !norm(query) || norm(chat.name || '').includes(norm(query)) || norm(names.get(chat.projectId) || '').includes(norm(query))).slice(0, 60);
  return <>
    <SearchField value={query} onChangeText={setQuery} placeholder="Найти чат"/>
    {res.error && !res.data ? <Failed text={res.error}/> : shown.length ? shown.map(chat => {
      const title = chat.name?.trim() || names.get(chat.projectId) || 'Беседа';
      return <PickLine key={chat.id} icon="chat" title={title} detail={chat.kind === 'project' ? 'Чат проекта' : names.get(chat.projectId)} selected={selected === chat.id} onPress={() => onPick({id: chat.id, label: title})}/>;
    }) : <StateView icon="chat" title={res.loading ? 'Загрузка…' : 'Чатов нет'}/>}
  </>;
}
function DocumentPicker({visible, selected, onPick}: {visible: boolean; selected: string; onPick: (target: Target) => void}) {
  const [query, setQuery] = useState(''), debounced = useDebounced(query, 300);
  const res = useResource<{items: LibraryItem[]}>(visible ? documentSearchPath(debounced) : null, {cache: false});
  const items = res.data?.items || [];
  return <>
    <SearchField value={query} onChangeText={setQuery} placeholder="Найти документ"/>
    {res.error && !res.data ? <Failed text={res.error}/> : items.length ? items.map(item => <PickLine key={item.id} icon="file" title={item.title || 'Без названия'} selected={selected === item.id} onPress={() => onPick({id: item.id, label: item.title || 'Без названия'})}/>)
      : <StateView icon="file" title={res.loading ? 'Поиск…' : 'Документов не найдено'}/>}
  </>;
}
function FilePicker({visible, selected, onPick}: {visible: boolean; selected: string; onPick: (target: Target) => void}) {
  const [dir, setDir] = useState('');
  useEffect(() => {if (visible) setDir('');}, [visible]);
  const roots = useResource<Root[]>(visible && !dir ? fm.roots() : null, {cache: false});
  const list = useResource<{path: string; entries: FileEntry[]}>(visible && dir ? fm.list(dir) : null, {cache: false});
  const rootLabels = useResource<Root[]>(visible ? fm.roots() : null, {cache: false});
  const rootOf = (path: string) => path.split('/')[0];
  const crumbs = dir ? [(rootLabels.data || []).find(root => root.id === rootOf(dir))?.label || rootOf(dir), ...dir.split('/').slice(1)].join(' › ') : 'Выберите раздел';
  const err = dir ? list.error && !list.data ? list.error : '' : roots.error && !roots.data ? roots.error : '';
  const entries = [...(list.data?.entries || [])].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'ru') : a.kind === 'dir' ? -1 : 1));
  return <>
    <View style={[ui.row, {gap: 6}]}>
      {!!dir && <Pressable accessibilityRole="button" accessibilityLabel="Вверх" hitSlop={8} onPress={() => setDir(dir.includes('/') ? parentOf(dir) : '')}><Icon name="arrow-left" size={22} color={palette.accent}/></Pressable>}
      <Text numberOfLines={1} style={[ui.rowDetail, ui.grow, {color: palette.muted}]}>{crumbs}</Text>
    </View>
    {err ? <Failed text={err}/> : !dir ? (roots.data || []).map(root => <PickLine key={root.id} icon="folder" title={root.label} onPress={() => setDir(root.id)}/>)
      : entries.length ? entries.map(entry => entry.kind === 'dir' ? <PickLine key={entry.path} icon="folder" title={entry.name} onPress={() => setDir(entry.path)}/>
        : <PickLine key={entry.path} icon={isNote(entry.name) ? 'file' : 'paperclip'} title={entry.name} selected={selected === entry.path} onPress={() => onPick({id: entry.path, label: entry.name})}/>)
      : <StateView icon="folder" title={list.loading ? 'Загрузка…' : 'Папка пуста'}/>}
  </>;
}

/** «Связать»: pick a project / chat / document / file plus an optional note. A rejection keeps the sheet open and shows the server text. */
export function EntityLinkSheet({visible, onClose, onSubmit}: {visible: boolean; onClose: () => void; onSubmit: (kind: EntityKind, target: Target, note: string) => Promise<void>}) {
  const [kind, setKind] = useState<EntityKind>('project'), [target, setTarget] = useState<Target | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {if (visible) {setKind('project'); setTarget(null); setNote(''); setBusy(false); setError('');}}, [visible]);
  const props = {visible, selected: target?.id || '', onPick: (value: Target) => {setTarget(value); setError('');}};
  async function submit() {
    if (!target || busy) return;
    setBusy(true); setError('');
    try {await onSubmit(kind, target, note.trim()); onClose();} catch (failure) {setError(errorText(failure));} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Связать" subtitle={target ? target.label : 'Проект, чат, документ или файл'}
    footer={<Button title="Связать" icon="link" loading={busy} disabled={!target} onPress={() => void submit()}/>}>
    <ChipRow>{ENTITY_KINDS.map(item => <Chip key={item.value} label={item.label} icon={item.icon} selected={kind === item.value} onPress={() => {setKind(item.value); setTarget(null); setError('');}}/>)}</ChipRow>
    {kind === 'project' ? <ProjectPicker {...props}/> : kind === 'chat' ? <ChatPicker {...props}/> : kind === 'document' ? <DocumentPicker {...props}/> : <FilePicker {...props}/>}
    <TextField label="Заметка" value={note} onChangeText={setNote} placeholder="Необязательно, например «работает над этим»"/>
    {!!error && <Notice text={error} tone="error"/>}
  </Sheet>;
}
