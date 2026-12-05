import {NativeModules} from 'react-native';
import {invalidate} from '../api';
import {call, rpcPath} from '../native';
import {dayDiff, shortDate} from '../format';
import type {IconName} from '../icons';

/**
 * «Досье» (people CRM): typed helpers over the server `people.*` tRPC router.
 * Wire facts: `people.list` returns raw DB rows (`profile`/`tags` are JSON strings, dates ISO or epoch);
 * `people.get` returns the decoded person (`profile` object, `tags` array). Mutations take epoch ms.
 */
export type PersonProfile = {
  aliases?: string[]; birthday?: string; ageNote?: string;
  phones?: {label?: string; value: string}[]; emails?: {label?: string; value: string}[];
  socials?: {network: string; handle: string; url?: string; label?: string}[];
  addresses?: {kind?: string; label?: string; line?: string; city?: string; country?: string; note?: string}[];
  work?: {title?: string; company?: string; note?: string};
  education?: string; livingSituation?: string; geography?: string; bio?: string;
  /** 2.0.0-beta.15: never suggest this person on Home («Не предлагать на главной»). */
  hideFromHome?: boolean;
};
/** Row as it arrives from `people.list` / `people.get` / `people.followUpsDue`. */
export type PersonRow = {
  id: string; name: string; relationship: string; email?: string | null; phone?: string | null; notes?: string | null;
  profile?: string | PersonProfile | null; tags?: string | string[] | null; importance?: number | null;
  lastContactAt?: unknown; nextFollowUpAt?: unknown; createdAt?: unknown; updatedAt?: unknown;
  photoAssetId?: string | null; photoUrl?: string | null;
  /** `people.list` only. `happenedAt` is a Date on the server → ISO string on the wire. */
  lastInteraction?: {type: string; happenedAt: unknown; summary: string} | null;
};
/** Normalised person: parsed profile/tags, dates as epoch ms. */
export type Person = {
  id: string; name: string; relationship: string; email: string; phone: string; notes: string; profile: PersonProfile; tags: string[];
  importance: number; lastContactAt: number | null; nextFollowUpAt: number | null; role: string; company: string;
  photoAssetId: string | null; lastInteraction: {type: string; happenedAt: number | null; summary: string} | null;
};
export type Interaction = {id: string; personId: string; type: string; summary: string; happenedAt: unknown; createdAt?: unknown};
export type BoardItem = {id: string; personId: string; type: string; title: string; body: string; pinned?: number; sortOrder?: number; createdAt?: unknown};
export type PersonLink = {id: string; fromPersonId: string; toPersonId: string; relation: string; note: string | null; direction: 'out' | 'in'; peerId: string; peerName: string; peerRelationship: string};

export function toMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? (value < 1e11 ? value * 1000 : value) : null;
  if (typeof value === 'string') {const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null;}
  return null;
}
function parseJson<T>(raw: unknown, fallback: T): T {
  if (raw && typeof raw === 'object') return raw as T;
  if (typeof raw !== 'string' || !raw) return fallback;
  try {return JSON.parse(raw) as T;} catch {return fallback;}
}
export function normalizePerson(row: PersonRow): Person {
  const profile = parseJson<PersonProfile>(row.profile, {});
  const tags = parseJson<unknown[]>(row.tags, []).filter((tag): tag is string => typeof tag === 'string');
  return {
    id: row.id, name: row.name || 'Без имени', relationship: row.relationship || 'other',
    email: (profile.emails?.[0]?.value || row.email || '').trim(), phone: (profile.phones?.[0]?.value || row.phone || '').trim(),
    notes: row.notes || '', profile, tags, importance: row.importance || 1,
    lastContactAt: toMs(row.lastContactAt), nextFollowUpAt: toMs(row.nextFollowUpAt),
    role: profile.work?.title?.trim() || '', company: profile.work?.company?.trim() || '',
    photoAssetId: row.photoAssetId || null,
    lastInteraction: row.lastInteraction ? {type: row.lastInteraction.type, happenedAt: toMs(row.lastInteraction.happenedAt), summary: row.lastInteraction.summary || ''} : null,
  };
}

