import {groupChats, projectRowLine, projectRows} from '../chat-list';
import {attentionTasks, chatsBadge, projectSubtitle, questionBanner, reminderDue, taskGroups, waitingItems} from '../attention';
import {composerAction, elapsedText, workingLine} from '../composer';
import {TAB_LIST, rootBackTarget, visibleTabs} from '../../tabs';
import type {ProjectOverview, ProjectTask} from '../projects';
import type {Reminder} from '../life';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60000).toISOString();
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});
const asking = (patch: Partial<ProjectTask> = {}) => task({status: 'needs_input', attention: {kind: 'needs_input', reason: 'ждёт ответа владельца', since: NOW - 60000, error: null, modelUnavailable: false}, ...patch});
const failed = (patch: Partial<ProjectTask> = {}) => task({status: 'failed', lastError: 'boom', attention: {kind: 'failed', reason: 'ошибка: boom', since: NOW - 60000, error: 'boom', modelUnavailable: false}, ...patch});
const project = (id: string, name: string, tasks: ProjectTask[], chat: string | null = 'pc-' + id): ProjectOverview => ({id, name, path: '/p/' + id, projectChatId: chat, tasks});
const reminder = (id: string, at: number, patch: Partial<Reminder> = {}): Reminder => ({id, title: 'Напоминание ' + id, notes: '', dueAt: at, at, snoozedUntil: null, timeZone: null, rrule: null, status: 'open', completedAt: null, source: 'user', personId: null, projectId: null, chatId: null, ...patch});

describe('the bottom bar', () => {
  it('has four icon tabs: Главная, Чаты, Пространства, Сервисы (no Проекты, Беседы or Досье), each with its own glyph', () => {
    expect(TAB_LIST.map(tab => [tab.id, tab.label])).toEqual([['home', 'Главная'], ['chats', 'Чаты'], ['spaces', 'Пространства'], ['more', 'Сервисы']]);
    expect(new Set(TAB_LIST.map(tab => tab.icon)).size).toBe(4);
  });
  it('with spaces off the bar has three tabs (no Пространства); every module that is on keeps the four', () => {
    const bar = visibleTabs(id => id !== 'spaces');
    expect(bar.map(tab => [tab.id, tab.label])).toEqual([['home', 'Главная'], ['chats', 'Чаты'], ['more', 'Сервисы']]);
    expect(new Set(bar.map(tab => tab.icon)).size).toBe(3);
    expect(visibleTabs(id => id === 'spaces').map(tab => tab.id)).toEqual(TAB_LIST.map(tab => tab.id));
  });
  it('Back from a tab that left the bar goes to Главная', () => {
    expect(rootBackTarget('spaces', false, ['home', 'chats', 'more'])).toBe('home');
  });
  it('Back from any other tab goes to Главная', () => {
    expect(rootBackTarget('chats', false)).toBe('home');
    expect(rootBackTarget('home', false)).toBeNull();
  });
});

