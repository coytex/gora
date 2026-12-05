/**
 * The conversation page as a whole (A14-A18, A28, A29): the strip of cards with «ещё N», the approval answer, the plan that builds, the
 * search, the composer replaced by a line for the viewer and the archive, the chat deleted under the open page, a refused read.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';
import type {ChatView, MessageDetail, TranscriptMessage} from '../../gora/contracts';

let mockChat: Record<string, unknown>;
const mockNav = {push: jest.fn(), pop: jest.fn()}, mockToast = {show: jest.fn()};
const mockActions = {respondApproval: jest.fn(), setBranchMode: jest.fn()};
let mockAttachRows: () => unknown[] = () => [{source: 'gallery'}];
jest.mock('../../gora/chat', () => ({
  ...jest.requireActual('../../gora/chat-status'),
  isRunning: (view: {phase: string; pending: boolean} | null) => !!view && (['sending', 'streaming', 'replaying', 'finishing', 'cancel-requested', 'reconnecting'].includes(view.phase) || view.pending),
  isDetached: () => false,
  useNativeChat: () => mockChat,
  useOlderHistory: (view: {history: unknown[]} | null) => ({messages: view?.history ?? [], loadOlder: async () => {}, loading: false, canLoad: false, indexes: new Map((view?.history as {id: string}[] ?? []).map((m, i) => [m.id, i]))}),
  loadToolPart: jest.fn(), reasoningOf: jest.requireActual('../../gora/tool-steps').reasoningOf, stepsOf: jest.requireActual('../../gora/tool-steps').stepsOf,
}));
jest.mock('../../native', () => ({errorText: (code: string) => `текст:${code}`, call: jest.fn(async () => ({})), Native: {copyText: jest.fn(), share: jest.fn(), haptic: jest.fn()}, bridge: {readFormDraft: async () => null, writeFormDraft: async () => {}, eraseFormDraft: async () => {}}, errorCode: () => 'X', serverMessage: () => null, failureText: String}));
jest.mock('../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../components/AiMark', () => ({AiVortexView: () => null}));
jest.mock('../../components/AttachSheet', () => ({AttachChips: () => null, AttachSheet: () => null, ServerFilePicker: () => null, attachRows: () => mockAttachRows()}));
jest.mock('../../gora/attachments', () => ({useAttachments: () => ({items: [], add: jest.fn(), clear: jest.fn(), retry: jest.fn(), remove: jest.fn(), addServerFile: jest.fn(), addAbsolute: jest.fn()}), attachmentsReady: () => true, uploading: () => false, rememberAttachments: jest.fn(), projectPathOf: async () => null, withAttachments: (text: string) => text}));
jest.mock('../voice/useVoiceCapture', () => ({useVoiceCapture: () => ({listening: false, processing: false, holding: false, partial: '', recognised: '', hint: '', clearHint: jest.fn(), stop: jest.fn(), pressProps: {}})}));
jest.mock('../voice/CorrectionChips', () => ({CorrectionChips: () => null}));
jest.mock('../voice/VoiceMode', () => ({VoiceMode: () => null}));
jest.mock('../voice/LessonVoice', () => ({LessonVoice: () => null}));
jest.mock('../../gora/lesson', () => ({lessonOpenIn: () => null}));
jest.mock('../../gora/assistant', () => ({assistant: {available: () => false}}));
jest.mock('../../gora/models', () => ({MODEL_PURPOSE_LABELS: {hub: {title: 'Ассистент'}, voice: {title: 'Голос'}}, isLocalProvider: () => false, modelsApi: {config: async () => null, catalog: async () => null, chatOverride: async () => null}, parseModelVariant: (m: string) => ({base: m}), routedChoice: () => ({choice: null}), selectionOf: () => ({}), variantEffort: () => 'normal', choiceText: () => ''}));
jest.mock('../settings/ModelsScreen', () => ({ModelPickerScreen: () => null}));
jest.mock('../../components/ChatFiles', () => ({ChatFilesProvider: ({children}: {children: React.ReactNode}) => children}));
jest.mock('../../components/AiMarkdown', () => ({AiMarkdown: ({text}: {text: string}) => require('react').createElement(require('react-native').Text, null, text)}));
jest.mock('../../components/AssetFileCard', () => ({AttachmentMention: () => null}));
jest.mock('../../gora/device-actions', () => ({}));
jest.mock('../../gora/projects', () => ({useOverview: () => ({data: [{id: 'p1', name: 'Gora Mobile'}]})}));
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null})}));
jest.mock('../../gora/composer-drafts', () => ({draftKey: () => null, useComposerDraft: () => {}, saveDraft: async () => {}}));
jest.mock('../../gora/message-speech', () => ({canSpeak: () => false, messageSpeech: {speak: jest.fn(), stop: jest.fn()}, useMessageSpeech: () => null}));
jest.mock('../../gora/conversation-actions', () => ({...jest.requireActual('../../gora/conversation-actions'), respondApproval: (...a: unknown[]) => mockActions.respondApproval(...a), setBranchMode: (...a: unknown[]) => mockActions.setBranchMode(...a), loadLimits: async () => ({ok: false, missing: true, text: ''}), hasWorktree: async () => false}));
import {Conversation} from './Conversation';
import {resetAccess, setRole} from '../../gora/device-access';
import {dispatchBack, resetBack} from '../../gora/back';
import {resetCapabilities} from '../../gora/capabilities';
import {registerRoute, clearRoutes} from '../../gora/cross-routes';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => {jest.useFakeTimers();});
afterAll(() => {jest.clearAllTimers(); jest.useRealTimers();});
const view = (patch: Partial<ChatView> = {}): ChatView => ({chatId: 'c', subChatId: 's', chatName: 'Идеи', chatKind: 'workspace', projectId: 'p1', role: 'workspace', subChats: [{id: 's', name: 'Основная'}], provider: 'claude-code', model: null, canSend: true, unavailableReason: null,
  phase: 'ready', pending: false, runId: null, streamText: '', history: [], historyTruncated: false, pendingMessage: null, details: [], problem: null, draft: null, transferActive: false, confirmedCreation: null, ...patch} as ChatView);
const msg = (id: string, role: string, text: string, details: MessageDetail[] = []): TranscriptMessage => ({id, role, text, details, at: undefined});
const tool = (id: string, label: string, input: unknown, state = 'input-available'): MessageDetail => ({id, kind: 'tool', label, state, text: `Вход: ${JSON.stringify(input)}`});
const setChat = (v: ChatView | null, extra: Record<string, unknown> = {}) => {
  mockChat = {view: v, error: null, opening: false, queue: [], restored: null, clearRestored: jest.fn(), stoppedHere: () => false, deviceChips: [], deviceConfirm: null, submit: jest.fn(async () => true), cancel: jest.fn(), interrupt: jest.fn(), resume: jest.fn(), dropQueued: jest.fn(),
    reopen: jest.fn(), clearError: jest.fn(), attachImage: jest.fn(), removeImage: jest.fn(), selectModel: jest.fn(), ...extra};
};
const trees: renderer.ReactTestRenderer[] = [];
beforeEach(() => {resetBack(); mockAttachRows = () => [{source: 'gallery'}]; mockNav.push.mockReset(); mockNav.pop.mockReset(); mockToast.show.mockReset(); Object.values(mockActions).forEach(fn => fn.mockReset()); resetAccess(); resetCapabilities(); clearRoutes();});
afterEach(() => {act(() => {trees.splice(0).forEach(tree => tree.unmount());});});
const mount = async (props: Partial<React.ComponentProps<typeof Conversation>> = {}) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Conversation target={{kind: 'chat', chatId: 'c', subChatId: 's'}} title="Чат" {...props}/>);});
  trees.push(tree);
  return tree;
};
const flat = (node: unknown): string => Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAllByType(Text).map(node => flat(node.props.children));
const pressText = async (tree: renderer.ReactTestRenderer, label: string) => {
  const hit = tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0]
    ?? (() => {let node: renderer.ReactTestInstance | null = tree.root.findAllByType(Text).find(item => flat(item.props.children) === label) ?? null; while (node && typeof node.props.onPress !== 'function') node = node.parent; return node;})();
  if (!hit) throw new Error(`nothing to press: ${label} in ${JSON.stringify(texts(tree))}`);
  await act(async () => {hit.props.onPress();});
};
const viewerRole = () => setRole({preset: 'viewer', areas: {chats: 'read', projects: 'read', files: 'read', hub: 'read', terminal: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}} as never);

describe('cards above the composer', () => {
  const waiting = () => view({history: [msg('u', 'user', 'сделай'), msg('a', 'assistant', 'Нужно решение', [tool('q1', 'AskUserQuestion', {questions: [{question: 'Продолжать?', options: [{label: 'Да'}, {label: 'Нет'}]}]}), tool('b1', 'Bash', {command: 'npm test'}, 'approval-requested')])]});
  it('one strip: the first card, «ещё 1» under it, a tap shows the next', async () => {
    setChat(waiting());
    const tree = await mount();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Вопрос агента', 'ещё 1']));
    expect(texts(tree)).not.toContain('Разрешить?');
    await pressText(tree, 'ещё 1');
    expect(texts(tree)).toContain('Разрешить?');
  });
  it('«Разрешить» answers the tool through the server and the spinner state keeps the buttons from a double tap', async () => {
    mockActions.respondApproval.mockResolvedValue('done');
    setChat(view({history: [msg('u', 'user', 'x'), msg('a', 'assistant', 'ok', [tool('b1', 'Bash', {command: 'npm test'}, 'approval-requested')])]}));
    const tree = await mount();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Разрешить?', 'Запустить команду', 'npm test']));
    await pressText(tree, 'Разрешить');
    expect(mockActions.respondApproval).toHaveBeenCalledWith('b1', true);
    // the answer is a line in the feed, the card is gone for good: nothing brings the buttons back, so the tool is never answered twice
    expect(texts(tree)).toContain('Разрешено · Запустить команду');
    expect(texts(tree)).not.toContain('Разрешить?');
    await act(async () => {jest.advanceTimersByTime(15000);});
    expect(texts(tree)).not.toContain('Разрешить?');
    expect(texts(tree)).toContain('Разрешено · Запустить команду');
  });
  it('«Отклонить» leaves «Отклонено» in the feed', async () => {
    mockActions.respondApproval.mockResolvedValue('done');
    setChat(view({history: [msg('u', 'user', 'x'), msg('a', 'assistant', 'ok', [tool('b2', 'Bash', {command: 'rm x'}, 'approval-requested')])]}));
    const tree = await mount();
    await pressText(tree, 'Отклонить');
    expect(mockActions.respondApproval).toHaveBeenCalledWith('b2', false);
    expect(texts(tree)).toContain('Отклонено · Запустить команду');
  });
  it('a server that cannot take it shows the calm line, not dead buttons', async () => {
    mockActions.respondApproval.mockResolvedValue('unsupported');
    setChat(view({history: [msg('a', 'assistant', 'ok', [tool('b1', 'Bash', {command: 'ls'}, 'approval-requested')])]}));
    const tree = await mount();
    await pressText(tree, 'Разрешить');
    expect(texts(tree)).toContain('Агент ждёт одобрения на другом устройстве');
    expect(texts(tree)).not.toContain('Разрешить');
  });
  it('an approval that is gone says «Уже неактуально»', async () => {
    mockActions.respondApproval.mockResolvedValue('gone');
    setChat(view({history: [msg('a', 'assistant', 'ok', [tool('b1', 'Bash', {command: 'ls'}, 'approval-requested')])]}));
    const tree = await mount();
    await pressText(tree, 'Отклонить');
    expect(texts(tree)).toContain('Уже неактуально');
  });
  it('«Собрать по плану» puts the chat in the agent mode first, then sends «Собирай по плану»', async () => {
    mockActions.setBranchMode.mockResolvedValue({ok: true, value: undefined});
    setChat(view({history: [msg('a', 'assistant', 'План готов', [tool('p', 'ExitPlanMode', {plan: '# Миграция\n1. Сделать'})])]}));
    const tree = await mount();
    await pressText(tree, 'Собрать по плану');
    expect(mockActions.setBranchMode).toHaveBeenCalledWith('s', 'agent');
    expect((mockChat.submit as jest.Mock)).toHaveBeenCalledWith('Собирай по плану');
  });
  it('a question the engine timed out is one grey line, with no buttons', async () => {
    setChat(view({history: [msg('a', 'assistant', 'x', [{...tool('q1', 'AskUserQuestion', {questions: [{question: 'Продолжать?', options: [{label: 'Да'}]}]}, 'output-available'), text: 'Вход: {"questions":[{"question":"Продолжать?","options":[{"label":"Да"}]}]}\nРезультат: "Timed out"'}])]}));
    const tree = await mount();
    expect(texts(tree)).toContain('Время ответа вышло — агент продолжил сам');
  });
  it('the viewer sees the cards with the lock caption (buttons disabled)', async () => {
    viewerRole();
    setChat(view({history: [msg('a', 'assistant', 'ok', [tool('b1', 'Bash', {command: 'ls'}, 'approval-requested')])]}));
    const tree = await mount();
    expect(texts(tree)).toContain('Для этого телефона отключено владельцем');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Отклонить' && node.props.disabled).length).toBeGreaterThan(0);
  });
});

describe('the composer', () => {
  it('is a line with the lock for a phone that may not write (and no text field)', async () => {
    viewerRole(); setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount();
    expect(texts(tree)).toContain('Для этого телефона отключено владельцем');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  });
  it('is the «В архиве» line of the screen for an archived conversation', async () => {
    setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount({archived: true, composerLine: <Text>В архиве · Восстановить</Text>});
    expect(texts(tree)).toContain('В архиве · Восстановить');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  });
  it('is hidden for a helper\'s read-only activity', async () => {
    setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount({helper: true});
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  });
  it('shows the long-text hint from 6000 characters and sends nothing above 20000', async () => {
    setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount();
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('я'.repeat(7214));});
    expect(texts(tree)).toContain('Длинный текст · 7 214 знаков · Прикрепить как файл');
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('я'.repeat(20001));});
    expect(texts(tree).some(text => text.startsWith('Текст длиннее 20 000 знаков'))).toBe(true);
  });
});

describe('the menu «…» and search in the page', () => {
  const history = () => [msg('u1', 'user', 'Привет, расскажи про отчёт'), msg('a1', 'assistant', 'Отчёт готов. Отчёт большой.'), msg('u2', 'user', 'Спасибо')];
  it('opens from «Меню беседы» with the rows of a free conversation', async () => {
    setChat(view({history: history()}));
    const tree = await mount();
    await pressText(tree, 'Меню беседы');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Найти в чате', 'Лимиты', 'Экспорт', 'Переименовать', 'В архив']));
    expect(texts(tree)).not.toContain('MCP');
  });
  it('shows the MCP row only when the settings stream has registered its page, and opens it', async () => {
    registerRoute('mcp', () => <Text>MCP-серверы</Text>);
    setChat(view({history: history()}));
    const tree = await mount();
    await pressText(tree, 'Меню беседы'); await pressText(tree, 'MCP');
    expect(mockNav.push).toHaveBeenCalled();
  });
  it('«Найти в чате» opens the strip; a query counts the matches («1 из 2» from the newest)', async () => {
    setChat(view({history: history()}));
    const tree = await mount();
    await pressText(tree, 'Меню беседы'); await pressText(tree, 'Найти в чате');
    const field = tree.root.findAllByType(TextInput).find(input => input.props.accessibilityLabel === 'Найти в чате')!;
    await act(async () => {field.props.onChangeText('отчёт');});
    expect(texts(tree).join('').includes('2 из 2')).toBe(true);
    await pressText(tree, 'Закрыть');
    expect(tree.root.findAllByType(TextInput).some(input => input.props.accessibilityLabel === 'Найти в чате')).toBe(false);
  });
  it('Back closes the search bar first and the page stays', async () => {
    setChat(view({history: history()}));
    const tree = await mount();
    await pressText(tree, 'Меню беседы'); await pressText(tree, 'Найти в чате');
    expect(tree.root.findAllByType(TextInput).some(input => input.props.accessibilityLabel === 'Найти в чате')).toBe(true);
    let consumed = false;
    await act(async () => {consumed = dispatchBack(false);});
    expect(consumed).toBe(true);
    expect(tree.root.findAllByType(TextInput).some(input => input.props.accessibilityLabel === 'Найти в чате')).toBe(false);
    expect(mockNav.pop).not.toHaveBeenCalled();
  });
  it('the viewer\'s menu has no rename, no archive, no ответвления', async () => {
    viewerRole(); setChat(view({history: history()}));
    const tree = await mount();
    await pressText(tree, 'Меню беседы');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Найти в чате', 'Экспорт']));
    expect(texts(tree)).not.toContain('Переименовать'); expect(texts(tree)).not.toContain('В архив');
  });
  it('an archived conversation keeps only «Найти в чате» and «Экспорт»', async () => {
    setChat(view({history: history()}));
    const tree = await mount({archived: true, composerLine: <Text>В архиве</Text>});
    await pressText(tree, 'Меню беседы');
    expect(texts(tree).filter(text => ['Найти в чате', 'Экспорт', 'Лимиты', 'Переименовать', 'В архив', 'Ответвления'].includes(text))).toEqual(['Найти в чате', 'Экспорт']);
  });
  it('the header says the project, not the phase (the project name comes from the overview)', async () => {
    setChat(view({history: history()}));
    const tree = await mount({title: 'Идеи'});
    expect(texts(tree)).toContain('Gora Mobile');
  });
});

describe('when the page cannot show the conversation', () => {
  it('a conversation deleted under the open page: back to the list with one calm toast', async () => {
    setChat(view({problem: 'NOT_FOUND' as never, history: [msg('a', 'assistant', 'x')]}));
    await mount();
    expect(mockNav.pop).toHaveBeenCalled(); expect(mockToast.show).toHaveBeenCalledWith('Эта беседа больше недоступна');
  });
  it('the same inside the project page (bare) stays: it is not a page of its own to leave', async () => {
    setChat(view({problem: 'NOT_FOUND' as never, history: []}));
    await mount({bare: true});
    expect(mockNav.pop).not.toHaveBeenCalled();
  });
  it('a refused read is the page «Нет доступа», not an error screen with «Повторить»', async () => {
    setChat(null, {error: 'DEVICE_ROLE_FORBIDDEN'});
    const tree = await mount();
    expect(texts(tree)).toContain('Нет доступа для этого телефона');
    expect(texts(tree)).not.toContain('Повторить');
  });
  it('a long chat says it was cut and offers «Открыть заново»', async () => {
    setChat(view({problem: 'FRAME_TOO_LARGE' as never, history: [msg('a', 'assistant', 'x')]}));
    const tree = await mount();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Беседа слишком длинная для загрузки целиком. Показаны последние сообщения.', 'Открыть заново']));
  });
});

describe('the composer after the review', () => {
  it('«Отправить срочно» of a queued message promotes that very message, not the first one', async () => {
    const dropQueued = jest.fn(), interrupt = jest.fn();
    setChat(view({history: [msg('a', 'assistant', 'работаю')], phase: 'streaming'}), {queue: ['первое', 'второе'], dropQueued, interrupt});
    const tree = await mount();
    await pressText(tree, 'Отправить срочно: второе');
    expect(dropQueued).toHaveBeenCalledWith(1);
    expect(interrupt).toHaveBeenCalledWith('второе');
  });
  it('the «+» is off when the role has nothing to add', async () => {
    mockAttachRows = () => [];
    setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount();
    const plus = tree.root.findAll(node => node.props.accessibilityLabel === 'Добавить: фото, файл, камера' && typeof node.props.onPress === 'function')[0];
    expect(plus.props.disabled).toBe(true);
  });
  it('offline the plate speaks alone: no second «Проверить» banner and no «Переподключаемся…» line', async () => {
    setChat(view({history: [msg('a', 'assistant', 'x')], problem: 'NETWORK_UNCERTAIN' as never}));
    const tree = await mount();
    expect(texts(tree)).not.toContain('Проверить');
    setChat(view({history: [msg('a', 'assistant', 'x')], phase: 'reconnecting', problem: 'NETWORK_UNCERTAIN' as never}));
    const again = await mount();
    expect(texts(again).some(text => text.includes('Переподключаемся'))).toBe(false);
  });
  it('/plan and /agent are not offered in the Gora chat (it has no mode)', async () => {
    setChat(view({role: 'hub', history: [msg('a', 'assistant', 'привет')]}));
    const hubTree = await mount({target: {kind: 'hub'}});
    await act(async () => {hubTree.root.findByType(TextInput).props.onChangeText('/');});
    expect(texts(hubTree)).toEqual(expect.arrayContaining(['/compact']));
    expect(texts(hubTree)).not.toContain('/plan');
    expect(texts(hubTree)).not.toContain('/agent');
  });
  it('/review is a command with an argument: a tap writes «/review » into the field', async () => {
    setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount();
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('/rev');});
    await pressText(tree, '/review');
    expect(tree.root.findByType(TextInput).props.value).toBe('/review ');
  });
  it('a tap outside the commands closes the popup; typing again opens it', async () => {
    setChat(view({history: [msg('a', 'assistant', 'привет')]}));
    const tree = await mount();
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('/');});
    expect(texts(tree)).toContain('/compact');
    let consumed = false;
    await act(async () => {consumed = dispatchBack(false);});
    expect(consumed).toBe(true);
    expect(texts(tree)).not.toContain('/compact');
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('/c');});
    expect(texts(tree)).toContain('/compact');
  });
});

describe('chat honesty: background-job notes, provider errors, context meter', () => {
  const note = (id: string): TranscriptMessage => ({...msg(id, 'assistant', '[Gora] Background job: Разбор (finished)'), metadata: {gora: 'service-job', origin: {kind: 'agent', from: 'Gora', status: 'info'}, serviceJob: {runId: 'r1', kind: 'k', title: 'Разбор шагов', status: 'done', summary: 'Готово: 3 группы'}}} as TranscriptMessage);
  it('a service-job note is a quiet Russian row and never takes «Повторить ответ» from the real last answer', async () => {
    const retries = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.props.accessibilityLabel === 'Повторить ответ').length;
    setChat(view({history: [msg('u1', 'user', 'Сделай'), msg('a1', 'assistant', 'Сделал')]}));
    const baseline = retries(await mount());
    expect(baseline).toBeGreaterThan(0);
    setChat(view({history: [msg('u1', 'user', 'Сделай'), msg('a1', 'assistant', 'Сделал'), note('n1')]}));
    const tree = await mount();
    const all = texts(tree);
    expect(all.some(text => text.includes('Фоновая задача'))).toBe(true);
    expect(all.some(text => text.includes('Разбор шагов — готово'))).toBe(true);
    expect(all.some(text => /Background job/.test(text))).toBe(false);
    expect(retries(tree)).toBe(baseline);
  });
  it('an out-of-credit error as the last message is one Russian reason, the raw text is not shown', async () => {
    setChat(view({phase: 'failed', history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', '[Outrun code: 402] Insufficient credits: the minimum for this request is $0.04, currently available $0.02.')]}));
    const tree = await mount();
    const all = texts(tree).join('|');
    expect(all).toContain('закончился баланс: нужно $0.04, доступно $0.02');
    expect(all).not.toContain('Insufficient credits');
  });
  it('a rejected key offers «Открыть Провайдеры» when the settings stream registered the page', async () => {
    registerRoute('connections', () => null as never);
    setChat(view({phase: 'failed', history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', 'HTTP 401: Invalid API key provided.')]}));
    const tree = await mount();
    expect(texts(tree).join('|')).toContain('Открыть Провайдеры');
  });
  it('the header shows the context percent only when the engine measured it, and a tap opens the tokens', async () => {
    setChat(view({history: [msg('u1', 'user', 'Привет'), {...msg('a1', 'assistant', 'Здравствуйте'), metadata: {contextTokens: 84_000, modelContextWindow: 200_000}} as TranscriptMessage]}));
    const tree = await mount();
    expect(texts(tree)).toContain('42%');
    await pressText(tree, 'Контекст беседы заполнен на 42 процентов');
    expect(texts(tree).some(text => text.includes('Занято 84 тыс. из 200 тыс. токенов'))).toBe(true);
    setChat(view({history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', 'Здравствуйте')]}));
    const plain = await mount();
    expect(texts(plain).some(text => /^\d+%$/.test(text))).toBe(false);
  });
});

describe('2026-12-02: a conversation that does not open never spins, never hides its error', () => {
  it('C-06: a failed open stays on the screen as an error with «Повторить» (no toast, the error is not cleared); the button reads the chat again', async () => {
    setChat(null, {error: 'REQUEST_TIMEOUT', opening: false, retry: jest.fn()});
    const tree = await mount();
    const all = texts(tree).join('|');
    expect(all).toContain('Не удалось открыть беседу');
    expect(all).toContain('текст:REQUEST_TIMEOUT');
    expect(mockToast.show).not.toHaveBeenCalled();
    expect((mockChat.clearError as jest.Mock)).not.toHaveBeenCalled();
    await pressText(tree, 'Повторить');
    expect((mockChat.retry as jest.Mock)).toHaveBeenCalledTimes(1);
  });
  it('the server\'s own Russian words win over the dictionary text (a 403 with its reason)', async () => {
    setChat(null, {error: 'FORBIDDEN', errorDetail: 'Только владелец может открыть этот проект', opening: false, retry: jest.fn()});
    const tree = await mount();
    expect(texts(tree).join('|')).toContain('Только владелец может открыть этот проект');
  });
  it('an open that runs long says so and offers «Повторить» next to the skeleton', async () => {
    setChat(null, {opening: true, slow: true, retry: jest.fn()});
    const tree = await mount();
    expect(texts(tree).join('|')).toContain('Всё ещё открываем…');
    await pressText(tree, 'Повторить');
    expect((mockChat.retry as jest.Mock)).toHaveBeenCalledTimes(1);
  });
  it('a task chat whose sub-chat is gone says «Беседа удалена» with a way back: the screen stays, nothing pops silently', async () => {
    setChat(null, {error: 'SUBCHAT_NOT_FOUND', opening: false, retry: jest.fn()});
    const tree = await mount();
    const all = texts(tree).join('|');
    expect(all).toContain('Беседа удалена');
    expect(all).not.toContain('Не удалось открыть беседу');
    expect(mockNav.pop).not.toHaveBeenCalled();
    expect(mockToast.show).not.toHaveBeenCalled();
    await pressText(tree, 'Назад');
    expect(mockNav.pop).toHaveBeenCalledTimes(1);
  });
  it('a chat that is gone altogether still leaves with one calm toast (CHAT_NOT_FOUND)', async () => {
    setChat(null, {error: 'CHAT_NOT_FOUND', opening: false, retry: jest.fn()});
    await mount();
    expect(mockNav.pop).toHaveBeenCalledTimes(1);
    expect(mockToast.show).toHaveBeenCalled();
  });
  it('a locked phone says «Нужна разблокировка» (not «нет связи», not a spinner) and «Повторить» asks for the unlock again', async () => {
    setChat(null, {error: 'LOCKED', opening: false, retry: jest.fn()});
    const tree = await mount();
    const all = texts(tree).join('|');
    expect(all).toContain('Нужна разблокировка');
    expect(all).toContain('Разблокируйте телефон');
    await pressText(tree, 'Повторить');
    expect((mockChat.retry as jest.Mock)).toHaveBeenCalledTimes(1);
  });
  it('a chat that is not null but opened empty-handed (no error, not opening) is an error state with «Повторить», not a blank page', async () => {
    setChat(null, {opening: false, error: null, retry: jest.fn()});
    const tree = await mount();
    expect(texts(tree).join('|')).toContain('Беседа не открылась');
  });
  it('a failure of an already open chat is a toast and clears itself', async () => {
    setChat(view({history: [msg('u1', 'user', 'Привет')]}), {error: 'NETWORK_UNCERTAIN'});
    await mount();
    expect(mockToast.show).toHaveBeenCalled();
    expect((mockChat.clearError as jest.Mock)).toHaveBeenCalled();
  });
  it('a message the owner took out of the agent\'s context stays readable, dimmed and marked', async () => {
    const hidden = {...msg('a1', 'assistant', 'Это убрали из контекста'), metadata: {contextExcluded: true}} as TranscriptMessage;
    setChat(view({history: [msg('u1', 'user', 'Привет'), hidden, msg('a2', 'assistant', 'А это в контексте')]}));
    const tree = await mount();
    const all = texts(tree);
    expect(all.filter(text => text === 'Не в контексте агента')).toHaveLength(1);
    expect(all.some(text => text.includes('Это убрали из контекста'))).toBe(true);
  });
  it('a model list that could not be read says so with «Повторить»; one still loading only changes the composer hint', async () => {
    setChat(view({canSend: false, unavailableReason: 'PROVIDERS_FAILED' as never, history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', 'Здравствуйте')]}), {retry: jest.fn()});
    const failed = await mount();
    expect(texts(failed).join('|')).toContain('текст:PROVIDERS_FAILED');
    await pressText(failed, 'Повторить');
    expect((mockChat.retry as jest.Mock)).toHaveBeenCalledTimes(1);
    setChat(view({canSend: false, unavailableReason: 'PROVIDERS_LOADING' as never, history: [msg('u1', 'user', 'Привет')]}));
    const loading = await mount();
    expect(texts(loading).join('|')).not.toContain('текст:PROVIDERS_LOADING');
    expect(loading.root.findByType(TextInput).props.placeholder).toBe('Проверяем модели…');
  });
  it('a chat the server holds without any sub-chat says so instead of an endless «Открываем…»', async () => {
    setChat(view({canSend: false, subChatId: null, subChats: [], unavailableReason: 'SUBCHAT_EMPTY' as never, history: []}));
    const tree = await mount();
    expect(texts(tree).join('|')).toContain('текст:SUBCHAT_EMPTY');
    const hint = tree.root.findByType(TextInput).props.placeholder;
    expect(hint).toBe('В беседе пока нет сообщений');
    expect(hint).not.toContain('Открываем');
  });
  it('a message held on the server shows «В очереди у агента» and the stop button is off', async () => {
    setChat(view({phase: 'queued', pending: true, history: [msg('u1', 'user', 'Привет')]}));
    const tree = await mount();
    expect(texts(tree).join('|')).toContain('В очереди у агента…');
    const stop = tree.root.findAll(node => node.props.accessibilityLabel === 'В очереди у агента' && 'disabled' in node.props);
    expect(stop.length).toBeGreaterThan(0);
  });
  it('an agent\'s conversation (kind agent) is an ordinary conversation under its own subtitle', async () => {
    setChat(view({chatKind: 'agent', chatName: '', history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', 'Здравствуйте')]}));
    const tree = await mount();
    expect(texts(tree)).toContain('Агент Gora');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(1);
  });
  it('C-04: words typed while a message is on its way stay in the field; the sent text leaves it', async () => {
    let finish!: (ok: boolean) => void;
    setChat(view({history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', 'Здравствуйте')]}), {submit: jest.fn(() => new Promise<boolean>(resolve => {finish = resolve;}))});
    const tree = await mount();
    const field = () => tree.root.findByType(TextInput);
    await act(async () => {field().props.onChangeText('А');});
    const send = tree.root.findAll(node => node.props.accessibilityLabel === 'Отправить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {send.props.onPress();});
    await act(async () => {field().props.onChangeText('АБ');});          // typed after the tap, before the answer
    await act(async () => {finish(true);});
    expect(field().props.value).toBe('АБ');
    // the untouched field is emptied as before
    setChat(view({history: [msg('u1', 'user', 'Привет'), msg('a1', 'assistant', 'Здравствуйте')]}), {submit: jest.fn(async () => true)});
    const plain = await mount();
    await act(async () => {plain.root.findByType(TextInput).props.onChangeText('В');});
    const send2 = plain.root.findAll(node => node.props.accessibilityLabel === 'Отправить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {send2.props.onPress();});
    expect(plain.root.findByType(TextInput).props.value).toBe('');
  });
});