/* ───────────── Labels ───────────── */
export const RELATIONSHIPS: {value: string; label: string}[] = [
  {value: 'family', label: 'Семья'}, {value: 'friend', label: 'Друг'}, {value: 'work', label: 'Работа'},
  {value: 'romantic', label: 'Партнёр'}, {value: 'ex', label: 'Бывший(ая)'}, {value: 'self', label: 'Я'}, {value: 'other', label: 'Другое'},
];
/** D04-A «Кто это» in the order of the spec. */
export const QUICK_RELATIONSHIPS = ['self', 'romantic', 'ex', 'family', 'friend', 'work', 'other'].map(value => RELATIONSHIPS.find(item => item.value === value)!);
export const relationshipLabel = (value: string) => RELATIONSHIPS.find(item => item.value === value)?.label || 'Другое';
export const IMPORTANCE: {value: number; label: string}[] = [{value: 1, label: 'Обычный'}, {value: 2, label: 'Важный'}, {value: 3, label: 'Очень важный'}];
export const KINDS: {value: string; label: string; icon: IconName}[] = [
  {value: 'call', label: 'Звонок', icon: 'phone'}, {value: 'meet', label: 'Встреча', icon: 'users'}, {value: 'message', label: 'Сообщение', icon: 'chat'},
  {value: 'email', label: 'Письмо', icon: 'send'}, {value: 'note', label: 'Другое', icon: 'pen'},
];
export const kindOf = (type: string) => KINDS.find(kind => kind.value === type) || KINDS[KINDS.length - 1];
export const LINK_RELATIONS: {value: string; label: string}[] = [
  {value: 'parent', label: 'Родитель'}, {value: 'child', label: 'Ребёнок'}, {value: 'sibling', label: 'Брат/сестра'}, {value: 'partner', label: 'Партнёр'},
  {value: 'ex', label: 'Бывший'}, {value: 'friend', label: 'Друг'}, {value: 'colleague', label: 'Коллега'}, {value: 'relative', label: 'Родственник'},
  {value: 'acquaintance', label: 'Знакомый'}, {value: 'other', label: 'Другое'},
];
export const linkRelationLabel = (value: string) => LINK_RELATIONS.find(item => item.value === value)?.label || 'Связан';

/** «сегодня», «вчера», «3 дн. назад», «12 окт». */
export function agoLabel(ms: number | null): string {
  if (ms === null) return '';
  const diff = dayDiff(ms);
  if (diff === null) return '';
  if (diff === 0) return 'сегодня'; if (diff === -1) return 'вчера';
  if (diff < 0 && diff > -7) return `${-diff} дн. назад`;
  return shortDate(ms);
}
/** Interaction kind in lower case for list lines: «звонок», «встреча»… unknown kinds are shown as-is. */
const INTERACTION_LABEL: Record<string, string> = {call: 'звонок', meet: 'встреча', message: 'сообщение', email: 'письмо', note: 'заметка'};
export const interactionLabel = (type: string) => INTERACTION_LABEL[type] ?? type;
/** List row second line: «Друг · звонок · 3 дн. назад»; without interactions falls back to the old `fallback` text. */
export function personLine(person: Person, fallback: string): string {
  const last = person.lastInteraction;
  if (!last) return fallback;
  return [relationshipLabel(person.relationship), interactionLabel(last.type), agoLabel(last.happenedAt)].filter(Boolean).join(' · ');
}
export const isDue = (person: Person, now = Date.now()) => person.nextFollowUpAt !== null && person.nextFollowUpAt <= now;
/** Follow-up due first (oldest first), then most recent contact, then name. */
export function sortPeople(list: Person[]): Person[] {
  const now = Date.now();
  return [...list].sort((a, b) => {
    const da = isDue(a, now), db = isDue(b, now);
    if (da !== db) return da ? -1 : 1;
    if (da && db) return (a.nextFollowUpAt as number) - (b.nextFollowUpAt as number);
    const ca = a.lastContactAt ?? -1, cb = b.lastContactAt ?? -1;
    if (ca !== cb) return cb - ca;
    return a.name.localeCompare(b.name, 'ru');
  });
}
export const subline = (person: Person) => [person.role, person.company].filter(Boolean).join(' · ') || relationshipLabel(person.relationship);