describe('Чаты: the merged list', () => {
  const chats = [
    {id: 'hub', name: 'Gora', projectId: '', kind: 'hub', updatedAt: NOW},
    {id: 'pc1', name: 'Сайт', projectId: 'p1', kind: 'project', updatedAt: NOW - 5000},
    {id: 'tc1', name: 'Починить форму', projectId: 'p1', kind: 'task', updatedAt: NOW - 9000},
    {id: 'tc2', name: 'Задача без метки', projectId: 'p2', kind: 'workspace', updatedAt: NOW - 8000},
    {id: 'c1', name: 'Разбор недели', projectId: 'p2', kind: 'workspace', updatedAt: NOW - 20000},
    {id: 'c2', name: 'Идеи', projectId: 'p1', kind: 'chat', updatedAt: NOW - 10000},
  ];
  const overview = [
    project('p1', 'Сайт студии', [task({id: 't1', taskChatId: 'tc1'})], 'pc1'),
    project('p2', 'Бюджет', [task({id: 't2', taskChatId: 'tc2', status: 'done'})], null),
  ];
  it('agent tasks never appear in «Беседы» (also a task chat the server did not label)', () => {
    const groups = groupChats({chats, overview});
    expect(groups.conversations.map(item => item.chat.id)).toEqual(['c2', 'c1']);
    expect(groups.hub).toBe(true);
    expect(groups.projects.map(row => row.project.id).sort()).toEqual(['p1', 'p2']);
  });
  it('one search filters all three groups by name; no query keeps everything', () => {
    expect(groupChats({chats, overview, query: 'сайт'}).projects.map(row => row.project.id)).toEqual(['p1']);
    expect(groupChats({chats, overview, query: 'идеи'}).conversations.map(item => item.chat.id)).toEqual(['c2']);
    expect(groupChats({chats, overview, query: 'идеи'}).hub).toBe(false);
    expect(groupChats({chats, overview, query: ' GORA '}).hub).toBe(true);
    expect(groupChats({chats, overview, query: 'починить'}).conversations).toEqual([]);
  });
  it('a project row says what needs the owner, else what runs, else the last activity', () => {
    expect(projectRowLine(project('a', 'A', [asking({title: 'Название?'}), task({id: 'r', title: 'Работа'})]), false, NOW)).toEqual({line: 'Ждёт ответа: Название?', dot: 'waiting'});
    expect(projectRowLine(project('a', 'A', [failed({title: 'Сборка'})]), false, NOW)).toEqual({line: 'Ошибка: Сборка', dot: 'failed'});
    expect(projectRowLine(project('a', 'A', [task({title: 'Тесты'}), task({id: 'q', title: 'Ещё'})]), false, NOW)).toEqual({line: 'Сейчас работают 2 агента', dot: null});
    expect(projectRowLine(project('a', 'A', [task({title: 'Тесты'})]), false, NOW)).toEqual({line: 'Работает: Тесты', dot: null});
    expect(projectRowLine(project('a', 'A', [task({status: 'done', updatedAt: ago(180)})]), false, NOW).line).toBe('Запускали 3 ч назад');
    expect(projectRowLine(project('a', 'A', []), false, NOW).line).toBe('Пока без задач');
  });
  it('projects sort: the ones that need you first, then working, then the rest', () => {
    const rows = projectRows([project('quiet', 'Тихий', []), project('busy', 'Занятый', [task({})]), project('ask', 'Спрашивает', [asking()])]);
    expect(rows.map(row => row.project.id)).toEqual(['ask', 'busy', 'quiet']);
    expect(rows[1].running).toBe(1);
  });
});

describe('Главная: «Ждёт тебя»', () => {
  // attentionTasks / chatsBadge read the clock themselves; pin it to NOW so «recent» and «old» do not drift with the real date.
  let clock: jest.SpyInstance;
  beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(NOW); });
  afterEach(() => clock.mockRestore());
  const projects = [project('p1', 'Сайт', [asking({id: 'q1'}), failed({id: 'f1'}), task({id: 'run'}), failed({id: 'old', attention: {kind: 'failed', reason: 'ошибка', since: NOW - 5 * 86400000, error: null, modelUnavailable: false}}), failed({id: 'hid', dismissed: true})])];
  it('only what needs a decision: a question, a recent failure; never a running task, an old failure or a hidden one', () => {
    expect(attentionTasks(projects).map(item => item.task.id)).toEqual(['q1', 'f1']);
  });
  it('the badge on Чаты counts questions and failures, not running agents', () => {
    expect(chatsBadge(projects)).toBe(2);
    expect(chatsBadge([project('p', 'P', [task({}), task({id: 'b'})])])).toBe(0);
    expect(chatsBadge(null)).toBe(0);
  });
  it('rows come in order: the urgent (longest wait first, an overdue reminder among them), failures, agent decisions, reminders of today; a future reminder is not there', () => {
    const items = waitingItems({projects, decisions: 2, reminders: [reminder('late', NOW - 3600000), reminder('later', NOW + 3 * 86400000), reminder('done', NOW - 1000, {status: 'done'})], now: NOW});
    expect(items.map(item => item.key)).toEqual(['reminder:late', 'task:q1', 'task:f1', 'decisions']);
  });
  it('nothing waits: no rows (the screen says «Ничего не ждёт»)', () => {
    expect(waitingItems({projects: [project('p', 'P', [task({})])], now: NOW})).toEqual([]);
    expect(reminderDue(reminder('x', NOW + 20 * 3600000), NOW)).toBe(false);
  });
});

