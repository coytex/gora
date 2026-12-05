import {SERVICE_SECTIONS, extensionRows, registerServiceRow, serviceRowCount, servicesFor} from '../services';
import {noteTargetSpace, rememberNoteSpace, forgetNoteSpace} from '../note-target';
import {memoryKindWord, memoryLine, memorySorted} from '../memory';
import {PRESET_AREAS, type AreaAccess, type DeviceArea} from '../device-access';
import {iconNames as ICON_NAMES} from '../../icons';

const levelOf = (areas: Partial<Record<DeviceArea, AreaAccess>>) => (area: DeviceArea): AreaAccess => areas[area] ?? 'none';
const ids = (sections: ReturnType<typeof servicesFor>) => sections.flatMap(section => section.rows.map(row => row.id));

describe('D01 Сервисы: sections and rows', () => {
  it('three sections in the agreed order with the agreed rows', () => {
    const sections = servicesFor(() => 'full');
    expect(sections.map(section => section.title)).toEqual(['Люди и время', 'Дела и данные', 'Расширения']);
    expect(ids(sections)).toEqual(['people', 'reminders', 'calendar', 'boards', 'growth', 'analytics', 'finance', 'automations', 'files', 'memory', 'extensions']);
  });
  it('has no Настройки, Модели, Mac or Ассистент row', () => {
    const titles = SERVICE_SECTIONS.flatMap(section => section.rows.map(row => row.title));
    for (const gone of ['Настройки', 'Модели', 'Mac', 'Ассистент поверх приложений']) expect(titles).not.toContain(gone);
    expect(titles).toContain('Память'); expect(titles).toContain('Расширения');
  });
  it('every row has its own glyph that exists, and a short static line', () => {
    const rows = SERVICE_SECTIONS.flatMap(section => section.rows);
    expect(new Set(rows.map(row => row.icon)).size).toBe(rows.length);
    for (const row of rows) {expect(ICON_NAMES).toContain(row.icon); expect(row.text.length).toBeGreaterThan(5); expect(row.text.length).toBeLessThan(48);}
    expect(rows.find(row => row.id === 'memory')?.icon).toBe('graph');
    expect(rows.find(row => row.id === 'extensions')?.icon).toBe('puzzle');
  });
  it('a viewer sees the personal data and files but not Расширения', () => {
    const sections = servicesFor(levelOf(PRESET_AREAS.viewer));
    expect(ids(sections)).toContain('people'); expect(ids(sections)).toContain('files'); expect(ids(sections)).not.toContain('extensions');
    expect(sections.map(section => section.title)).toEqual(['Люди и время', 'Дела и данные']);
  });
  it('a role without personal data keeps Файлы under «Данные» and drops the empty sections with their labels', () => {
    const sections = servicesFor(levelOf({files: 'read', projects: 'full'}));
    expect(sections).toHaveLength(1);
    expect(sections[0].title).toBe('Данные'); expect(ids(sections)).toEqual(['files']);
  });
  it('a role that opens nothing leaves no rows (the screen then shows NoAccess)', () => {
    expect(serviceRowCount(servicesFor(levelOf({terminal: 'full', projects: 'full'})))).toBe(0);
  });
  it('a role with chats sees Автоматизации (reads; the server keeps writes to the owner)', () => {
    expect(ids(servicesFor(levelOf({chats: 'read'})))).toEqual(['automations']);
  });
  it('a server without automations.list hides that row only', () => {
    const sections = servicesFor(() => 'full', () => true, path => path !== 'automations.list');
    expect(ids(sections)).not.toContain('automations'); expect(ids(sections)).toContain('files');
  });
  it('an extension adds one row at the end of «Расширения», once, and can take it back', () => {
    const off = registerServiceRow({id: 'ext-x', title: 'Кухня', text: 'Свой экран расширения', icon: 'settings', page: () => null});
    registerServiceRow({id: 'ext-x', title: 'Дубль', text: 'не добавится', icon: 'settings', page: () => null});
    registerServiceRow({id: 'people', title: 'Подмена', text: 'не добавится', icon: 'users', page: () => null});
    expect(extensionRows().map(row => row.id)).toEqual(['ext-x']);
    const last = servicesFor(() => 'full').at(-1)!;
    expect(last.rows.map(row => row.id)).toEqual(['extensions', 'ext-x']);
    expect(servicesFor(() => 'full')[0].rows.map(row => row.id)).toEqual(['people', 'reminders', 'calendar']);
    off();
    expect(extensionRows()).toHaveLength(0);
  });
});

describe('the target space of a new note (ОП-6)', () => {
  const spaces = [{id: 'a', name: 'Работа'}, {id: 'b', name: 'Личное'}];
  beforeEach(() => forgetNoteSpace());
  it('the last used space, else the only one, else nobody', () => {
    expect(noteTargetSpace(spaces)).toBeNull();
    expect(noteTargetSpace([spaces[0]])?.id).toBe('a');
    rememberNoteSpace('b');
    expect(noteTargetSpace(spaces)?.id).toBe('b');
    rememberNoteSpace('gone');
    expect(noteTargetSpace(spaces)).toBeNull();
  });
});

describe('D29 Память first pass', () => {
  it('names kinds in Russian and keeps unknown ones as words', () => {
    expect(memoryKindWord('fact')).toBe('Факт'); expect(memoryKindWord('Person')).toBe('Человек'); expect(memoryKindWord('weird')).toBe('Weird'); expect(memoryKindWord('')).toBe('');
  });
  it('the second line is the first non-empty line, cut short', () => {
    expect(memoryLine({content: '\n  \nпервая строка\nвторая'})).toBe('первая строка');
    expect(memoryLine({content: ''})).toBeUndefined();
    expect(memoryLine({content: 'я'.repeat(300)})!.length).toBe(161);
  });
  it('importance first, then the newer one; without either the server order stays', () => {
    const list = [{id: '1', title: 'a', content: '', kind: 'fact'}, {id: '2', title: 'b', content: '', kind: 'fact', importance: 3}, {id: '3', title: 'c', content: '', kind: 'fact', updatedAt: 5}];
    expect(memorySorted(list).map(item => item.id)).toEqual(['2', '3', '1']);
    expect(memorySorted(list.slice(0, 1)).map(item => item.id)).toEqual(['1']);
  });
});