/* ───────────── Form ───────────── */
export type PersonForm = {name: string; relationship: string; importance: number; phone: string; email: string; title: string; company: string; birthday: string; geography: string; bio: string; notes: string; tags: string};
export const emptyForm = (): PersonForm => ({name: '', relationship: 'other', importance: 1, phone: '', email: '', title: '', company: '', birthday: '', geography: '', bio: '', notes: '', tags: ''});
/** The form as text fields (a draft stores text) and back: unknown or missing fields keep the base value, `importance` is a number again. */
export const formFields = (form: PersonForm): Record<string, string> => Object.fromEntries(Object.entries(form).map(([key, value]) => [key, String(value)]));
export const formFromFields = (base: PersonForm, fields: Record<string, string>): PersonForm => {
  const next: PersonForm = {...base};
  for (const key of Object.keys(base) as (keyof PersonForm)[]) {
    const value = fields[key];
    if (typeof value !== 'string') continue;
    if (key === 'importance') {const n = Number(value); if (Number.isFinite(n)) next.importance = n;} else (next as Record<string, unknown>)[key] = value;
  }
  return next;
};
export const formFromPerson = (person: Person): PersonForm => ({
  name: person.name, relationship: person.relationship, importance: person.importance, phone: person.phone, email: person.email,
  title: person.profile.work?.title || '', company: person.profile.work?.company || '', birthday: person.profile.birthday || '', geography: person.profile.geography || '',
  bio: person.profile.bio || '', notes: person.notes, tags: person.tags.join(', '),
});
const splitTags = (text: string) => [...new Set(text.split(/[,;\n]/).map(tag => tag.trim()).filter(Boolean))];
const replacePrimary = (list: {label?: string; value: string}[] | undefined, value: string) => {
  const rest = (list || []).slice(1), first = list?.[0];
  return value ? [{...(first || {label: 'primary'}), value}, ...rest] : rest;
};

/* ───────────── Resource paths ───────────── */
export const paths = {
  list: rpcPath('people.list'), due: rpcPath('people.followUpsDue'),
  get: (id: string) => rpcPath('people.get', {id}), interactions: (personId: string) => rpcPath('people.interactionsList', {personId}),
  board: (personId: string) => rpcPath('people.boardList', {personId}), links: (personId: string) => rpcPath('people.linksList', {personId}),
};

/* ───────────── Mutations ───────────── */
export const createPerson = (form: PersonForm) => call<PersonRow>('people.create', {
  name: form.name.trim(), relationship: form.relationship, importance: form.importance, tags: splitTags(form.tags), notes: form.notes.trim(),
  ...(form.phone.trim() ? {phone: form.phone.trim()} : {}), ...(form.email.trim() ? {email: form.email.trim()} : {}),
  profile: {
    ...(form.title.trim() || form.company.trim() ? {work: {...(form.title.trim() ? {title: form.title.trim()} : {}), ...(form.company.trim() ? {company: form.company.trim()} : {})}} : {}),
    ...(form.birthday.trim() ? {birthday: form.birthday.trim()} : {}), ...(form.geography.trim() ? {geography: form.geography.trim()} : {}), ...(form.bio.trim() ? {bio: form.bio.trim()} : {}),
  },
}, true);
export const updatePerson = (person: Person, form: PersonForm) => call<PersonRow | null>('people.update', {
  id: person.id, name: form.name.trim(), relationship: form.relationship, importance: form.importance, tags: splitTags(form.tags), notes: form.notes.trim(),
  profile: {
    phones: replacePrimary(person.profile.phones?.length ? person.profile.phones : person.phone ? [{value: person.phone, label: 'primary'}] : undefined, form.phone.trim()),
    emails: replacePrimary(person.profile.emails?.length ? person.profile.emails : person.email ? [{value: person.email, label: 'primary'}] : undefined, form.email.trim()),
    work: {...person.profile.work, title: form.title.trim(), company: form.company.trim()},
    birthday: form.birthday.trim(), geography: form.geography.trim(), bio: form.bio.trim(),
  },
}, true);
export const setFollowUp = (id: string, at: number | null) => call('people.update', {id, nextFollowUpAt: at}, true);
export const deletePerson = (id: string) => call('people.delete', {id}, true);
export const addInteraction = (personId: string, type: string, summary: string, happenedAt: number) => call<Interaction>('people.interactionAdd', {personId, type, summary, happenedAt}, true);
export const deleteInteraction = (id: string) => call('people.interactionDelete', {id}, true);
export const addFact = (personId: string, title: string, body: string) => call('people.createFact', {personId, title, ...(body ? {body} : {})}, true);
export const deleteFact = (id: string) => call('people.boardDelete', {id}, true);
export const createLink = (fromPersonId: string, toPersonId: string, relation: string) => call<PersonLink>('people.linkCreate', {fromPersonId, toPersonId, relation}, true);
export const deleteLink = (id: string) => call('people.linkDelete', {id}, true);

