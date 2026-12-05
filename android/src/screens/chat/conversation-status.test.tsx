/**
 * Wave 2 (stream-chat): what the chat screen shows. One stop control while an answer runs, no «Восстанавливаем ответ…» on a fresh send,
 * the failure of a run with a retry action, an empty new chat, a refused follow-up with «Повторить» / «Сменить модель».
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';
import type {ChatView} from '../../gora/contracts';

let mockChat: Record<string, unknown>;
jest.mock('../../gora/chat', () => ({
  ...jest.requireActual('../../gora/chat-status'),
  isRunning: (view: {phase: string; pending: boolean} | null) => !!view && (['sending', 'streaming', 'replaying', 'finishing', 'cancel-requested', 'reconnecting'].includes(view.phase) || view.pending),
  isDetached: (view: {phase: string; pending: boolean; runId: string | null} | null) => !!view && view.phase === 'paused' && (view.pending || !!view.runId),
  useNativeChat: () => mockChat,
  useOlderHistory: (view: {history: unknown[]} | null) => ({messages: view?.history ?? [], loadOlder: async () => {}, loading: false, canLoad: false, indexes: new Map()}),
  loadToolPart: jest.fn(), reasoningOf: () => '', stepsOf: () => [],
}));
jest.mock('../../native', () => ({errorText: (code: string) => `текст:${code}`, call: jest.fn(), Native: {copyText: jest.fn()}, bridge: {}, errorCode: () => 'X', serverMessage: () => null, failureText: String}));
jest.mock('../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../../ui', () => {
  const R = require('react'), {Pressable, Text, View} = require('react-native');
  const Button = ({title, onPress}: {title: string; onPress: () => void}) => R.createElement(Pressable, {accessibilityRole: 'button', accessibilityLabel: title, onPress}, R.createElement(Text, null, title));
  const passthrough = ({children}: {children?: React.ReactNode}) => R.createElement(View, null, children);
  return {Button, IconButton: ({label, onPress}: {label: string; onPress: () => void}) => R.createElement(Pressable, {accessibilityRole: 'button', accessibilityLabel: label, onPress}), Icon: () => null, ActionSheet: () => null, Sheet: passthrough, StateView: passthrough,
    ScreenHeader: ({subtitle}: {subtitle?: string}) => R.createElement(Text, {testID: 'subtitle'}, subtitle ?? ''), Notice: ({text, action}: {text: string; action?: React.ReactNode}) => R.createElement(View, null, R.createElement(Text, null, text), action),
    ui: {screen: {}}, useToast: () => ({show: jest.fn()}), palette: {}, LockedNote: () => R.createElement(Text, null, 'Для этого телефона отключено владельцем'), NoAccess: passthrough, useConfirm: () => ({ask: jest.fn(), sheet: null})};
});
jest.mock('../../components/AiMark', () => ({AiVortexView: () => null}));
jest.mock('../../components/AttachSheet', () => ({AttachChips: () => null, AttachSheet: () => null, ServerFilePicker: () => null, attachRows: () => [{source: 'gallery'}]}));
jest.mock('../../gora/attachments', () => ({useAttachments: () => ({items: [], add: jest.fn(), clear: jest.fn(), retry: jest.fn(), remove: jest.fn(), addServerFile: jest.fn()}), attachmentsReady: () => true, uploading: () => false, withAttachments: (text: string) => text}));
jest.mock('../voice/useVoiceCapture', () => ({useVoiceCapture: () => ({listening: false, processing: false, holding: false, partial: '', recognised: '', hint: '', clearHint: jest.fn(), stop: jest.fn(), pressProps: {}})}));
jest.mock('../voice/CorrectionChips', () => ({CorrectionChips: () => null}));
jest.mock('../voice/VoiceMode', () => ({VoiceMode: () => null}));
jest.mock('../voice/LessonVoice', () => ({LessonVoice: () => null}));
jest.mock('../../gora/lesson', () => ({lessonOpenIn: () => null}));
jest.mock('../../gora/assistant', () => ({assistant: {available: () => false}}));
jest.mock('../../gora/models', () => ({MODEL_PURPOSE_LABELS: {hub: {title: 'Ассистент'}, voice: {title: 'Голос'}}, isLocalProvider: () => false, modelsApi: {config: async () => null, catalog: async () => null, chatOverride: async () => null}, parseModelVariant: (m: string) => ({base: m}), routedChoice: () => ({choice: null}), selectionOf: jest.fn(), variantEffort: () => 'normal', choiceText: () => 'модель'}));
jest.mock('../settings/ModelsScreen', () => ({ModelPickerScreen: () => null}));
jest.mock('../../components/ModelChooser', () => ({ModelChooser: () => null}));
jest.mock('../../components/ComposerPopup', () => ({ComposerPopup: () => null}));
jest.mock('../../components/ChatFiles', () => ({ChatFilesProvider: ({children}: {children: React.ReactNode}) => children}));
jest.mock('../../components/Skeleton', () => ({ChatSkeleton: () => null}));
jest.mock('../../motion', () => ({...jest.requireActual('../../motion'), SlideOver: () => null}));
jest.mock('../../components/MessageMenu', () => ({DaySeparator: () => null, MessageMenu: () => null, ScrollDown: () => null}));
jest.mock('../../components/AiMarkdown', () => ({AiMarkdown: ({text}: {text: string}) => require('react').createElement(require('react-native').Text, null, text)}));
jest.mock('../../components/ToolStep', () => ({ToolLog: () => null, TodoList: () => null, ReasoningBlock: () => null, ToolSheet: () => null}));
jest.mock('../../components/ConversationMenu', () => ({ConversationMenu: () => null, menuActions: () => []}));
jest.mock('../../components/ChatSearchBar', () => ({ChatSearchBar: () => null}));
jest.mock('../../components/BranchesSheet', () => ({BranchesSheet: () => null}));
jest.mock('../../components/LimitsSheet', () => ({LimitsSheet: () => null}));
jest.mock('../../components/ApprovalCard', () => ({ApprovalCard: () => null}));
jest.mock('../../components/CardStrip', () => ({CardStrip: ({children}: {children: React.ReactNode}) => children, StaleLine: () => null}));
jest.mock('../../components/SpeechBar', () => ({SpeechBar: () => null}));
jest.mock('../../gora/conversation-actions', () => ({exportMarkdown: jest.fn(), forkFrom: jest.fn(), hasWorktree: async () => false, limitChip: () => null, limitsFor: () => null, loadLimits: async () => ({ok: false, missing: true, text: ''}), respondApproval: jest.fn(), rollbackTo: jest.fn(), setBranchMode: jest.fn(), shareExport: jest.fn()}));
jest.mock('../../gora/message-speech', () => ({canSpeak: () => false, messageSpeech: {speak: jest.fn(), stop: jest.fn()}, useMessageSpeech: () => null}));
jest.mock('../../gora/composer-drafts', () => ({draftKey: () => null, useComposerDraft: () => {}, saveDraft: async () => {}}));
jest.mock('../../gora/projects', () => ({useOverview: () => ({data: null})}));
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null})}));
jest.mock('../../gora/chat-actions', () => ({archiveChats: jest.fn(), archivedText: () => '', failureLine: () => '', restoreChats: jest.fn()}));
jest.mock('../../gora/port-links', () => ({setPortHandler: () => {}}));
jest.mock('../../gora/write-error', () => ({writeFailureText: String}));
jest.mock('../../components/QuestionCard', () => ({QuestionCard: () => null}));
jest.mock('../../components/PlanCard', () => ({PlanCard: () => null}));
jest.mock('../../gora/device-actions', () => ({}));
import {Conversation} from './Conversation';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const baseView = (patch: Partial<ChatView>): ChatView => ({chatId: 'c', subChatId: 's', chatName: 'Чат', chatKind: 'chat', projectId: null, role: 'hub', subChats: [], provider: 'claude-code', model: null, canSend: true, unavailableReason: null,
  phase: 'ready', pending: false, runId: null, streamText: '', history: [], historyTruncated: false, pendingMessage: null, details: [], problem: null, draft: null, transferActive: false, confirmedCreation: null, ...patch} as ChatView);
const msg = (id: string, role: string, text: string) => ({id, role, text, details: [], at: undefined});
const setChat = (view: ChatView, extra: Record<string, unknown> = {}) => {
  mockChat = {view, error: null, opening: false, queue: [], restored: null, clearRestored: jest.fn(), stoppedHere: () => false, deviceChips: [], deviceConfirm: null, submit: jest.fn(async () => true), cancel: jest.fn(), interrupt: jest.fn(), resume: jest.fn(), dropQueued: jest.fn(),
    reopen: jest.fn(), clearError: jest.fn(), attachImage: jest.fn(), removeImage: jest.fn(), selectModel: jest.fn(), ...extra};
};
const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {trees.splice(0).forEach(tree => tree.unmount());});});
const mount = async (props: Partial<React.ComponentProps<typeof Conversation>> = {}) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Conversation target={{kind: 'chat', chatId: 'c', subChatId: 's'}} title="Чат" {...props}/>);});
  trees.push(tree);
  return tree;
};
const flat = (node: unknown): string => Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
/** The text people can read (not props such as the feed's raw data). */
const json = (tree: renderer.ReactTestRenderer) => tree.root.findAllByType(Text).map(node => flat(node.props.children)).join('\n');
/** Pressables by their label or, failing that, by the text inside them. */
const labelled = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(n => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function' && (n.props.accessibilityLabel === label || (n.props.accessibilityLabel === undefined && n.findAllByType(Text).some(t => flat(t.props.children) === label))));

describe('running answer', () => {
  it('has exactly one stop control; the header says the context (not the phase) and never «Восстанавливаем ответ…» on a fresh send', async () => {
    setChat(baseView({phase: 'streaming', pending: true, runId: 'r', streamText: 'Привет', history: [msg('u1', 'user', 'Привет')]}));
    const tree = await mount();
    expect(labelled(tree, 'Остановить')).toHaveLength(1);
    expect(tree.root.findAll(n => n.props.accessibilityRole === 'button' && /останов|стоп/iu.test(String(n.props.accessibilityLabel ?? '')) && typeof n.props.onPress === 'function')).toHaveLength(1);
    expect(json(tree)).not.toContain('Стоп');
    expect(tree.root.findByProps({testID: 'subtitle'}).props.children).toBe('Главный чат');
    expect(json(tree)).not.toContain('Восстанавливаем');
  });
  it('a running task chat keeps a stop control that stops the task', async () => {
    const stop = jest.fn();
    setChat(baseView({phase: 'streaming', pending: true, runId: 'r', streamText: 'x', history: [msg('u1', 'user', 'q')]}));
    const tree = await mount({sendOverride: async () => true, onStop: stop});
    expect(labelled(tree, 'Остановить')).toHaveLength(1);
    await act(async () => {labelled(tree, 'Остановить')[0].props.onPress();});
    expect(stop).toHaveBeenCalledTimes(1);
    expect((mockChat.cancel as jest.Mock)).not.toHaveBeenCalled();
  });
  it('the round button is stop while the answer runs and nothing is typed, and becomes send once text is typed (same place)', async () => {
    setChat(baseView({phase: 'streaming', pending: true, runId: 'r', streamText: 'x', history: [msg('u1', 'user', 'q')]}));
    const tree = await mount();
    expect(labelled(tree, 'Остановить')).toHaveLength(1);
    expect(labelled(tree, 'Отправить после ответа')).toHaveLength(0);
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('и ещё');});
    expect(labelled(tree, 'Остановить')).toHaveLength(0);
    expect(labelled(tree, 'Отправить после ответа')).toHaveLength(1);
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('');});
    expect(labelled(tree, 'Остановить')).toHaveLength(1);
  });
  it('the composer placeholder is «Сообщение» and the field is multiline', async () => {
    setChat(baseView({phase: 'streaming', pending: true, runId: 'r', streamText: 'x', history: [msg('u1', 'user', 'q')]}));
    const tree = await mount();
    const input = tree.root.findByType(TextInput);
    expect(input.props.placeholder).toBe('Сообщение');
    expect(input.props.multiline).toBe(true);
    expect(input.props.numberOfLines).toBeUndefined();
  });
  it('a real resume says «Восстанавливаем ответ…» in the work line, not in the header', async () => {
    setChat(baseView({phase: 'replaying', pending: true, runId: 'r', history: [msg('u1', 'user', 'q')]}));
    const tree = await mount();
    expect(json(tree)).toContain('Восстанавливаем ответ…');
    expect(tree.root.findByProps({testID: 'subtitle'}).props.children).toBe('Главный чат');
  });
});