describe('a project\'s «Задачи»', () => {
  const tasks = [asking({id: 'a'}), failed({id: 'f'}), task({id: 'r1', execution: {lastActivityAt: ago(1)}}), task({id: 'r2', status: 'queued'}), task({id: 'd1', status: 'done', updatedAt: ago(30)}), task({id: 'd2', status: 'done', updatedAt: ago(5)}), task({id: 'x', status: 'cancelled', updatedAt: ago(90)}), task({id: 'h', status: 'done', dismissed: true})];
  it('groups: failures are merged into «Ждут тебя»; each task is in one group; hidden ones in none', () => {
    const groups = taskGroups(tasks);
    expect(groups.waiting.map(item => item.id)).toEqual(['a', 'f']);
    expect(groups.working.map(item => item.id)).toEqual(['r1', 'r2']);
    expect(groups.done.map(item => item.id)).toEqual(['d2', 'd1', 'x']);
  });
  it('subtitle and banner', () => {
    expect(projectSubtitle(tasks)).toBe('2 работают · 2 ждут тебя');
    expect(projectSubtitle([asking()])).toBe('1 ждёт тебя');
    expect(projectSubtitle([])).toBe('Агенты не заняты');
    expect(questionBanner(tasks)?.task.id).toBe('a');
    expect(questionBanner([failed()])).toBeNull();
  });
});

describe('the send / stop button', () => {
  it('while the assistant works and nothing is typed it is stop; with text it sends; idle and empty it is the mic (or a grey send)', () => {
    expect(composerAction({running: true, hasPayload: false, voiceReady: true})).toBe('stop');
    expect(composerAction({running: true, hasPayload: true, voiceReady: true})).toBe('send');
    expect(composerAction({running: false, hasPayload: true, voiceReady: true})).toBe('send');
    expect(composerAction({running: false, hasPayload: false, voiceReady: true})).toBe('mic');
    expect(composerAction({running: false, hasPayload: false, voiceReady: false})).toBe('idle');
    expect(composerAction({running: true, hasPayload: false, voiceReady: true, capturing: true})).toBe('mic');
  });
  it('the status line above the composer', () => {
    expect(elapsedText(12)).toBe('12 с');
    expect(elapsedText(125)).toBe('2 мин');
    expect(elapsedText(3900)).toBe('1 ч 05 мин');
    expect(workingLine(125, 'Читает файл App.tsx')).toBe('Работает · 2 мин · Читает файл App.tsx');
    expect(workingLine(5)).toBe('Работает · 5 с');
  });
});

describe('the task header line', () => {
  it('shows the status word once: the line after the pill drops its own status prefix', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const {afterStatus} = require('../../components/TaskHeader') as {afterStatus: (text: string | null) => string | null};
    expect(afterStatus('Ждёт ответа владельца: «Агенты» или «Работа»?')).toBe('«Агенты» или «Работа»?');
    expect(afterStatus('Ждёт ответа владельца')).toBeNull();
    expect(afterStatus('Ошибка: Gradle: не найден keystore')).toBe('Gradle: не найден keystore');
    expect(afterStatus('нет активности 12 мин')).toBe('нет активности 12 мин');
    expect(afterStatus(null)).toBeNull();
  });
});