/** Call after anything that changes the dossier (e.g. an assistant run with a `people` tool call). */
export const refreshPeople = () => invalidate('people');

/* ───────────── Photo ───────────── */
export type PersonPhotoResult = {personId: string; photoAssetId: string | null; photoUrl: string | null};
/** Camera/gallery photo for a person: JPEG ≤ 1024 px (q≈88) as base64, or null when cancelled. */
export async function pickPersonPhoto(source: 'camera' | 'gallery'): Promise<{name: string; base64: string; width: number; height: number} | null> {
  const native = NativeModules.GoraNative as {personPhoto?: (source: string) => Promise<string | null>} | undefined;
  if (!native?.personPhoto) throw new Error('Фото недоступно на этом устройстве');
  const text = await native.personPhoto(source);
  if (!text) return null;
  try {return JSON.parse(text);} catch {return null;}
}
export const setPersonPhoto = (personId: string, dataBase64: string, name?: string) => call<PersonPhotoResult>('people.photoSet', {personId, dataBase64, mime: 'image/jpeg', ...(name ? {name} : {})}, true);
export const removePersonPhoto = (personId: string) => call<PersonPhotoResult>('people.photoRemove', {personId}, true);

/* ───────────── Links to projects / chats / documents / files ───────────── */
export type EntityKind = 'project' | 'chat' | 'document' | 'file';
/** `people.entityLinksList` / `getDossier().entityLinks`. */
export type EntityLink = {id: string; personId: string; kind: EntityKind; targetId: string; label: string | null; spaceId: string | null; missing: boolean; note: string | null; createdAt: number};
export const ENTITY_KINDS: {value: EntityKind; label: string; icon: IconName}[] = [
  {value: 'project', label: 'Проект', icon: 'kanban'}, {value: 'chat', label: 'Беседа', icon: 'chat'},
  {value: 'document', label: 'Документ', icon: 'file'}, {value: 'file', label: 'Файл', icon: 'folder'},
];
export const entityKind = (kind: string) => ENTITY_KINDS.find(item => item.value === kind) || ENTITY_KINDS[0];
export const entityLinksPath = (personId: string) => rpcPath('people.entityLinksList', {personId});
export const createEntityLink = (personId: string, kind: EntityKind, targetId: string, note?: string) => call<EntityLink>('people.entityLinkCreate', {personId, kind, targetId, ...(note ? {note} : {})}, true);
export const deleteEntityLink = (id: string) => call<{deleted: boolean}>('people.entityLinkDelete', {id}, true);
/** Document search for the «Связать» sheet (`spaceLibrary.overview({query})`). */
export type LibraryItem = {id: string; title: string; spaceId: string; updatedAt?: unknown};
export const documentSearchPath = (query: string) => rpcPath('spaceLibrary.overview', {view: 'all', limit: 30, ...(query.trim() ? {query: query.trim()} : {})});