describe('an answer that did not arrive', () => {
  it('failed run: the reason, «Повторить» resends the last message, «Сменить модель» is offered for an engine problem', async () => {
    const change = jest.fn();
    setChat(baseView({phase: 'failed', problem: 'ENGINE_UNAVAILABLE', history: [msg('u1', 'user', 'Сделай отчёт')]}));
    const tree = await mount({changeModel: change});
    expect(json(tree)).toContain('Выбранная модель сейчас недоступна');
    expect(json(tree)).not.toContain('Ответ остановлен.');
    await act(async () => {labelled(tree, 'Повторить')[0].props.onPress();});
    expect((mockChat.submit as jest.Mock)).toHaveBeenCalledWith('Сделай отчёт');
    await act(async () => {labelled(tree, 'Сменить модель')[0].props.onPress();});
    expect(change).toHaveBeenCalledTimes(1);
  });
  it('«Повторить» keeps the draft being typed and resends only the person\'s words (no engine wrapper)', async () => {
    const wrapper = "[Correction from the project's main chat. Your previous turn was interrupted only to deliver this message — keep everything you already did and continue from where you stopped, applying this:] ";
    setChat(baseView({phase: 'failed', problem: 'ENGINE_UNAVAILABLE', history: [msg('u1', 'user', wrapper + 'Сделай отчёт')]}));
    const tree = await mount();
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('черновик');});
    expect(tree.root.findByType(TextInput).props.value).toBe('черновик');
    await act(async () => {labelled(tree, 'Повторить')[0].props.onPress();});
    expect((mockChat.submit as jest.Mock)).toHaveBeenCalledWith('Сделай отчёт');
    expect(tree.root.findByType(TextInput).props.value).toBe('черновик');
  });
  it('the error text of a run: readable head in the chat, npm log and engine id behind «Подробнее», «Повторить» under it', async () => {
    const text = 'Модель не ответила за 2 минуты. Движок: openai:9bfe63a2-4b14-4a55-9ae5-4b8e99b5abac. Последняя строка лога агента: npm error A complete log of this run can be found in: x-debug-0.log';
    setChat(baseView({phase: 'failed', history: [msg('u1', 'user', 'привет'), msg('a1', 'assistant', text)]}));
    const tree = await mount();
    const shown = json(tree);
    expect(shown).toContain('Модель не ответила за 2 минуты.');
    expect(shown).not.toContain('npm error');
    expect(shown).not.toContain('openai:9bfe');
    expect(labelled(tree, 'Повторить')).toHaveLength(1);
    expect(shown).toContain('Подробнее');
  });
  it('a stop pressed here stays a quiet «Ответ остановлен.» without a retry button', async () => {
    setChat(baseView({phase: 'cancelled', history: [msg('u1', 'user', 'привет')]}), {stoppedHere: () => true});
    const tree = await mount();
    expect(json(tree)).toContain('Ответ остановлен.');
    expect(labelled(tree, 'Повторить')).toHaveLength(0);
  });
  it('a message that was never sent says so with «Повторить» (resume), not «Ответ продолжается на сервере»', async () => {
    setChat(baseView({phase: 'paused', pending: true, runId: null, problem: 'HTTP_500', history: []}));
    const tree = await mount({changeModel: jest.fn()});
    expect(json(tree)).toContain('Сообщение не отправлено.');
    expect(json(tree)).not.toContain('Ответ продолжается на сервере');
    await act(async () => {labelled(tree, 'Повторить')[0].props.onPress();});
    expect((mockChat.resume as jest.Mock)).toHaveBeenCalled();
  });
});

describe('task chat refused a follow-up', () => {
  it('shows the reason with «Повторить» (composer text), «Сменить модель» and a close button', async () => {
    const dismiss = jest.fn(), change = jest.fn();
    setChat(baseView({role: 'task' as ChatView['role'], history: [msg('u1', 'user', 'q'), msg('a1', 'assistant', 'ответ')]}));
    const tree = await mount({sendOverride: async () => false, sendProblem: {text: 'Сообщение не отправлено. Выбранная модель сейчас недоступна.', onDismiss: dismiss}, changeModel: change});
    expect(json(tree)).toContain('Сообщение не отправлено.');
    await act(async () => {labelled(tree, 'Сменить модель')[0].props.onPress();});
    expect(change).toHaveBeenCalled();
    await act(async () => {labelled(tree, 'Закрыть')[0].props.onPress();});
    expect(dismiss).toHaveBeenCalled();
  });
});

describe('first token wait and empty chat', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('after 30 s without output the working strip explains the wait', async () => {
    setChat(baseView({phase: 'streaming', pending: true, runId: 'r', streamText: '', history: [msg('u1', 'user', 'q')]}));
    const tree = await mount();
    expect(json(tree)).not.toContain('ещё думает');
    await act(async () => {jest.advanceTimersByTime(31000);});
    expect(json(tree)).toContain('ещё думает');
  });
  it('a new empty chat shows a hint instead of a blank screen', async () => {
    setChat(baseView({history: []}));
    const tree = await mount();
    expect(json(tree)).toContain('Новая беседа');
  });
});