/* ───────────── D02/D03 rules (plan 2.0, area D) ───────────── */
/** D02: the search field is noise on a short list: shown from 8 people, or while a query is typed. */
export const PEOPLE_SEARCH_FROM = 8;
export const showPeopleSearch = (total: number, query: string) => total >= PEOPLE_SEARCH_FROM || query.trim().length > 0;
/** D02: name, company, role, tags and the kind of tie, matched locally. */
export function filterPeople(list: Person[], query: string): Person[] {
  const q = query.trim().toLocaleLowerCase('ru-RU');
  if (!q) return list;
  return list.filter(person => [person.name, person.company, person.role, person.tags.join(' '), relationshipLabel(person.relationship)].join(' ').toLocaleLowerCase('ru-RU').includes(q));
}
/** D02 strip «Связаться»: at most eight chips, the rest is in the list with the same words. */
export const DUE_CHIPS = 8;
/** D02 second line: «роль · компания», else «последнее: звонок, 3 дня назад», else the tie. */
export function personSecondLine(person: Person): string {
  const work = [person.role, person.company].filter(Boolean).join(' · ');
  if (work) return work;
  const last = person.lastInteraction;
  if (last) return `последнее: ${interactionLabel(last.type)}${last.happenedAt !== null ? `, ${agoLabel(last.happenedAt)}` : ''}`;
  return relationshipLabel(person.relationship);
}
/** D02 right column: the word «пора связаться» or the date of the next contact (empty when none). */
export function personRight(person: Person, now = Date.now()): {text: string; due: boolean} {
  if (person.nextFollowUpAt === null) return {text: '', due: false};
  if (isDue(person, now)) return {text: 'пора связаться', due: true};
  return {text: shortDate(person.nextFollowUpAt), due: false};
}
/** D03: «Друг · важный · контакт 3 дня назад». */
export function personMeta(person: Person): string {
  const importance = person.importance > 1 ? IMPORTANCE.find(item => item.value === person.importance)?.label.toLowerCase() ?? '' : '';
  return [relationshipLabel(person.relationship), importance, person.lastContactAt !== null ? `контакт ${agoLabel(person.lastContactAt)}` : ''].filter(Boolean).join(' · ');
}
/** D03: «12 декабря 2026» (always with the year, the owner reads a date to plan by). */
export const followUpDate = (ms: number) => new Date(ms).toLocaleDateString('ru-RU', {day: 'numeric', month: 'long', year: 'numeric'}).replace(/ г\.$/, '');
/** D03: the sections that have content; an empty one is not shown (the new person gets one «Добавить…» line instead of five blocks). */
export function emptySections(data: {profile: boolean; facts: number; interactions: number; links: number; entities: number}) {
  return {profile: !data.profile, facts: data.facts === 0, interactions: data.interactions === 0, links: data.links === 0, entities: data.entities === 0};
}
export const sectionsAllEmpty = (data: Parameters<typeof emptySections>[0]) => Object.values(emptySections(data)).every(Boolean);
/** D03: timeline shows 20, then «Показать ещё». */
export const TIMELINE_PAGE = 20;
/** D04-A quick create: name, tie, phone. `createPerson` takes the long form with the rest empty. */
export const quickForm = (name: string, relationship: string, phone: string): PersonForm => ({...emptyForm(), name, relationship, phone});
/** D04-E quick follow-up choices (the date is local noon, as the server stores a day). */
export const FOLLOW_UP_CHOICES = [{id: 'tomorrow', label: 'Завтра', days: 1}, {id: 'week', label: 'Через неделю', days: 7}, {id: 'month', label: 'Через месяц', days: 30}] as const;
/** D04-F: only the fields that changed (the page saves with one word «Сохранить», active when something differs). */
export const profileChanged = (a: PersonForm, b: PersonForm) => (Object.keys(a) as (keyof PersonForm)[]).some(key => a[key] !== b[key]);

/** D04-F birthday: stored as `ГГГГ-ММ-ДД`, picked through the shared date field (ISO at local noon). */
export const birthdayToIso = (day: string): string | null => /^\d{4}-\d{2}-\d{2}$/.test(day.trim()) ? new Date(`${day.trim()}T12:00:00`).toISOString() : null;
export function isoToBirthday(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
/** The phone number as a `tel:`/`sms:` target. */
export const phoneDigits = (phone: string) => phone.replace(/[^\d+]/g, '');
