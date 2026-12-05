import type {DeviceChip, DeviceConfirm} from '../../gora/device-actions';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, AppState, FlatList, Keyboard, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import type {Answer} from '../../crm/ai-answer';
import type {ChatView, TranscriptMessage} from '../../gora/contracts';
import {isOfflineProblem} from '../../gora/reconnect';
import {consumeRestored} from '../../gora/restore';
import {autoNameChat} from '../../gora/auto-name';
import {isDetached, isRunning, loadToolPart, reasoningOf, stepsOf, useNativeChat, useOlderHistory, type ChatTarget} from '../../gora/chat';
import type {ToolStep} from '../../gora/tool-steps';
import {DaySeparator, MessageMenu, ScrollDown, type MenuTarget} from '../../components/MessageMenu';
import {dayKey, dayLabel, fileSize} from '../../format';
import {personText, splitMentions, withSecretTokens} from '../../components/message-text';
import {SecretChips, SecretsContext} from '../../components/SecretChip';
import {SecretOffer} from '../../components/SecretOffer';
import {secretMap, useSecretCapture, useSecretList} from '../../gora/secrets';
import {parseTokens} from '../../gora/secrets-token';
import {AnswerCard, UserBubble} from '../../components/AnswerCard';
import {AgentNoteRow} from '../../components/AgentNoteRow';
import {agentNoteOf, type AgentNote} from '../../gora/agent-origin';
import {QuestionCard} from '../../components/QuestionCard';
import {buildPayload, initStepper, setOwn, type QuestionPayload} from '../../gora/question-stepper';
import {PlanCard} from '../../components/PlanCard';
import {composerAction, workingLine} from '../../gora/composer';
import {label as stepLabel} from '../../ai-text';
import {ComposerCard, ComposerLocked} from '../../components/ComposerCard';
import {ChatNotice, ChatNoticeAction} from '../../components/ChatNotice';
import {ChatHeader, FadeEdge} from './ChatHeader';
import {CHAT} from './chat-metrics';
import {RunFailure} from '../../components/RunFailure';
import {endedNote, explainFailure, failureHeadline, hasRunErrorTail, isPermissionHint, providerFailureOf, waitHint} from '../../gora/chat-status';
import {ContextMeter} from '../../components/ContextMeter';
import {contextMeterOf} from '../../gora/context-usage';
import {isServiceJobNote} from '../../gora/service-jobs';
import {errorText} from '../../native';
import {GONE_OPEN_TEXT, GONE_OPEN_TITLE, LOCKED_OPEN_TITLE, PERMANENT_UNAVAILABLE, SLOW_OPEN_TEXT, isLockedOpen, openErrorText} from '../../gora/open-error';
import {ownerQueueText, useOwnerQueue} from '../../gora/owner-queue';
import {useNav} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Button, Icon, NoAccess, Sheet, StateView, ui, useConfirm, useToast, type SheetAction} from '../../ui';
import {ConversationMenu, menuActions, type MenuContext} from '../../components/ConversationMenu';
import {ChatSearchBar} from '../../components/ChatSearchBar';
import {BranchesSheet} from '../../components/BranchesSheet';
import {LimitsSheet} from '../../components/LimitsSheet';
import {ApprovalCard} from '../../components/ApprovalCard';
import {TaskRunsContext} from '../../gora/helper-steps';
import {CardStrip, StaleLine} from '../../components/CardStrip';
import {SpeechBar} from '../../components/SpeechBar';
import {ToolSheet, TodoList} from '../../components/ToolStep';
import {nextHold} from '../../gora/stream-view';
import {chatAssetIds, APPROVAL_GONE, QUESTION_EXPIRED, SWITCH_TEXT, SWITCH_TITLE, switchesEngine, arrivedWhileAway, composerMode, conversationKind, FAR_PX, findMatches, longTextHint, menuRows, pendingCards, stepHit, tooLong, visibleCard, type PendingCard} from '../../gora/conversation';
import {createBranch, exportMarkdown, forkFrom, hasWorktree, limitChip, limitsFor, loadLimits, respondApproval, respondQuestion, rollbackTo, setBranchMode, shareExport} from '../../gora/conversation-actions';
import {canSpeak, messageSpeech, useMessageSpeech} from '../../gora/message-speech';
import {useDeviceAccess} from '../../gora/device-access';
import {useBackLayer} from '../../gora/back';
import {hasRoute, routeElement} from '../../gora/cross-routes';
import {setPortHandler} from '../../gora/port-links';
import {draftKey, saveDraft, useComposerDraft} from '../../gora/composer-drafts';
import {serverHas} from '../../gora/capabilities';
import {BUILD_TEXT} from '../../components/PlanCard';
import {useOverview} from '../../gora/projects';
import {useScreenActive} from '../../nav';
import {call} from '../../native';
import {invalidate} from '../../api';
import {archiveChats, archivedText, failureLine, restoreChats} from '../../gora/chat-actions';
import {writeFailureText} from '../../gora/write-error';
import {knownProviderName} from '../../gora/provider-names';
import {modelLabel} from './models';
import {useProviderNames} from '../../gora/provider-names';
import {isReasoningLevel, reasoningLevelLabel, ULTRA_LABEL} from '../../gora/model-config';
import {modelsApi, routedChoice, selectionOf, choiceText, type ModelCatalog, type ModelChoice, type ModelPurpose, type ModelsState, type ReasoningCapability} from '../../gora/models';
import {ModelChooser} from '../../components/ModelChooser';
import {ComposerPopup, type PopupSection} from '../../components/ComposerPopup';
import {applyChoice, defaultDeps, loadReasoning, useModelCatalog} from '../../gora/chat-model';
import {chipState, chipText, choiceOfChat, type RowAction, type SaveScope} from '../../gora/model-chooser';
import {LIST_FAILED, NO_COMMAND, allCommands, commandText, filterCommands, loadServerCommands, parseTyped, slashAvailable, slashQuery, type ListResult, type SlashItem} from '../../gora/slash';
import {GROUP_TITLES, NOTHING_FOUND, NO_LINK, absoluteOf, displayOf, expandMentions, groupMentions, insertMention, loadAgents, loadChats, loadSkills, mentionQuery, searchFiles, type MentionItem, type Picked} from '../../gora/mentions';
import {useOneTimeHint} from '../../gora/hints';
import {ChatSkeleton} from '../../components/Skeleton';
import {SlideOver} from '../../motion';
import {LessonVoice} from '../voice/LessonVoice';
import {lessonOpenIn} from '../../gora/lesson';
import {assistant} from '../../gora/assistant';
import {VoiceMode} from '../voice/VoiceMode';
import {useVoiceCapture} from '../voice/useVoiceCapture';
import {CorrectionChips} from '../voice/CorrectionChips';
import {AttachChips, AttachSheet, ServerFilePicker, attachRows} from '../../components/AttachSheet';
import {ChatFilesProvider} from '../../components/ChatFiles';
import {takeChatHandoff, useChatHandoff, withHandoff} from '../../gora/chat-handoff';
import {AttachmentMention} from '../../components/AssetFileCard';
import {useHandoff} from '../../gora/handoff';
import {attachmentsReady, failedAttachments, projectPathOf, rememberAttachments, uploading, useAttachments, withAttachments, type AttachSource} from '../../gora/attachments';

export {splitMentions};

function answerOf(message: {text: string; details: TranscriptMessage['details']}, live: boolean, status: Answer['status'], error: string | null): Answer {
  const reasoning = reasoningOf(message.details);
  const steps = stepsOf(message.details, live);
  return {mode: 'chat', text: message.text, report: '', reasoning, steps, sources: [], plan: [], research: null, queries: [], actions: [], status, error};
}
/** «Восстанавливаем ответ…» only shows for a real resume: the native owner reports `replaying` only then (a fresh send goes sending → streaming). */
const PHASE_SUBTITLE: Record<string, string> = {sending: 'Отправляем…', streaming: 'Отвечает…', replaying: 'Восстанавливаем ответ…', finishing: 'Завершает ответ…', 'cancel-requested': 'Останавливаем…', reconnecting: 'Восстанавливаем связь…', queued: 'В очереди у агента…'};

export type ConversationProps = {
  target: ChatTarget;
  title: string;
  subtitle?: string;
  placeholder?: string;
  /** Header actions (menu) next to the model chip. */
  action?: React.ReactNode;
  /** Shown right under the title bar (the task chat's header card); a function gets the last answer's text and a counter that ticks when the feed is scrolled. */
  header?: React.ReactNode | ((context: {lastAnswer: string | null; scrolled: number}) => React.ReactNode);
  /** The model line in people's words (project menu). */
  onModelText?: (text: string) => void;
  /** Shown above the composer (e.g. the project's task cards strip). */
  above?: React.ReactNode;
  /** Rendered at the end of the feed (task cards under the last answer). */
  footer?: React.ReactNode;
  empty?: {title: string; text: string; suggestions?: string[]};
  /** Task chats deliver follow-ups through the server (projectOrchestrator.sendToTask). */
  sendOverride?: (text: string, running: boolean) => Promise<boolean>;
  /** Poll for runs started elsewhere (orchestrator auto-reactions, task runner). */
  watchRuns?: boolean;
  back?: boolean;
  /** 2.0.0-beta.37: what the chip's picker must be able to run — 'tasks' in project and task chats (no local models there). */
  modelFit?: ModelPurpose | null;
  /** A follow-up the server refused (task chats: sendToTask failed): the reason with «Повторить» (sends the composer text again) and «Сменить модель». */
  sendProblem?: {text: string; onDismiss: () => void} | null;
  /** «Сменить модель» for chats that do not pick their model here (task chats open the task's retry sheet). */
  changeModel?: () => void;
  /** Task chats stop the task (the server runner), not a phone run. */
  onStop?: () => void;
  /** The screen draws its own header (the project screen: name, subtitle, «Чат | Задачи»). */
  bare?: boolean;
  /** Sent once as the first message when the chat is ready (the composer on Главная hands its text over). */
  autoSend?: string;
  /** Opened from the archive: the composer is the `composerLine`, the menu keeps only the reading rows (A14 «Беседа в архиве»). */
  archived?: boolean;
  /** Replaces the composer (the «В архиве · Восстановить» line). */
  composerLine?: React.ReactNode;
  /** A task's own action rows (A06), shown after the menu rows. */
  menuExtra?: SheetAction[];
  /** The hub's personality row of the menu. */
  persona?: {name: string | null; onOpen: () => void};
  /** Opens another ответвление of this chat (A16): the screen shows the page again on that sub-chat. Without it the «Ответвления» row is not shown. */
  onOpenBranch?: (subChatId: string, chatId?: string | null) => void;
  /** Inside the project page (`bare`) the menu rows go to the project's own «…» under «Этот чат» instead of a button here. */
  onMenuActions?: (actions: SheetAction[]) => void;
  /** Shows the project's plan page (B19) from the plan card of a project chat. */
  onOpenPlan?: () => void;
  /** A helper's read-only activity (B04): no composer, no menu. */
  helper?: boolean;
  /** «Срочно» of a task chat: the screen owns the flag (the next message interrupts the agent); a long press on «Отправить» toggles it. */
  urgent?: {on: boolean; toggle: () => void};
  /** The person left the chat: whether it has a message and whether the composer holds a draft (a conversation made from «+» that stayed empty is deleted, A09). */
  onLeave?: (state: {hasMessages: boolean; hasDraft: boolean}) => void;
};

const NEW_CHAT_EMPTY = {title: 'Новая беседа', text: 'Напишите первое сообщение — Gora ответит здесь. К сообщению можно добавить файл или фото кнопкой «+».'};

export function Conversation({target, title, subtitle, placeholder = 'Сообщение', action, header, above, footer, empty, sendOverride, watchRuns = true, back = true, modelFit = null, sendProblem = null, changeModel, onStop, onModelText, bare = false, autoSend, onLeave, archived = false, composerLine, menuExtra = [], persona, onOpenBranch, onMenuActions, onOpenPlan, helper = false, urgent}: ConversationProps) {
  useProviderNames();
  const nav = useNav(), toast = useToast(), access = useDeviceAccess(), active = useScreenActive(), confirm = useConfirm();
  const chat = useNativeChat(target, {watchRuns});
  const speaking = useMessageSpeech(), [portFor, setPortFor] = useState<number | null>(null);
  empty = empty ?? NEW_CHAT_EMPTY;
  const {view} = chat;
  const [text, setText] = useState(''), [sending, setSending] = useState(false);
  // 2.0.0-beta.13: the composer microphone (tap = auto, hold = push-to-talk) and the full-screen voice mode over this chat.
  const [voiceMode, setVoiceMode] = useState(false), [dictated, setDictated] = useState(false);
  // 2.0.0-beta.27: the English lesson opens over the hub in its own «English» sub-chat (EN in voice mode, or the `english_lesson` tool).
  const [lesson, setLesson] = useState<{subChatId?: string; language?: string} | null>(null);
  const hub = target.kind === 'hub';
  const running = isRunning(view), detached = isDetached(view);
  const capture = useVoiceCapture({enabled: !voiceMode, onFinal: (heard, sendNow) => {if (sendNow) void submit(heard); else {setText(heard); setDictated(true);}}});
  const showProblem = useCallback((message: string) => toast.show(message, 'error', isPermissionHint(message) ? {label: 'Настройки', onPress: () => void Linking.openSettings().catch(() => {}), duration: 6000} : undefined), [toast]);
  useEffect(() => {if (capture.hint) {showProblem(capture.hint); capture.clearHint();}}, [capture.hint]); // eslint-disable-line react-hooks/exhaustive-deps
  const sendVoice = async (heard: string) => {
    if (sendOverride) return sendOverride(heard, running);
    if (isRunning(view)) {await chat.interrupt(heard); return true;}
    return chat.submit(heard);
  };
  // A chat that was brought back after a restart but is gone now (deleted or archived): back to the list instead of an error screen.
  // Deleted on the desktop while open (or gone at opening): back to the list with one calm toast (A14), never an error page.
  // A SUBCHAT_NOT_FOUND is not this branch: the conversation's own sub-chat was deleted (history delete); the hook already tried the task's current one,
  // and what is left is the explicit «Беседа удалена» state below with a way back, not a silent pop.
  const notFound = (code: string | null | undefined) => !!code && code !== 'SUBCHAT_NOT_FOUND' && /NOT_FOUND/.test(code);
  const subGone = !view && chat.error === 'SUBCHAT_NOT_FOUND';
  const gone = notFound(view?.problem) || (!view && notFound(chat.error));
  const leavesWhenGone = gone && target.kind === 'chat' && !bare;
  useEffect(() => {
    if (!leavesWhenGone || target.kind !== 'chat') return;
    consumeRestored(target.chatId); toast.show('Эта беседа больше недоступна'); nav.pop();
  }, [leavesWhenGone]); // eslint-disable-line react-hooks/exhaustive-deps
  // C-06: a failure of the OPENING stays on the screen (the error state with «Повторить») until the next try; only a failure of an already open chat is a toast.
  useEffect(() => {
    if (!chat.error || chat.error === 'BUSY' || leavesWhenGone || !view) return;
    toast.show(chat.errorDetail ?? errorText(chat.error), 'error'); chat.clearError();
  }, [chat.error, !!view]); // eslint-disable-line react-hooks/exhaustive-deps

  // A message queued behind an answer that then failed (or could not be sent) comes back into the composer, never lost.
  useEffect(() => {
    if (!chat.restored) return;
    const back = chat.restored; chat.clearRestored();
    setText(previous => previous.trim() ? `${previous}\n\n${back}` : back);
    toast.show('Ответ не получен — ваше сообщение вернулось в поле ввода.', 'info');
  }, [chat.restored]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2.0.0-beta.40: files and screenshots are uploaded to <project>/Входящие/<chat>/ and named in the message by a mention token.
  const attach = useAttachments({chatId: view?.chatId ?? null, projectId: view?.projectId ?? null}, showProblem);
  const textRef = useRef(text); textRef.current = text;
  const itemsRef = useRef(attach.items); itemsRef.current = attach.items;
  const ownerQueue = useOwnerQueue(view, active);
  const ownerQueueLine = ownerQueueText(ownerQueue.items.length);
  // A pasted key never stays in the field: it is cut out and offered as a secret; the chat knows only `{{secret:NAME}}`.
  const secretList = useSecretList(view?.projectId ?? null, active);
  const secretNames = useMemo(() => (secretList.data ?? []).map(item => item.name), [secretList.data]);
  const secretsByName = useMemo(() => secretMap(secretList.data), [secretList.data]);
  const secretCapture = useSecretCapture({existing: secretNames, projectId: view?.projectId ?? null, setText});
  // D46 / D24: «Спросить Gora» and «В проект…» leave text and files for this conversation; they wait in the composer, nothing is sent.
  useHandoff(view?.chatId, handoff => {
    if (handoff.text) setText(previous => previous.trim() ? `${previous}\n\n${handoff.text}` : handoff.text!);
    if (handoff.uploading?.length) attach.adopt(handoff.uploading);
    handoff.server?.forEach(file => void attach.addServerFile(file.path, file.name, file.size));
  });
  const [addSheet, setAddSheet] = useState(false), [serverPicker, setServerPicker] = useState(false), [sendSheet, setSendSheet] = useState(false);
  const busyUploads = uploading(attach.items);
  // A role that may neither upload nor read files has nothing to add: the «+» is off instead of opening an empty sheet.
  const addRows = attachRows({canUpload: access.canWrite('files'), canServer: access.canRead('files'), offline: isOfflineProblem(view?.problem)});
  // A19: «Отправить» while files are still uploading parks the message in the feed («Загружаем файл… · Отменить»); it goes out by itself.
  const [waiting, setWaiting] = useState<{text: string; interrupt: boolean} | null>(null);
  const [picks, setPicks] = useState<Picked[]>([]), [armed, setArmed] = useState(false);
  const pickAttachment = (source: AttachSource) => {
    setAddSheet(false);
    // The sheet closes with an animation; the system picker waits for it so the two never fight over the screen.
    if (source === 'server') setTimeout(() => setServerPicker(true), 280); else setTimeout(() => void attach.add(source), 280);
  };
  // `keepDraft` (retry, answers, commands): the text is sent as is, the composer draft and its files stay as the person left them.
  async function submit(value = text, interruptFirst = false, keepDraft = false) {
    const asking = liveAskRef.current;
    if (!keepDraft && asking && asking.step.questions!.length === 1 && value.trim() && !attach.items.length && !/^\s*\//u.test(value)) {
      // typed text while the agent waits for an answer is the answer (a free-text one), not a message queued behind the wait
      const questions = asking.step.questions!, own = setOwn(initStepper(questions), 0, value.trim(), false);
      if (await answerQuestion(asking, buildPayload(questions, own))) {setText(''); setDictated(false); setPicks([]); setArmed(false);}
      return;
    }
    if (!keepDraft && slashAvailableNow && /^\s*\//u.test(value) && await runTyped(value)) return;
    if (!keepDraft && uploading(attach.items)) {
      if (waiting) return;
      setWaiting({text: value, interrupt: interruptFirst}); setText(''); setDictated(false); return;
    }
    if (!keepDraft && !attachmentsReady(attach.items)) {toast.show('Уберите файлы, которые не загрузились, или повторите загрузку.', 'error'); return;}
    const message = keepDraft ? value : withAttachments(expandMentions(value, picks, attach.items.filter(item => item.state === 'done' && item.path).length + 1), attach.items);
    const sentItems = keepDraft ? [] : attach.items;
    if (!message && !view?.draft?.images.length) return;
    setSending(true);
    // C-04: the field is emptied only when it still holds what was sent; words typed while the message was on its way (a slow network) stay, and so do
    // the files added meanwhile (only the files that were sent leave the composer).
    const sentText = value;
    const done = () => {
      rememberAttachments(sentItems);
      if (textRef.current === sentText) {void saveDraft(draftKey(view?.chatId ?? null, view?.subChatId ?? null), ''); setText(''); setDictated(false); setPicks([]); setArmed(false);}
      const now = itemsRef.current;
      if (now.length === sentItems.length && now.every((item, index) => item.id === sentItems[index].id)) attach.clear();
      else sentItems.forEach(item => attach.remove(item.id));
    };
    try {
      if (interruptFirst && running && !sendOverride) {await chat.interrupt(message); done(); return;}
      const ok = sendOverride ? await sendOverride(message, running) : await chat.submit(message);
      if (ok) {if (!keepDraft) done(); list.current?.scrollToOffset({offset: 0, animated: true});}
    } finally {setSending(false);}
  }
  const cancelWaiting = () => {if (!waiting) return; const back = waiting.text; setWaiting(null); setText(previous => previous.trim() ? `${back}\n${previous}` : back);};
  useEffect(() => {
    if (!waiting || uploading(attach.items)) return;
    const parked = waiting; setWaiting(null);
    if (failedAttachments(attach.items).length) {setText(previous => previous.trim() ? `${parked.text}\n${previous}` : parked.text); toast.show('Файл не загрузился — сообщение вернулось в поле ввода.', 'error'); return;}
    void submitRef.current(parked.text, parked.interrupt);
  }, [waiting, attach.items]); // eslint-disable-line react-hooks/exhaustive-deps
  // 2.0.0-beta.36 (model-routing): the server routes every hub turn — this chat's own pick → «Голосовой режим» / «Ассистент» → the default.
  // The chip shows the same, read from the server on open, on return to the app and when voice mode opens; no model switching here.
  const [routing, setRouting] = useState<{state: ModelsState | null; override: ModelChoice | null; catalog: ModelCatalog | null} | null>(null);
  const subChatId = view?.subChatId ?? null;
  const loadRouting = useCallback(async () => {
    if (!hub || !subChatId) return;
    const [state, override, catalog] = await Promise.all([modelsApi.config().catch(() => null), modelsApi.chatOverride(subChatId).catch(() => null), modelsApi.catalog().catch(() => null)]);
    setRouting({state, override, catalog});
  }, [hub, subChatId]);
  useEffect(() => {void loadRouting();}, [loadRouting, voiceMode]);
  useEffect(() => {const sub = AppState.addEventListener('change', next => {if (next === 'active') void loadRouting();}); return () => sub.remove();}, [loadRouting]);
  const routed = hub ? routedChoice(routing?.state ?? null, routing?.override ?? null, voiceMode) : null;
  /** What this chat runs on, in people's words: the server's routing for the hub, the chat's own model elsewhere. */
  const pickedLevel = !routed?.choice && view && !/[[\]/]/.test(view.model ?? '') ? (view.ultra ? ULTRA_LABEL : isReasoningLevel(view.level) ? reasoningLevelLabel(view.level) : '') : '';
  const modelText = routed?.choice ? `${choiceText(routed.choice, routing?.catalog)}${routed.source === 'chat' ? ' · этот чат' : ''}` : `${modelLabel(view?.provider, view?.model)}${pickedLevel ? ` · ${pickedLevel}` : ''}`;
  useEffect(() => {onModelText?.(modelText);}, [onModelText, modelText]);
  const seen = useRef<string | null | undefined>(undefined);
  // A background-job note is Gora's row, never the engine's last answer (retry, copy and the header's «last answer» skip it).
  const lastAnswer = view?.history.filter(message => message.role !== 'user' && !isServiceJobNote(message)).slice(-1)[0];
  useEffect(() => {
    if (!hub || !view) return;
    if (seen.current === undefined) {seen.current = lastAnswer?.id ?? null; return;}   // only answers that arrive while this screen is open
    if (!lastAnswer || lastAnswer.id === seen.current) return;
    const open = lessonOpenIn(lastAnswer.details);
    if (open) {seen.current = lastAnswer.id; if (!voiceMode) setLesson({subChatId: open.subChatId, language: open.language});}
  }, [hub, view, lastAnswer, voiceMode]);
  const paging = useOlderHistory(view);
  const history = paging.messages;
  const list = useRef<FlatList<FeedItem>>(null);
  // Message actions (long press), the newest answer's question/plan buttons, «Загрузить полностью» for cut tool results.
  const [menuMessage, setMenuMessage] = useState<TranscriptMessage | null>(null), [away, setAway] = useState(false), [scrolled, setScrolled] = useState(0);
  const scrolledRef = useRef(false), holdRef = useRef(false), [hold, setHold] = useState(false);
  const submitRef = useRef(submit); submitRef.current = submit;
  const historyRef = useRef(history); historyRef.current = history;
  const canReplyRef = useRef(false);
  const reply = useCallback((answer: string) => {void submitRef.current(answer, false, true);}, []);
  const openMenu = useCallback((message: TranscriptMessage) => setMenuMessage(message), []);
  const subForParts = view?.subChatId ?? null;
  const loadPart = useCallback<PartLoader>((messageIndex, step) => {
    if (!subForParts) return Promise.reject(new Error('NO_CHAT'));
    return loadToolPart(subForParts, messageIndex, step);
  }, [subForParts]);
  const live = view && (running || detached) && (view.streamText || view.details.length || running);
  // The subtitle only says the context (project, persona, task): the phase is the work line, the link is the strip, the model is the composer's.
  const overview = useOverview(active && ((!subtitle && !bare && target.kind === 'chat') || portFor !== null), 60000);
  const projectName = view?.projectId ? overview.data?.find(project => project.id === view.projectId)?.name : undefined;
  const subtitleText = subtitle ?? (hub || view?.role === 'hub' ? 'Главный чат' : view?.chatKind === 'agent' ? 'Агент Gora' : projectName);
  const images = view?.draft?.images ?? [];
  const leaving = useRef({onLeave, hasMessages: false, hasDraft: false});
  leaving.current = {onLeave, hasMessages: history.length > 0 || !!view?.pendingMessage, hasDraft: !!text.trim() || !!waiting || attach.items.length > 0 || images.length > 0};
  // The first answer of a conversation made from «+» names it (A09): once, quietly, only while it still has the default name.
  const firstUser = history.find(message => message.role === 'user'), answered = history.some(message => message.role !== 'user');
  useEffect(() => {
    if (target.kind !== 'chat' || !view?.chatId || running || !firstUser || !answered) return;
    void autoNameChat({chatId: view.chatId, currentName: view.chatName, userMessage: splitMentions(firstUser.text).text});
  }, [target.kind, view?.chatId, view?.chatName, running, firstUser?.id, answered]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {const state = leaving.current; state.onLeave?.({hasMessages: state.hasMessages, hasDraft: state.hasDraft}); messageSpeech.stop();}, []);
  const canType = !!view && (!!view.canSend || running || !!view.pending || !!sendOverride);
  const voiceReady = !!view && assistant.available() && (!!view.canSend || !!sendOverride);
  canReplyRef.current = !!view && (!!view.canSend || !!sendOverride) && !running && !view.pending;
  // A page of the project hands a line over (a file mention, «/review»): it goes into the composer or is sent, once, when this chat can write.
  const handoff = useChatHandoff(target.kind === 'chat' ? target.chatId : null);
  useEffect(() => {
    if (!handoff || target.kind !== 'chat' || !view || !(view.canSend || sendOverride)) return;
    const taken = takeChatHandoff(target.chatId);
    if (!taken) return;
    if (taken.picked?.length) void attach.addPicked(taken.picked);
    if (taken.send) void submit(taken.text, false, true); else if (taken.text) setText(previous => withHandoff(previous, taken.text));
  }, [handoff, view?.canSend]); // eslint-disable-line react-hooks/exhaustive-deps
  const engineMessages = useMemo(() => history.filter(message => !isServiceJobNote(message)), [history]);
  const lastMessageId = engineMessages[engineMessages.length - 1]?.id;
  // Every picture and file link of the chat in order: the viewer pages through the pictures among them.
  const assetIds = useMemo(() => chatAssetIds(history), [history]);
  // A failed answer: the last transcript message after the user's turn, when it carries the run's technical tail, shows the failure block itself;
  // otherwise a run that ended without an answer gets its own note under the turn.
  const lastEntry = engineMessages[engineMessages.length - 1];
  const contextMeter = useMemo(() => view ? contextMeterOf(view.history, view.provider, view.model) : null, [view?.history, view?.provider, view?.model]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastAnswerText = lastEntry && lastEntry.role !== 'user' ? lastEntry.text : null;
  const answerFailed = hasRunErrorTail(lastAnswerText);
  const lastUserText = [...history].reverse().find(message => message.role === 'user')?.text;
  const retryText = lastUserText ? personText(lastUserText) : '';
  const retryLast = useCallback(() => {if (retryText) void submitRef.current(retryText, false, true);}, [retryText]);
  const ended = view && !running && !detached && !view.pending ? endedNote(view.phase, view.problem, chat.stoppedHere(), lastAnswerText) : null;
  const canRetry = canReplyRef.current && !!retryText;
  const openProviders = hasRoute('connections') ? () => {const element = routeElement('connections'); if (element) nav.push(element);} : undefined;
  const openModelsRef = useRef<() => void>(() => {});
  const switchModel = changeModel ?? (!sendOverride && view?.provider && !running && !view.pending ? () => openModelsRef.current() : undefined);
  const capturing = capture.listening || capture.processing;
  const currentStep = useMemo(() => {
    if (!running || !view) return '';
    const open = [...stepsOf(view.details, true)].reverse().find(step => step.ok === undefined);
    return open ? stepLabel(open.label) : '';
  }, [running, view?.details]); // eslint-disable-line react-hooks/exhaustive-deps
  // What waits for the owner (A28): the newest answer's questions, plans and tool approvals are cards in ONE strip above the composer
  // («ещё N» turns to the next). A question or a plan needs a chat that can take a reply; an approval shows while the agent still works.
  const writeArea = hub ? 'hub' : target.kind === 'chat' && view?.role === 'task' ? 'projects' : 'chats';
  const writable = access.canWrite(writeArea);
  const [approvals, setApprovals] = useState<Record<string, 'sending' | 'gone' | 'unsupported'>>({}), [decided, setDecided] = useState<Array<{key: string; text: string}>>([]), [shownCard, setShownCard] = useState(0), [stepOpen, setStepOpen] = useState<ToolStep | null>(null);
  const allCards = useMemo(() => view ? pendingCards(history, {details: view.details, running: !!running}) : [], [history, view?.details, running]); // eslint-disable-line react-hooks/exhaustive-deps
  // An approval that was answered leaves the strip at once (it stays in the feed as «Разрешено» / «Отклонено»): it is never asked twice.
  const answeredKeys = decided.map(item => item.key).join('|');
  const cards = useMemo(() => allCards.filter(card => (card.kind === 'approval' ? !answeredKeys.split('|').includes(card.key) : card.kind === 'expired' || card.kind === 'question' ? !archived : (canReplyRef.current && !archived)))
    .sort((a, b) => Number(a.kind === 'expired') - Number(b.kind === 'expired')), [allCards, view?.canSend, running, view?.pending, archived, answeredKeys]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setDecided([]), [view?.subChatId]);
  const cardKeys = cards.map(card => card.key).join('|');
  useEffect(() => setShownCard(0), [cardKeys]);
  const shownNow = visibleCard(cards, shownCard);
  const askId = cards.length && cards[0].messageId !== 'live' ? cards[0].messageId : null;
  const askRef = useRef<string | null>(null); askRef.current = askId;
  // A question the agent waits on right now: the strip owns it (the live bubble shows nothing), the composer answers it, a running agent never blocks it.
  const liveAsk = running ? cards.find((card): card is Extract<PendingCard, {kind: 'question'}> => card.kind === 'question' && card.messageId === 'live') ?? null : null;
  const liveAskRef = useRef(liveAsk); liveAskRef.current = liveAsk;
  const offline = isOfflineProblem(view?.problem);
  const answerApproval = async (card: Extract<PendingCard, {kind: 'approval'}>, allow: boolean) => {
    if (offline) {toast.show('Нет связи', 'info'); return;}
    setApprovals(previous => ({...previous, [card.key]: 'sending'}));
    const result = await respondApproval(card.approval.id, allow);
    const settle = (state?: 'gone' | 'unsupported') => setApprovals(previous => {const next = {...previous}; if (state) next[card.key] = state; else delete next[card.key]; return next;});
    if (result === 'done') {settle(); setDecided(previous => [...previous, {key: card.key, text: `${allow ? 'Разрешено' : 'Отклонено'} · ${card.approval.title}`}]); return;}
    if (result === 'gone' || result === 'unsupported') {settle(result); return;}
    settle(); toast.show(result.error, 'error');
  };
  // `autoSend`: the text typed on Главная goes out once, when this chat can send.
  const autoSent = useRef(false);
  useEffect(() => {
    if (!autoSend || autoSent.current || !view || !(view.canSend || sendOverride)) return;
    autoSent.current = true; void submitRef.current(autoSend, false, true);
  }, [autoSend, view, sendOverride]);
  const hasPayload = !!text.trim() || !!images.length || !!attach.items.length;
  const button = composerAction({running: !!running, hasPayload, voiceReady: voiceReady && !running, capturing});
  const sendBlocked = !hasPayload || sending || !canType || !!waiting;
  const retryProblem = view?.problem === 'FRAME_TOO_LARGE' || view?.problem === 'HTTP_413';
  const lengthHint = longTextHint(text.length), blocked = tooLong(text.length);

  // ───── the menu «…», search, ответвления, limits, export (A15-A17) ─────
  const kind = conversationKind({role: view?.role, target: target.kind, bare, helper});
  const reading = !writable || archived;
  const [menuOpen, setMenuOpen] = useState(false), [branchesOpen, setBranchesOpen] = useState(false), [limitsOpen, setLimitsOpen] = useState(false), [exporting, setExporting] = useState(false);
  const [search, setSearch] = useState<{query: string; current: number} | null>(null), [searching, setSearching] = useState<string | null>(null), [todoOpen, setTodoOpen] = useState(false);
  useBackLayer('segment', () => {if (!search) return false; searchRun.current++; setSearch(null); return true;}, !!search);
  const found = useMemo(() => search ? findMatches(history, search.query) : {hits: [], capped: false}, [search?.query, history]); // eslint-disable-line react-hooks/exhaustive-deps
  const hitKey = found.hits.map(hit => hit.messageId).join('|');
  useEffect(() => {setSearch(previous => previous ? {...previous, current: found.hits.length - 1} : previous);}, [hitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const pagingRef = useRef(paging); pagingRef.current = paging;
  const jumpTo = useCallback((messageId: string) => {
    const at = feedRef.current.order.indexOf(messageId);
    if (at >= 0) list.current?.scrollToIndex({index: at, viewPosition: .35, animated: true});
  }, []);
  useEffect(() => {const hit = found.hits[search?.current ?? -1]; if (hit) jumpTo(hit.messageId);}, [search?.current, hitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The look into older messages stops when the bar closes or the question changes (`searchRun` is bumped by both).
  const searchRun = useRef(0);
  const searchEarlier = async () => {
    const query = search?.query ?? '', run = ++searchRun.current;
    for (let round = 0; round < 60 && pagingRef.current.canLoad && run === searchRun.current; round++) {
      setSearching(`Ищем… ${historyRef.current.length} сообщений`);
      await pagingRef.current.loadOlder();
      await new Promise(done => setTimeout(done, 80));
      if (findMatches(historyRef.current, query).hits.length) break;
    }
    if (run === searchRun.current) setSearching(null);
  };
  // the limits chip of the header (A26): only from 80% or when exhausted
  const [limits, setLimits] = useState<Awaited<ReturnType<typeof loadLimits>> | null>(null);
  const providerId = view?.provider ?? null, limitsReadable = access.canRead('chats') && !!providerId && kind !== 'task' && kind !== 'helper';
  useEffect(() => {
    if (!limitsReadable || !active) return;
    let alive = true;
    void loadLimits().then(result => {if (alive) setLimits(result);});
    return () => {alive = false;};
  }, [limitsReadable, active, providerId]);
  const limitInfo = limits?.ok ? limitsFor(limits.value, providerId) : null, chip = limitChip(limitInfo);
  const [hasCopy, setHasCopy] = useState(false);
  useEffect(() => {
    if (!view?.chatId || reading || (kind !== 'free' && kind !== 'project')) {setHasCopy(false); return;}
    let alive = true;
    void hasWorktree(view.chatId).then(value => {if (alive) setHasCopy(value);});
    return () => {alive = false;};
  }, [view?.chatId, reading, kind]);
  const [rolling, setRolling] = useState(false);
  const goBranch = (id: string) => onOpenBranch?.(id, view?.chatId);
  const exportChat = async () => {
    if (!view?.chatId || exporting) return;
    if (offline) {toast.show('Нет связи', 'info'); return;}
    setExporting(true);
    const result = await exportMarkdown(view.chatId, view.subChatId);
    setExporting(false);
    if (!result.ok || !result.value?.content) {toast.show(result.ok ? 'Не удалось подготовить файл' : result.text, 'error'); return;}
    await shareExport(result.value).catch(() => toast.show('Не удалось поделиться', 'error'));
  };
  const archiveHere = async () => {
    const id = view?.chatId; if (!id) return;
    if (offline) {toast.show('Нет связи', 'info'); return;}
    const done = await archiveChats([id]);
    if (done.failed.length) {toast.show(failureLine(done, 1), 'error'); return;}
    invalidate('chats'); nav.pop();
    toast.show(archivedText(1), 'success', {label: 'Отменить', duration: 6000, onPress: () => void restoreChats([id]).then(back => {invalidate('chats'); if (back.failed.length) toast.show(failureLine(back, 1), 'error');})});
  };
  const [renaming, setRenaming] = useState<string | null>(null);
  const saveName = async () => {
    const id = view?.chatId, name = (renaming ?? '').trim();
    if (!id || !name) {setRenaming(null); return;}
    try {await call('chats.rename', {id, name}, true); invalidate('chats'); setRenaming(null); toast.show('Переименовано'); void chat.reopen();} catch (failure) {toast.show(writeFailureText(failure), 'error');}
  };
  const rows = menuRows({kind, viewer: !writable, archived, voice: voiceReady && !running, provider: !!providerId, mcp: hasRoute('mcp'), hasChat: !!view?.chatId});
  const rowsShown = rows.filter(row => row !== 'branches' || !!onOpenBranch);
  const openRoute = (name: 'mcp' | 'limits') => {const element = routeElement(name, {projectId: view?.projectId}); if (element) nav.push(element);};
  const menuContext: MenuContext = {
    branches: view && view.subChats.filter(sub => sub.name !== 'Экран блокировки').length > 1 ? view.subChats.filter(sub => sub.name !== 'Экран блокировки').length : null,
    persona: persona?.name, limitsOf: limitInfo?.label ?? (providerId ? knownProviderName(providerId) : null), exporting, offline,
    on: {
      search: () => setSearch({query: '', current: -1}), branches: () => setBranchesOpen(true), persona: persona?.onOpen,
      voice: () => {capture.stop(); setVoiceMode(true);}, mcp: () => openRoute('mcp'), limits: () => setLimitsOpen(true), export: () => void exportChat(),
      rename: () => setTimeout(() => setRenaming(view?.chatName ?? title), 280),
      archive: () => void archiveHere(),
    },
  };
  const actions = useMemo(() => menuActions(rowsShown, menuContext), [rowsShown.join('|'), menuContext.branches, menuContext.persona, menuContext.limitsOf, exporting, view?.chatId, view?.subChatId, voiceReady, running, offline, persona?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const allActions = useMemo(() => [...actions, ...menuExtra], [actions, menuExtra]);
  const emitRef = useRef(onMenuActions); emitRef.current = onMenuActions;
  useEffect(() => {if (bare) emitRef.current?.(allActions);}, [bare, allActions]);
  // A link to `localhost:N` is a port on the server: the project's preview opens it (a project chat at once, elsewhere after choosing the project).
  useEffect(() => {
    if (!active) return;
    setPortHandler(port => {
      if (!hasRoute('preview-port')) {toast.show('Превью откроется на странице проекта', 'info'); return;}
      if (kind === 'project' && view?.projectId) {const element = routeElement('preview-port', {port, projectId: view.projectId}); if (element) nav.push(element); return;}
      setPortFor(port);
    });
    return () => setPortHandler(null);
  }, [active, kind, view?.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ───── one message: the menu (A18) ─────
  const menuTarget: MenuTarget | null = menuMessage ? (() => {
    const message = menuMessage, own = message.role === 'user', source = own ? splitMentions(message.text).text : message.text;
    const at = paging.indexes.get(message.id) ?? -1;
    const all = historyRef.current, position = all.findIndex(item => item.id === message.id);
    const previous = own ? undefined : all.slice(0, Math.max(0, position)).reverse().find(item => item.role === 'user');
    const again = previous ? withSecretTokens(splitMentions(previous.text)) : '';
    const chatRows = !reading && kind !== 'task' && kind !== 'helper' && kind !== 'document';
    return {markdown: source, own, speaking: speaking?.messageId === message.id, offline,
      onSpeak: !own && canSpeak() ? () => {if (!messageSpeech.speak(message.id, source)) toast.show('Озвучивать нечего', 'info');} : undefined, onStopSpeaking: () => messageSpeech.stop(),
      onRetry: !own && chatRows && message.id === lastMessageId && again && canReplyRef.current ? () => void submitRef.current(again, false, true) : undefined,
      onFork: chatRows && view?.subChatId && onOpenBranch ? () => void (async () => {
        const original = view.subChatId!, made = await forkFrom(original, {id: message.id, index: at});
        if (!made.ok) {toast.show(made.text, 'error'); return;}
        goBranch(made.value.id);
        toast.show('Ответвление создано', 'success', {label: 'Вернуться в исходный чат', duration: 6000, onPress: () => goBranch(original)});
      })() : undefined,
      onRollback: chatRows && hasCopy && view?.subChatId && at >= 0 ? () => void (async () => {
        setRolling(true); const done = await rollbackTo(view.subChatId!, at); setRolling(false);
        if (!done.ok) {toast.show(done.text, 'error'); return;}
        void chat.reopen();
      })() : undefined,
      busy: rolling};
  })() : null;

  // ───── cards, the work line, «Новые», the composer's mode ─────
  const strip = !!shownNow.card;
  const buildPlan = async (): Promise<boolean> => {
    const id = view?.subChatId;
    if (!id) return true;
    const done = await setBranchMode(id, 'agent');
    // A server that cannot switch the mode would leave the chat in the plan and the agent would plan again: say so instead of sending.
    if (!done.ok) {toast.show(done.missing ? 'Переключите режим на «Агент» в поле ввода, затем повторите' : done.text, done.missing ? 'info' : 'error'); return false;}
    setModeState('agent');
    return true;
  };
  /**
   * The answer to a question. The agent still waits (a running turn): it goes to the engine itself, nothing queues behind the run. When the
   * wait is gone (timeout, restart) or the server cannot take it, it is a normal message that first stops a running turn.
   */
  const answerQuestion = async (card: Extract<PendingCard, {kind: 'question'}>, payload: QuestionPayload): Promise<boolean> => {
    if (card.messageId === 'live' && running && serverHas('claude.respondToolApproval')) {
      const result = await respondQuestion(card.step.id, payload.questions, payload.answers);
      if (result === 'done') return true;
      if (typeof result === 'object') {toast.show(result.error, 'error'); return false;}
    }
    void submitRef.current(payload.text, card.messageId === 'live' && !!running, true);
    return true;
  };
  const renderCard = (card: PendingCard): React.ReactNode => {
    if (card.kind === 'expired') return <StaleLine text={card.what === 'question' ? QUESTION_EXPIRED : APPROVAL_GONE}/>;
    if (card.kind === 'question') return <QuestionCard questions={card.step.questions!} interactive onSubmit={payload => answerQuestion(card, payload)} locked={!writable}/>;
    if (card.kind === 'plan') return <PlanCard plan={card.step.plan!} interactive onReply={reply} locked={!writable} onBuild={buildPlan} onOpenPlan={kind === 'project' && onOpenPlan ? onOpenPlan : undefined}/>;
    const state = approvals[card.key] ?? (serverHas('claude.respondToolApproval') ? 'ready' : 'unsupported');
    if (state === 'gone') return <StaleLine text={APPROVAL_GONE}/>;
    return <ApprovalCard request={card.approval} state={state} locked={!writable} offline={offline} onAnswer={allow => void answerApproval(card, allow)} onDetails={() => setStepOpen(card.step)}/>;
  };
  const pasteAsFile = async () => {
    if (!view?.subChatId || !text.trim()) return;
    try {
      const made = await call<{filePath: string; filename: string; size: number}>('files.writePastedText', {subChatId: view.subChatId, text, filename: `Текст ${new Date().toISOString().slice(0, 10)}.txt`}, true);
      attach.addAbsolute(made.filePath, made.filename, made.size); setText(''); setDictated(false);
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
  };
  const phaseNote = view && ['sending', 'replaying', 'finishing', 'cancel-requested', 'reconnecting', 'queued'].includes(view.phase) ? PHASE_SUBTITLE[view.phase] : '';
  const todoNow = useMemo(() => {
    if (!view || !running) return null;
    const list = [...stepsOf(view.details, true)].reverse().find(step => step.todos?.length)?.todos;
    return list ? {list, done: list.filter(item => item.status === 'completed').length, total: list.length} : null;
  }, [view?.details, running]); // eslint-disable-line react-hooks/exhaustive-deps
  const awayAt = useRef<string | undefined>(undefined);
  if (!away) awayAt.current = undefined; else awayAt.current ??= lastMessageId;
  const freshCount = arrivedWhileAway(awayAt.current, history, away);
  const cMode = composerMode({viewer: !writable, archived, helper});
  // A message parked for an upload is still the draft: leaving the chat meanwhile does not lose it.
  useComposerDraft(draftKey(view?.chatId ?? null, view?.subChatId ?? null), text.trim() ? text : waiting?.text ?? '', setText);
  // ───── the chip, the model and effort sheet, the mode (A29, A20) ─────
  const [chooserOpen, setChooserOpen] = useState(false), [mode, setModeState] = useState<'agent' | 'plan' | null>(null);
  const hubPurpose: 'hub' | 'voice' = voiceMode ? 'voice' : 'hub';
  const catalogState = useModelCatalog(chooserOpen);
  const hasMode = (kind === 'free' || kind === 'project') && !!subChatId;
  useEffect(() => {
    if (!hasMode || !subChatId) {setModeState(null); return;}
    let alive = true;
    void call<{mode?: string} | null>('chats.getSubChat', {id: subChatId, includeMessages: false}).then(sub => {if (alive) setModeState(sub?.mode === 'plan' ? 'plan' : 'agent');}).catch(() => {if (alive) setModeState(null);});
    return () => {alive = false;};
  }, [hasMode, subChatId]);
  /** The mode applies at once (the native run reads it from the server at every send); a refusal puts the old one back. */
  const changeMode = useCallback(async (next: 'agent' | 'plan') => {
    const id = subChatId; if (!id) return;
    const before = mode; setModeState(next);
    const done = await setBranchMode(id, next);
    if (!done.ok) {setModeState(before); toast.show(done.text, 'error');}
  }, [subChatId, mode, toast]);
  const chooserCurrent = (hub ? routed?.choice : null) ?? choiceOfChat(view?.provider, view?.model, view);
  // While the agent works or a message is on its way the engine cannot take another model: the chip is read-only then.
  const modelChip = chipState({kind, hasRecord: !!view?.chatId && !!subChatId, writable: writable && !archived, busy: !!running || !!view?.pending});
  const chipLabel = chipText({mode: hasMode ? mode : null, modelText});
  const openChooser = () => {if (!view?.provider && !hub) return; Keyboard.dismiss(); setChooserOpen(true); if (hasMode) showHint('mode');};
  openModelsRef.current = openChooser;
  const reasoningCache = useRef(new Map<string, ReasoningCapability | null>());
  const [, bumpReasoning] = useState(0);
  const extraReasoning = useCallback((provider: string, model: string | null) => {
    const key = `${provider}|${model ?? ''}`;
    if (reasoningCache.current.has(key)) return reasoningCache.current.get(key) ?? null;
    reasoningCache.current.set(key, null);
    void loadReasoning(provider, model).then(found => {if (found) {reasoningCache.current.set(key, found); bumpReasoning(value => value + 1);}});
    return null;
  }, []);
  const pickModel = async (choice: ModelChoice, scope: SaveScope, keepOpen = false) => {
    if (!view) return;
    // Only a tap on a model closes the sheet; a change of the level keeps it open so two levels can be tried.
    if (!keepOpen) setChooserOpen(false);
    const catalog = catalogState.catalog;
    const before = {provider: view.provider, model: view.model, reasoning: view.level || view.ultra ? {level: view.level ?? null, ultra: !!view.ultra} : null, override: routing?.override ?? null, state: routing?.state ?? null};
    const run = async () => {
      try {
        const applied = await applyChoice({choice, scope, hub, subChatId, hubPurpose, catalog, before},
          defaultDeps(async (provider, model, reasoning) => {if (!(await chat.selectModel(provider, model, reasoning))) throw new Error('SELECT_FAILED');}));
        toast.show(applied.text, 'success', {label: 'Отменить', duration: 6000, onPress: () => void applied.undo().then(() => loadRouting()).catch(failure => toast.show(errorText(failure), 'error'))});
        if (hub) await loadRouting();
      } catch (failure) {if ((failure as Error)?.message !== 'SELECT_FAILED') toast.show(errorText(failure), 'error');}
    };
    // A27: another engine in a chat that already has messages asks first (an empty chat switches at once).
    if (!hub && switchesEngine(view.provider, selectionOf(choice, catalog).provider, historyRef.current.length > 0)) {
      // the sheet closes first (two modals at once may not show the dialog on Android)
      setTimeout(() => confirm.ask({title: SWITCH_TITLE, text: SWITCH_TEXT, confirm: 'Сменить', onConfirm: () => void run()}), keepOpen ? 0 : 280);
      return;
    }
    await run();
  };
  const chooserAction = (kind: RowAction['kind'] | 'all') => {
    setChooserOpen(false);
    const name = kind === 'login' || kind === 'connections' ? 'connections' : kind === 'limits' ? 'limits' : 'models';
    const element = routeElement(name); if (element) setTimeout(() => nav.push(element), 280);
  };
  const asSettings = async () => {
    if (!subChatId) return;
    setChooserOpen(false);
    try {await modelsApi.setChatOverride(subChatId, null); await loadRouting(); toast.show('Этот чат — как в настройках', 'success');} catch (failure) {toast.show(errorText(failure), 'error');}
  };

  // ───── «/» commands and «@» mentions over the composer (A21, A22) ─────
  const capturingNow = capture.listening || capture.processing;
  const slashAvailableNow = cMode === 'full' && slashAvailable(kind, writable, !!sendOverride);
  // A tap outside (or Back) closes the popup for this text; typing more opens it again.
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  const slash = slashAvailableNow && !capturingNow && dismissedAt !== text ? slashQuery(text) : null;
  const mentionAt = cMode === 'full' && writable && !capturingNow && !slash && dismissedAt !== text ? mentionQuery(text) : null;
  useBackLayer('sheet', () => {if (!slash && !mentionAt) return false; setDismissedAt(text); return true;}, !!(slash || mentionAt));
  const projectPath = useRef<Promise<string | null> | null>(null);
  const pathOfProject = () => (projectPath.current ??= projectPathOf(view?.projectId ?? null));
  const [serverCmds, setServerCmds] = useState<ListResult | null>(null);
  const ownAllowed = access.canRead('files');
  useEffect(() => {
    if (!slash) {setServerCmds(previous => previous && !previous.ok ? null : previous); return;}
    if (serverCmds) return;
    let alive = true;
    void pathOfProject().then(path => loadServerCommands(path)).then(result => {if (alive) setServerCmds(result);});
    return () => {alive = false;};
  }, [!!slash]); // eslint-disable-line react-hooks/exhaustive-deps
  const commandItems = useMemo(() => allCommands(serverCmds?.ok ? serverCmds.items : [], {withOwn: ownAllowed, withModes: hasMode}), [serverCmds, ownAllowed, hasMode]);
  const startClean = async () => {
    const id = view?.chatId;
    if (!id || !onOpenBranch) {toast.show('Здесь нельзя начать с чистого листа', 'info'); return;}
    const made = await createBranch(id, mode ?? 'agent');
    if (!made.ok) {toast.show(made.text, 'error'); return;}
    goBranch(made.value.id);
  };
  /** One command: modes switch, `/compact` goes out as a message, `/clear` is a new ответвление, the rest send their text. */
  const runCommand = async (item: SlashItem, args: string): Promise<boolean> => {
    setText('');
    if (item.action === 'plan' || item.action === 'agent') {void changeMode(item.action); toast.show(`Режим: ${item.action === 'plan' ? 'План' : 'Агент'}`, 'info'); return true;}
    if (item.action === 'clear') {await startClean(); return true;}
    if (item.action === 'compact') {await submitRef.current('/compact', false, true); return true;}
    const body = item.action === 'prompt' ? (item.prompt ?? '') + (args.trim() ? `\n\n${args.trim()}` : '') : await commandText(item, args, await pathOfProject());
    if (body === null) {setText(`/${item.name}${args ? ` ${args}` : ''}`); toast.show('Не удалось прочитать команду', 'error'); return true;}
    await submitRef.current(body, false, true);
    return true;
  };
  const runTyped = async (value: string): Promise<boolean> => {
    const parsed = parseTyped(value, commandItems);
    if (!parsed && !hasMode && /^\s*\/(plan|agent)\s*$/u.test(value)) {setText(''); toast.show('Здесь нет режимов', 'info'); return true;}
    return parsed ? runCommand(parsed.item, parsed.args) : false;
  };
  const pickCommand = (item: SlashItem) => {
    if (!slash) return;
    const before = text.slice(0, slash.start);
    if (item.argument && (item.action === 'file' || item.action === 'prompt')) {setText(`${before}/${item.name} `); return;}
    setText(before); void runCommand(item, '');
  };
  const slashSections: PopupSection[] = slash ? [{key: 'commands', rows: filterCommands(commandItems, slash.query).map(item => ({
    key: item.id, icon: item.action === 'plan' ? 'list' as const : item.action === 'agent' ? 'bot' as const : item.action === 'compact' ? 'layers' as const : item.action === 'clear' ? 'eraser' as const : item.name === 'review' ? 'eye' as const : item.own ? 'file-text' as const : 'terminal' as const,
    title: `/${item.name}`, line: item.hint, tag: item.own ? 'своя' : undefined, onPress: () => pickCommand(item)}))}] : [];
  const [lists, setLists] = useState<{skills: MentionItem[]; agents: MentionItem[]; chats: MentionItem[]} | null>(null), [fileHits, setFileHits] = useState<MentionItem[]>([]);
  useEffect(() => {
    if (!mentionAt || lists) return;
    let alive = true;
    void pathOfProject().then(async path => {
      const [skills, agents, chats] = await Promise.all([loadSkills(path), loadAgents(path), loadChats(undefined, view?.chatId)]);
      if (alive) setLists({skills, agents, chats});
    });
    return () => {alive = false;};
  }, [!!mentionAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const mentionQ = mentionAt?.query ?? null;
  useEffect(() => {
    if (mentionQ === null || !access.canRead('files') || offline || !mentionQ.trim()) {setFileHits([]); return;}
    let alive = true;
    const timer = setTimeout(() => void searchFiles(mentionQ).then(found => {if (alive) setFileHits(found);}), 250);
    return () => {alive = false; clearTimeout(timer);};
  }, [mentionQ, offline]); // eslint-disable-line react-hooks/exhaustive-deps
  const attachHistory = async (item: MentionItem) => {
    if (!view?.subChatId) return;
    toast.show('Прикладываем историю беседы…', 'info');
    const exported = await exportMarkdown(item.id, null);
    if (!exported.ok || !exported.value?.content) {toast.show(exported.ok || !exported.missing ? 'Не удалось приложить историю беседы' : 'Этот сервер ещё не умеет прикладывать беседы. Обновите Gora на сервере.', 'error'); return;}
    try {
      const filename = `История · ${item.title.replace(/[\/\\:*?"<>|]+/gu, ' ').slice(0, 60)}.md`;
      const made = await call<{filePath: string; filename: string; size: number}>('files.writePastedText', {subChatId: view.subChatId, text: exported.value.content, filename}, true);
      attach.addAbsolute(made.filePath, made.filename, made.size);
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
  };
  const pickMention = async (item: MentionItem) => {
    if (!mentionAt) return;
    if (item.group === 'chats') {setText(text.slice(0, mentionAt.start).replace(/\s+$/u, '')); await attachHistory(item); return;}
    const display = displayOf(item);
    if (item.group === 'files') {
      const absolute = await absoluteOf(item);
      if (!absolute) {toast.show('Не удалось найти файл на сервере', 'error'); return;}
      setPicks(previous => [...previous, {display, kind: 'file', value: absolute}]);
    } else setPicks(previous => [...previous, {display, kind: item.group === 'skills' ? 'skill' : 'agent', value: item.id}]);
    setText(previous => insertMention(previous, display));
  };
  const mentionSections: PopupSection[] = mentionAt ? groupMentions({files: fileHits, skills: lists?.skills ?? [], agents: lists?.agents ?? [], chats: lists?.chats ?? []}, mentionAt.query, {filesAllowed: access.canRead('files')}).map(entry => ({
    key: entry.group, title: GROUP_TITLES[entry.group], rows: entry.items.map(item => ({key: `${item.group}:${item.id}`, icon: entry.group === 'files' ? 'file' as const : entry.group === 'skills' ? 'puzzle' as const : entry.group === 'agents' ? 'bot' as const : 'chat' as const,
      title: item.title, line: item.line, onPress: () => void pickMention(item)}))})) : [];

  // ───── «Срочно» and the one-time hints (A29) ─────
  const showHint = useOneTimeHint(text => toast.show(text, 'info'));
  const urgentOn = (urgent ? urgent.on : armed) && !!running;
  const toggleUrgent = () => {if (urgent) urgent.toggle(); else setArmed(value => !value);};
  useEffect(() => {if (!running) setArmed(false);}, [running]);
  useEffect(() => {if (capture.listening && !capture.holding) showHint('mic');}, [capture.listening]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (running && text.trim() && cMode === 'full') showHint('urgent');}, [running, !!text.trim()]); // eslint-disable-line react-hooks/exhaustive-deps

  // The list gets stable props: data, keys and renderItem keep their identity while only the composer (typing) re-renders this screen, and
  // everything a row reads that does change goes through `feedState` (extraData), so a streamed token re-renders the live row, not every cell.
  const feed = useMemo(() => view ? feedItems(history, view.pendingMessage, !!live, !!ended && !answerFailed, chat.queue, !!footer, waiting?.text ?? null, decided) : EMPTY_FEED,
    [history, view?.pendingMessage, !!live, !!ended && !answerFailed, chat.queue, !!footer, waiting?.text, decided]); // eslint-disable-line react-hooks/exhaustive-deps
  const feedRef = useRef<FeedContext>(null as unknown as FeedContext);
  const highlight = useMemo(() => ({ids: new Set(found.hits.map(hit => hit.messageId)), current: found.hits[search?.current ?? -1]?.messageId ?? null}), [hitKey, search?.current]); // eslint-disable-line react-hooks/exhaustive-deps
  feedRef.current = {liveAsk: !!liveAsk, order: feed.map(item => 'message' in item ? item.message.id : ''), highlight, view: view as ChatView, running: !!running, ended, indexes: paging.indexes, lastMessageId, canReply: canReplyRef.current, canRetry, retryLast, switchModel, openProviders, footer, chat, cancelWaiting, offline};
  const endedKey = ended ? `${ended.reason}|${ended.quiet}|${ended.retry}|${ended.failure?.canChangeModel}` : '';
  const feedState = useMemo(() => ({view, running: !!running, endedKey, indexes: paging.indexes, lastMessageId, canReply: canReplyRef.current, canRetry, canSwitch: !!switchModel, canOpenProviders: !!openProviders, footer, askId, liveAsk: !!liveAsk, highlight, offline}),
    [view, running, endedKey, paging.indexes, lastMessageId, canReplyRef.current, canRetry, !!switchModel, !!openProviders, footer, askId, !!liveAsk, highlight, offline]); // eslint-disable-line react-hooks/exhaustive-deps
  const renderFeedItem = useCallback(({item}: {item: FeedItem}) => {
    const c = feedRef.current;
    const mark = (id: string, node: React.ReactElement) => c.highlight.ids.has(id) ? <View style={id === c.highlight.current ? s.hitNow : s.hit}>{node}</View> : node;
    // A message the owner took out of the agent's context: still readable, dimmed, with a quiet note (the server never hands it to the agent).
    const dim = (message: TranscriptMessage, node: React.ReactElement) => message.metadata?.contextExcluded === true ? <View style={s.excluded}>{node}<Text style={s.excludedNote}>Не в контексте агента</Text></View> : node;
    return item.kind === 'user' ? mark(item.message.id, dim(item.message, <MemoBubble message={item.message} onMenu={openMenu}/>))
        : item.kind === 'agent' ? mark(item.message.id, dim(item.message, <AgentNoteRow note={item.note}/>))
        : item.kind === 'day' ? <DaySeparator label={item.label}/>
        : item.kind === 'answer' ? mark(item.message.id, dim(item.message, <DoneAnswer message={item.message} messageIndex={c.indexes.get(item.message.id) ?? -1} interactive={item.message.id === c.lastMessageId && c.canReply} hideAsks={item.message.id === askRef.current && c.canReply} onReply={reply} onMenu={openMenu} loadPart={loadPart}
          onRetry={item.message.id === c.lastMessageId && c.canRetry ? c.retryLast : undefined} onChangeModel={item.message.id === c.lastMessageId ? c.switchModel : undefined}
          last={item.message.id === c.lastMessageId} onOpenProviders={c.openProviders}/>))
        : item.kind === 'pending' ? <Bubble message={item.message} note={c.view.phase === 'sending' ? 'Отправляется…' : undefined}/>
        : item.kind === 'live' ? <AnswerCard answer={answerOf({text: c.view.streamText, details: c.view.details}, true, c.running ? 'running' : 'done', null)} live={c.running} hideAsks={c.liveAsk} onDecide={() => {}}/>
        : item.kind === 'stopped' && c.ended ? <View style={s.ended}><RunFailure reason={c.ended.reason} tone={c.ended.quiet ? 'muted' : 'danger'}
          onRetry={c.ended.retry && c.canRetry ? c.retryLast : undefined} retryLabel={c.ended.failure?.retryLabel} onChangeModel={c.ended.failure?.canChangeModel ? c.switchModel : undefined}
          onOpenProviders={c.ended.failure?.openProviders ? c.openProviders : undefined}/></View>
        : item.kind === 'decided' ? <View style={s.decided}><Icon name="check" size={15} color={palette.muted}/><Text style={s.decidedText} numberOfLines={2}>{item.text}</Text></View>
        : item.kind === 'waiting' ? <View style={s.queuedRow}>
          <UserBubble text={item.text} mine note={c.offline ? 'Ожидает связи' : 'Загружаем файл…'}/>
          <View style={s.queuedActions}><Pressable accessibilityRole="button" accessibilityLabel="Отменить отправку" onPress={c.cancelWaiting} style={s.queuedButton}><Text style={[s.queuedAction, {color: palette.muted}]}>Отменить</Text></Pressable></View>
        </View>
        : item.kind === 'queued' ? <View style={s.queuedRow}>
          <UserBubble text={item.text} mine note="В очереди · отправится после ответа"/>
          <View style={s.queuedActions}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Отправить срочно: ${item.text.slice(0, 40)}`} onPress={() => {c.chat.dropQueued(item.index); void c.chat.interrupt(item.text);}} style={s.queuedButton}><Text style={s.queuedAction}>Отправить срочно</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Убрать из очереди: ${item.text.slice(0, 40)}`} onPress={() => c.chat.dropQueued(item.index)} style={s.queuedButton}><Text style={[s.queuedAction, {color: palette.muted}]}>Убрать</Text></Pressable>
          </View>
        </View>
        : <>{c.footer}</>;
  }, [openMenu, reply, loadPart]);
  // The header floats over the feed (the messages slip under its soft edge); rows that live right under it (search, the task card) push the feed down instead.
  const flowTop = !bare && (!!search || !!header), overlay = !bare && !flowTop;
  const feedStyle = useMemo(() => ({paddingHorizontal: CHAT.gutter, paddingTop: 16, paddingBottom: overlay ? CHAT.headerH + 12 : 12}), [overlay]);
  const heroStyle = useMemo(() => ({paddingHorizontal: CHAT.gutter, paddingTop: overlay ? CHAT.headerH + 16 : 16, paddingBottom: 24}), [overlay]);
  const [zone, setZone] = useState(0);
  // The Task rows of the chat ask which engine their helper runs on (`subagents.taskRuns`, one request for the sub-chat).
  const runsScope = useMemo(() => view?.chatId && view?.subChatId ? {chatId: view.chatId, subChatId: view.subChatId} : null, [view?.chatId, view?.subChatId]);
  return <TaskRunsContext.Provider value={runsScope}><ChatFilesProvider chatId={view?.chatId ?? null} projectId={view?.projectId ?? null} assetIds={assetIds}><SecretsContext.Provider value={secretsByName}><View style={ui.screen}>
    {bare ? null : <ChatHeader title={kind === 'free' && view?.chatName ? view.chatName : title} subtitle={subtitleText} onBack={back ? nav.pop : undefined} fade={!flowTop}
      right={chip || action || contextMeter ? <>
        {contextMeter ? <ContextMeter value={contextMeter}/> : null}
        {chip ? <Pressable accessibilityRole="button" accessibilityLabel={`${chip.text}. Открыть лимиты`} hitSlop={6} onPress={() => setLimitsOpen(true)} style={s.chip}><Text maxFontSizeMultiplier={1.3} style={s.chipText}>{chip.text}</Text></Pressable> : null}
        {action}
      </> : undefined}
      onMore={allActions.length ? () => setMenuOpen(true) : undefined}/>}
    {flowTop ? <View style={s.headerSpace}/> : null}
    {search ? <ChatSearchBar query={search.query} onQuery={query => {searchRun.current++; setSearching(null); setSearch({query, current: -1});}} current={search.current} count={found.hits.length} onStep={direction => setSearch(previous => previous ? {...previous, current: stepHit(previous.current, found.hits.length, direction)} : previous)}
      onClose={() => {searchRun.current++; setSearching(null); setSearch(null);}} offline={offline} earlier={paging.canLoad} searching={searching} onSearchEarlier={() => void searchEarlier()} capped={found.capped} onMore={() => toast.show('Показаны последние 2000 сообщений', 'info')}/> : null}
    {typeof header === 'function' ? header({lastAnswer: lastAnswer?.text ?? null, scrolled}) : header}
    {!view ? <View style={s.fill}>
      {chat.opening ? <ChatSkeleton full/> : null}
      {chat.opening && chat.slow ? <View style={s.slowOpen}><ChatNotice tone="info" text={SLOW_OPEN_TEXT} actions={<ChatNoticeAction label="Повторить" onPress={() => void chat.retry()}/>}/></View> : null}
      {!chat.opening && chat.error === 'DEVICE_ROLE_FORBIDDEN' ? <NoAccess area={writeArea === 'hub' ? 'hub' : 'chats'} onBack={nav.pop}/> : null}
      {!chat.opening && subGone ? <StateView icon="alert" title={GONE_OPEN_TITLE} detail={GONE_OPEN_TEXT} action={<Button title="Назад" icon="chevron-left" variant="secondary" onPress={nav.pop}/>}/> : null}
      {!chat.opening && chat.error && chat.error !== 'DEVICE_ROLE_FORBIDDEN' && !subGone && !leavesWhenGone ? <StateView icon={isLockedOpen(chat.error) ? 'lock' : 'alert'} title={isLockedOpen(chat.error) ? LOCKED_OPEN_TITLE : 'Не удалось открыть беседу'} detail={isLockedOpen(chat.error) ? openErrorText(chat.error) : chat.errorDetail ?? openErrorText(chat.error)} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void chat.retry()}/>}/> : null}
      {!chat.opening && !chat.error && !leavesWhenGone ? <StateView icon="alert" title="Беседа не открылась" detail="Сервер не ответил. Нажмите «Повторить»." action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void chat.retry()}/>}/> : null}
    </View> : !history.length && !live && !view.pendingMessage && !chat.queue.length && !waiting && empty ? <ScrollView style={s.fill} contentContainerStyle={heroStyle} keyboardShouldPersistTaps="handled">
      <View style={s.hero}>
        <Text style={s.heroTitle}>{empty.title}</Text>
        <Text style={s.heroText}>{empty.text}</Text>
        {empty.suggestions?.length ? <View style={s.suggestions}>{empty.suggestions.map(item => <Pressable key={item} accessibilityRole="button" onPress={() => void submit(item)} style={({pressed}) => [s.suggestion, pressed && {backgroundColor: palette.surfaceAlt}]}><Text style={s.suggestionText}>{item}</Text></Pressable>)}</View> : null}
      </View>
      {footer}
    </ScrollView> : <View style={s.fill}><FlatList ref={list} inverted style={s.fill} contentContainerStyle={feedStyle} keyboardShouldPersistTaps="handled"
      onScroll={event => {
        const y = event.nativeEvent.contentOffset.y, far = y > FAR_PX;
        if (far !== away) setAway(far);
        // Follow the newest row at the bottom; once the reader scrolled away the list keeps their place (see `hold`).
        const next = nextHold(holdRef.current, y);
        if (next !== holdRef.current) {holdRef.current = next; setHold(next);}
        // The task header card folds once when the feed moves away from the bottom (and again after it came back and left).
        if (y > 60 && !scrolledRef.current) {scrolledRef.current = true; setScrolled(value => value + 1);} else if (y < 20) scrolledRef.current = false;
      }} scrollEventThrottle={32}
      // Newest at the bottom (index 0): opening a chat costs one page; scrolling up loads older pages without moving what is on screen.
      data={feed} extraData={feedState} keyExtractor={feedKey} renderItem={renderFeedItem} initialNumToRender={8} maxToRenderPerBatch={6} windowSize={9}
      onScrollToIndexFailed={info => {list.current?.scrollToOffset({offset: info.averageItemLength * info.index, animated: false}); setTimeout(() => list.current?.scrollToIndex({index: info.index, viewPosition: .35, animated: true}), 120);}}
      ItemSeparatorComponent={Gap} onEndReached={() => void paging.loadOlder()} onEndReachedThreshold={0.6}
      maintainVisibleContentPosition={hold ? HOLD_PLACE : undefined}
      ListFooterComponent={paging.loading ? <ChatSkeleton count={3}/> : paging.canLoad ? <View style={s.older}/> : undefined}/>
      <FadeEdge edge="bottom" style={s.fadeBottom}/>
    </View>}
    {away && view ? <ScrollDown fresh={freshCount} onPress={() => list.current?.scrollToOffset({offset: 0, animated: true})} {...downPlace(zone + 12)}/> : null}
    <MessageMenu target={menuTarget} onClose={() => setMenuMessage(null)}/>
    {view && cMode === 'full' && (slash || mentionAt) ? <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={() => setDismissedAt(text)}/> : null}
    <View onLayout={event => setZone(event.nativeEvent.layout.height)}>
    {!strip && detached && view && !view.runId ? <View style={s.notice}><ChatNotice tone="warning" text={offline ? 'Сообщение не отправлено.' : `Сообщение не отправлено. ${problemText(view.problem)}`} actions={<>
      <ChatNoticeAction label="Повторить" onPress={() => void chat.resume()}/>
      {switchModel && explainFailureOf(view.problem)?.canChangeModel ? <ChatNoticeAction label="Сменить модель" onPress={switchModel}/> : null}
    </>}/></View> : null}
    {!strip && detached && view && view.runId ? <View style={s.notice}><ChatNotice tone="info" text={offline || !view.problem ? 'Ответ продолжается на сервере.' : `Ответ продолжается на сервере. ${errorText(view.problem)}`} actions={<ChatNoticeAction label="Показать" onPress={() => void chat.resume()}/>}/></View> : null}
    {!strip && sendProblem ? <View style={s.notice}><ChatNotice tone="warning" text={sendProblem.text} actions={<>
      <ChatNoticeAction label="Повторить" onPress={() => void submit()}/>
      {changeModel ? <ChatNoticeAction label="Сменить модель" onPress={changeModel}/> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" onPress={sendProblem.onDismiss} hitSlop={8} style={s.noticeClose}><Icon name="close" size={16} color={palette.muted}/></Pressable>
    </>}/></View> : null}
    {!strip && view?.problem && !offline && !detached && !running && !gone ? <View style={s.notice}><ChatNotice tone="warning" text={retryProblem ? 'Беседа слишком длинная для загрузки целиком. Показаны последние сообщения.' : errorText(view.problem)}
      actions={<ChatNoticeAction label={retryProblem ? 'Открыть заново' : 'Проверить'} onPress={() => void (retryProblem ? chat.reopen() : chat.resume())}/>}/></View> : null}
    {!strip && view && (chat.opening || chat.unsettled) && chat.slow && !chat.stalled ? <View style={s.notice}><ChatNotice tone="info" text="Загружаем беседу дольше обычного…" actions={<ChatNoticeAction label="Повторить" onPress={() => void chat.retry()}/>}/></View> : null}
    {!strip && view && chat.stalled && !chat.opening ? <View style={s.notice}><ChatNotice tone="warning" text={errorText('REQUEST_TIMEOUT')} actions={<ChatNoticeAction label="Повторить" onPress={() => void chat.retry()}/>}/></View> : null}
    {!strip && ownerQueueLine ? <View style={s.notice}><ChatNotice tone="info" text={ownerQueueLine} actions={<ChatNoticeAction label="Отправить сейчас" onPress={() => void ownerQueue.sendNow()}/>}/></View> : null}
    {!strip && view && !view.canSend && view.unavailableReason === 'SUBCHAT_EMPTY' && !view.subChatId ? <View style={s.notice}><ChatNotice tone="info" text={errorText('SUBCHAT_EMPTY')}/></View> : null}
    {!strip && view && !view.canSend && !!view.unavailableReason && PERMANENT_UNAVAILABLE.includes(view.unavailableReason) && !running && !view.pending && !sendOverride ? <View style={s.notice}><ChatNotice tone="warning" text={errorText(view.unavailableReason)}
      actions={view.unavailableReason === 'PROVIDERS_FAILED' ? <ChatNoticeAction label="Повторить" onPress={() => void chat.retry()}/> : switchModel ? <ChatNoticeAction label="Выбрать модель" onPress={switchModel}/> : undefined}/></View> : null}
    {chat.deviceChips.length ? <DeviceChips chips={chat.deviceChips}/> : null}
    <DeviceConfirmSheet confirm={chat.deviceConfirm}/>
    {above}
    {shownNow.card ? <CardStrip id={shownNow.card.key} more={shownNow.more} onMore={() => setShownCard(value => value + 1)}>{renderCard(shownNow.card)}</CardStrip> : null}
    {!strip && lengthHint && view && writable && !archived ? <Pressable accessibilityRole="button" onPress={() => void pasteAsFile()} style={s.hintRow}><Text style={s.hintText}>{blocked ? 'Текст длиннее 20 000 знаков · Прикрепить как файл' : lengthHint}</Text></Pressable> : null}
    {speaking ? <SpeechBar starting={speaking.state === 'starting'}/> : null}
    {view && (running || cMode === 'full') ? <WorkLine running={!!running} note={phaseNote} step={currentStep} streaming={!!view.streamText || !!view.details.length} todo={todoNow} onPlan={() => setTodoOpen(true)}/> : null}
    {view && cMode === 'locked' ? <ComposerLocked/> : null}
    {view ? composerLine ?? null : null}
    {view && cMode === 'full' && slash ? <ComposerPopup label="Команды" sections={slashSections} loading={!serverCmds} empty={NO_COMMAND} note={serverCmds && !serverCmds.ok && !serverCmds.missing && offline ? LIST_FAILED : undefined}/> : null}
    {view && cMode === 'full' && mentionAt ? <ComposerPopup label="Упоминания" sections={mentionSections} loading={!lists} empty={mentionAt.query.trim() || lists ? NOTHING_FOUND : undefined} note={offline ? NO_LINK : undefined}/> : null}
    {view && cMode === 'full' && secretCapture.offer ? <View style={s.secretOffer}><SecretOffer offer={secretCapture.offer} onEdit={secretCapture.edit} onAccept={() => void secretCapture.accept()} onDismiss={secretCapture.dismiss}/></View> : null}
    {view && cMode === 'full' ? <ComposerCard onPaste={secretCapture.intercept} value={capturing ? capture.partial : text} onChangeText={value => {setText(value); if (!value) setDictated(false);}} accent={capturing} label={placeholder} editable={canType && !capturing}
      placeholder={!canType && !view.canSend && !running ? (view.unavailableReason === 'PROVIDERS_LOADING' ? 'Проверяем модели…' : view.unavailableReason === 'SUBCHAT_EMPTY' ? 'В беседе пока нет сообщений' : 'Открываем…') : capture.listening ? (capture.holding ? 'Говорите, отпустите — отправится' : 'Слушаю…') : capture.processing ? 'Распознаю…' : placeholder}
      top={<>
        {images.length ? <ScrollView horizontal style={{flexGrow: 0}} showsHorizontalScrollIndicator={false} contentContainerStyle={s.images}>{images.map(image => <View key={image.sha256} style={s.imageChip}>
          <Icon name="image" size={15} color={palette.accent}/><Text numberOfLines={1} style={s.imageName}>{image.name}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Убрать ${image.name}`} hitSlop={8} onPress={() => void chat.removeImage(image.sha256)}><Icon name="close" size={14} color={palette.muted}/></Pressable>
        </View>)}</ScrollView> : null}
        <AttachChips items={attach.items} onRetry={attach.retry} onRemove={attach.remove}/>
        <SecretChips names={parseTokens(text).map(token => token.name)} style={s.secretTop}/>
        {dictated && !capturing ? <CorrectionChips recognised={capture.recognised} edited={text}/> : null}
        {urgentOn ? <View style={s.urgentRow}><Icon name="zap" size={15} color={palette.accent}/><Text style={s.urgentText}>Это сообщение прервёт агента</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Отменить срочную отправку" hitSlop={8} onPress={toggleUrgent} style={s.urgentCancel}><Text style={s.link}>Отменить</Text></Pressable></View> : null}
      </>}
      plus={{label: 'Добавить: фото, файл, камера', disabled: !view.chatId || !addRows.length, onPress: () => {Keyboard.dismiss(); setAddSheet(true);}}}
      pill={modelChip === 'hidden' ? null : {label: chipLabel, a11yLabel: `Модель и усилие: ${chipLabel}`, disabled: modelChip !== 'active', onPress: openChooser}}
      mic={button === 'mic' ? {pressProps: capture.pressProps, listening: capture.listening, processing: capture.processing, label: capture.listening ? 'Остановить запись' : capture.processing ? 'Распознаю' : 'Сказать голосом', hint: 'Нажмите и говорите; удерживайте, чтобы говорить пока держите'} : null}
      action={button === 'stop'
        ? {kind: 'stop', label: view.phase === 'cancel-requested' ? 'Останавливаем' : view.phase === 'queued' ? 'В очереди у агента' : 'Остановить', disabled: view.phase === 'cancel-requested' || view.phase === 'queued', onPress: () => void (onStop ? onStop() : chat.cancel())}
        : {kind: sending || waiting ? 'busy' : urgentOn ? 'urgent' : 'send', label: waiting ? 'Загружаем файл, отправится сама' : running ? (urgentOn ? 'Отправить срочно' : 'Отправить после ответа') : 'Отправить', hint: running ? 'Удерживайте, чтобы отправить срочно, прервав агента' : undefined,
          disabled: sendBlocked, onPress: () => void submit(text, urgentOn && !sendOverride), onLongPress: running && !sending && !waiting && hasPayload ? toggleUrgent : undefined}}/> : null}
    </View>
    <ConversationMenu visible={menuOpen} onClose={() => setMenuOpen(false)} rows={rowsShown} context={menuContext} extra={menuExtra} title={kind === 'task' ? title : undefined}/>
    <BranchesSheet visible={branchesOpen} onClose={() => setBranchesOpen(false)} chatId={view?.chatId ?? null} current={view?.subChatId ?? null} items={view?.subChats ?? []} running={!!running} canWrite={writable && !archived} mode={mode ?? 'agent'}
      onOpen={goBranch} onChanged={() => void chat.reopen()}/>
    <LimitsSheet visible={limitsOpen} onClose={() => setLimitsOpen(false)} provider={providerId} providerLabel={knownProviderName(providerId) ?? 'провайдер'} canChangeModel={writable && !!switchModel} onChangeModel={switchModel}
      onAll={hasRoute('limits') ? () => {setLimitsOpen(false); const element = routeElement('limits'); if (element) setTimeout(() => nav.push(element), 280);} : undefined}/>
    <Sheet visible={renaming !== null} onClose={() => setRenaming(null)} title="Переименовать беседу" footer={<Button title="Сохранить" size="lg" disabled={!(renaming ?? '').trim()} onPress={() => void saveName()}/>}>
      {renaming !== null ? <TextInput autoFocus value={renaming} onChangeText={setRenaming} onSubmitEditing={() => void saveName()} returnKeyType="done" accessibilityLabel="Название беседы" style={s.renameInput}/> : null}
    </Sheet>
    <ActionSheet visible={portFor !== null} onClose={() => setPortFor(null)} title="Открыть превью" subtitle="Выберите проект, где запущен порт"
      actions={(overview.data ?? []).map(project => ({id: project.id, label: project.name, icon: 'globe' as const, onPress: () => {const port = portFor; setPortFor(null); const element = routeElement('preview-port', {port, projectId: project.id}); if (element) setTimeout(() => nav.push(element), 280);}}))}/>
    <Sheet visible={todoOpen && !!todoNow} onClose={() => setTodoOpen(false)} title="План дел">{todoNow ? <TodoList todos={todoNow.list}/> : null}</Sheet>
    <ToolSheet step={stepOpen} visible={!!stepOpen} onClose={() => setStepOpen(null)} loadFull={undefined}/>
    {confirm.sheet}
    <AttachSheet visible={addSheet} onClose={() => setAddSheet(false)} onPick={pickAttachment} canUpload={access.canWrite('files')} canServer={access.canRead('files')} offline={offline}/>
    <ServerFilePicker visible={serverPicker} onClose={() => setServerPicker(false)} onPick={entries => entries.forEach(entry => void attach.addServerFile(entry.path, entry.name, entry.size))}/>
    <ModelChooser visible={chooserOpen} onClose={() => setChooserOpen(false)} title="Этот чат" currentText={chipLabel} current={chooserCurrent} state={catalogState} limits={limits?.ok ? limits.value : null}
      fit={hub ? hubPurpose : modelFit} mode={hasMode && mode ? {value: mode, onChange: next => void changeMode(next)} : null} offline={offline} canDefault={!hub && access.canWrite('settings')}
      hub={hub ? {voice: voiceMode, hasOwn: routed?.source === 'chat', canSettings: access.canWrite('settings')} : null} extraReasoning={extraReasoning}
      onPick={(choice, scope, keepOpen) => void pickModel(choice, scope, keepOpen)} onAsSettings={() => void asSettings()} onAction={chooserAction} onBlocked={text => toast.show(text, 'info')}
      has={{login: hasRoute('connections'), limits: hasRoute('limits'), all: hasRoute('models')}}/>
    {voiceMode && view ? <SlideOver onClose={() => setVoiceMode(false)}>{close => <VoiceMode view={view} send={sendVoice} onClose={close}
      onLesson={hub ? (subChatId, language) => {setVoiceMode(false); setLesson({subChatId, language});} : undefined}/>}</SlideOver> : null}
    {lesson ? <SlideOver onClose={() => setLesson(null)}>{close => <LessonVoice subChatId={lesson.subChatId} language={lesson.language} onClose={close}/>}</SlideOver> : null}
  </View></SecretsContext.Provider></ChatFilesProvider></TaskRunsContext.Provider>;
}

/** The «Работает…» line. Always the same height (empty when idle) so the list above never moves when a run starts or ends, and its
 * one-second clock re-renders only this line, not the whole screen. */
const WorkLine = React.memo(function WorkLine({running, note, step, streaming, todo, onPlan}: {running: boolean; note: string; step: string; streaming: boolean; todo: {done: number; total: number} | null | undefined; onPlan: () => void}) {
  const elapsed = useElapsed(running);
  if (!running) return <View style={s.workRow}/>;
  return <View style={s.workRow} accessibilityLiveRegion="polite">
    <ActivityIndicator size={14} color={palette.accent}/>
    <Text style={s.workingText} numberOfLines={1}>{note || workingLine(elapsed, step || waitHint(elapsed, streaming))}</Text>
    {todo ? <Pressable accessibilityRole="button" accessibilityLabel={`План дел ${todo.done} из ${todo.total}`} hitSlop={6} onPress={onPlan} style={s.planLink}><Text style={s.link}>План дел {todo.done}/{todo.total}</Text></Pressable> : null}
  </View>;
});

/** How many seconds the agent has been working on this turn (starts when the run does). */
function useElapsed(active: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) {setSeconds(0); return;}
    const started = Date.now(); setSeconds(0);
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return seconds;
}
/** Results of the assistant's actions on this phone (alarm set, timer started, app opened). */
export function DeviceChips({chips}: {chips: DeviceChip[]}) {
  return <View style={s.deviceChips}>{chips.slice(-3).map(chip => <View key={chip.id} accessibilityLiveRegion="polite" style={[s.deviceChip, chip.state === 'error' && {backgroundColor: palette.dangerSoft}]}>
    {chip.state === 'running' ? <ActivityIndicator size="small" color={palette.accent}/> : <Icon name={chip.state === 'ok' ? 'check-circle' : 'alert'} size={15} color={chip.state === 'ok' ? palette.success : palette.danger}/>}
    <Text style={s.deviceChipText} numberOfLines={2}>{chip.text}</Text>
  </View>)}</View>;
}

/** contract-v2 ⚠ actions (SMS, calendar event): the phone asks before acting. */
export function DeviceConfirmSheet({confirm}: {confirm: DeviceConfirm | null}) {
  return <Sheet visible={!!confirm} onClose={() => confirm?.cancel()} title={confirm?.title ?? ''} footer={confirm ? <View style={{flexDirection: 'row', gap: 10}}>
    <View style={{flex: 1}}><Button title="Отмена" variant="secondary" size="lg" onPress={confirm.cancel}/></View>
    <View style={{flex: 1}}><Button title={confirm.primary} size="lg" onPress={confirm.accept}/></View>
  </View> : undefined}>
    {confirm?.lines.filter(Boolean).map((line, index) => <Text key={index} style={{fontSize: 16, lineHeight: 23, color: index === 0 ? palette.muted : palette.ink, marginBottom: 6}}>{line}</Text>)}
  </Sheet>;
}

const explainFailureOf = (problem: string | null | undefined) => explainFailure(problem);
const problemText = (problem: string | null | undefined) => explainFailure(problem)?.reason ?? (problem ? errorText(problem) : 'Попробуйте ещё раз.');
const Gap = () => <View style={s.gap}/>;
/** The «ещё раз» icon of the newest answer (AnswerCard's `onRetry`) and the placement of «вниз» (ScrollDown's `bottom`, `align`): contract props of the cards and answer parts, spread so each side builds on its own. */
const answerRetry = (onRetry?: () => void): {onRetry?: () => void} => ({onRetry});
const downPlace = (bottom: number): {bottom: number; align: 'center'} => ({bottom, align: 'center'});
const feedKey = (item: FeedItem) => item.key;
/** Inverted list: index 0 (the live answer) grows at the bottom. Away from the bottom, hold what the reader sees; never autoscroll. At the bottom the prop is off, so the growth simply pushes older rows up. */
const HOLD_PLACE = {minIndexForVisible: 1} as const;
const EMPTY_FEED: FeedItem[] = [];
type FeedContext = {liveAsk: boolean; order: string[]; highlight: {ids: ReadonlySet<string>; current: string | null}; view: ChatView; running: boolean; ended: ReturnType<typeof endedNote> | null; indexes: Map<string, number>; lastMessageId?: string; canReply: boolean; canRetry: boolean; retryLast: () => void; switchModel?: () => void; openProviders?: () => void; footer: React.ReactNode; chat: ReturnType<typeof useNativeChat>; cancelWaiting: () => void; offline: boolean};

type FeedItem = {key: string} & ({kind: 'user' | 'answer' | 'pending'; message: TranscriptMessage} | {kind: 'agent'; message: TranscriptMessage; note: AgentNote} | {kind: 'live' | 'stopped' | 'footer'} | {kind: 'queued'; text: string; index: number} | {kind: 'waiting'; text: string} | {kind: 'decided'; text: string} | {kind: 'day'; label: string});
const hasUserContent = (message: TranscriptMessage) => {const {text, mentions, secrets} = splitMentions(message.text); return !!text.trim() || !!mentions.length || !!secrets.length || message.details.some(detail => detail.kind === 'file');};
/** The feed in time order, reversed for the inverted list (index 0 = the bottom). */
function feedItems(history: TranscriptMessage[], pendingMessage: TranscriptMessage | null | undefined, live: boolean, ended: boolean, queue: string[], footer: boolean, waiting: string | null = null, decided: Array<{key: string; text: string}> = []): FeedItem[] {
  // A day separator before the first message of each day (only when the server sends message times).
  const items: FeedItem[] = [];
  let day = '';
  for (const message of history) {
    // A user turn that was only engine service text (an interrupt wrapper with nothing after it) has nothing to show.
    if (message.role === 'user' && !hasUserContent(message)) continue;
    const key = dayKey(message.at);
    if (key && key !== day) {day = key; items.push({key: `day:${key}:${message.id}`, kind: 'day', label: dayLabel(message.at)});}
    const note = agentNoteOf(message);
    if (note) items.push({key: message.id, kind: 'agent', message, note});
    else items.push({key: message.id, kind: message.role === 'user' ? 'user' : 'answer', message});
  }
  if (pendingMessage) items.push({key: 'pending:' + pendingMessage.id, kind: 'pending', message: pendingMessage});
  if (live) items.push({key: 'live', kind: 'live'});
  decided.forEach(item => items.push({key: `decided:${item.key}`, kind: 'decided', text: item.text}));
  if (ended) items.push({key: 'stopped', kind: 'stopped'});
  queue.forEach((text, index) => items.push({key: `queued:${index}`, kind: 'queued', text, index}));
  if (waiting !== null) items.push({key: 'waiting', kind: 'waiting', text: waiting});
  if (footer) items.push({key: 'footer', kind: 'footer'});
  return items.reverse();
}

/**
 * 2.0.0-beta.26 streaming jank: every streamed token re-renders the list, and each finished answer used to rebuild its AnswerCard
 * (and re-parse its markdown). Finished rows only re-render when their message object changes.
 */
const noop = () => {};
type PartLoader = (messageIndex: number, step: ToolStep) => Promise<{step: ToolStep; cut: boolean}>;
const DoneAnswer = React.memo(function DoneAnswer({message, messageIndex, interactive, hideAsks, onReply, onMenu, loadPart, onRetry, onChangeModel, last, onOpenProviders}: {message: TranscriptMessage; messageIndex: number; interactive: boolean; hideAsks: boolean; onReply: (text: string) => void; onMenu: (message: TranscriptMessage) => void; loadPart: PartLoader; onRetry?: () => void; onChangeModel?: () => void; last?: boolean; onOpenProviders?: () => void}) {
  const loadFull = useCallback((step: ToolStep) => loadPart(messageIndex, step), [loadPart, messageIndex]);
  const menu = useCallback(() => onMenu(message), [onMenu, message]);
  // A run's error text keeps its readable head in the answer; the technical tail (npm log line, «Движок: …») is behind «Подробнее».
  const failed = useMemo(() => hasRunErrorTail(message.text) ? failureHeadline(message.text) : null, [message.text]);
  const shown = useMemo(() => failed ? {...message, text: failed.headline} : message, [message, failed]);
  // A provider's own error as the last message (out of credit, bad key, rate limit): one Russian line and the right action; the raw text is behind «Подробнее».
  const provider = useMemo(() => last ? providerFailureOf(message.text) : null, [last, message.text]);
  if (provider) return <View style={s.ended}><RunFailure reason={provider.failure.reason} details={provider.details} onRetry={onRetry} retryLabel={provider.failure.retryLabel}
    onChangeModel={provider.failure.canChangeModel ? onChangeModel : undefined} onOpenProviders={provider.failure.openProviders ? onOpenProviders : undefined}/></View>;
  return <AnswerCard answer={answerOf(shown, false, 'done', null)} onDecide={noop} at={message.at} loadFull={messageIndex >= 0 ? loadFull : undefined} interactive={interactive} hideAsks={hideAsks} onReply={onReply} onMenu={menu} {...answerRetry(onRetry)}
    after={failed ? <RunFailure details={failed.details} onRetry={onRetry} onChangeModel={failed.failure?.canChangeModel || !failed.failure ? onChangeModel : undefined}/> : undefined}/>;
}, (a, b) => a.messageIndex === b.messageIndex && a.interactive === b.interactive && a.hideAsks === b.hideAsks && a.onMenu === b.onMenu && a.loadPart === b.loadPart && a.onRetry === b.onRetry && a.onChangeModel === b.onChangeModel && a.last === b.last && a.onOpenProviders === b.onOpenProviders && (a.message === b.message || (a.message.id === b.message.id && a.message.text === b.message.text && a.message.details === b.message.details)));
const MemoBubble = React.memo(function MemoBubble({message, onMenu}: {message: TranscriptMessage; onMenu: (message: TranscriptMessage) => void}) {return <Bubble message={message} onMenu={onMenu}/>;},
  (a, b) => a.onMenu === b.onMenu && (a.message === b.message || (a.message.id === b.message.id && a.message.text === b.message.text)));

function Bubble({message, note, onMenu}: {message: TranscriptMessage; note?: string; onMenu?: (message: TranscriptMessage) => void}) {
  const {text, mentions, paths, secrets} = splitMentions(message.text);
  const files = message.details.filter(detail => detail.kind === 'file').map(detail => detail.label);
  const extra = [...mentions, ...files];
  return <View style={{gap: 6}}>
    {secrets.length ? <SecretChips names={secrets} style={s.secretBubble}/> : null}
    {extra.length ? <View style={s.mentions}>{extra.map((item, index) => {
      const target = index < mentions.length ? paths[index] : null;
      return target ? <AttachmentMention key={index} label={item} path={target}/>
        : <View key={index} style={s.mention}><Icon name={files.includes(item) ? 'image' : 'paperclip'} size={12} color={palette.muted}/><Text numberOfLines={1} style={s.mentionText}>{item}</Text></View>;
    })}</View> : null}
    {text ? <UserBubble text={text} mine note={note} at={message.at} onMenu={onMenu ? () => onMenu(message) : undefined}/> : note ? <Text style={[s.mentionText, {alignSelf: 'flex-end'}]}>{note}</Text> : null}
  </View>;
}

/** Provider/model choice for this conversation (the 1.x «Модель недоступна» banner is gone: a working model is picked automatically). */

const s = StyleSheet.create({
  deviceChips: {paddingHorizontal: 16, paddingBottom: 6, gap: 6},
  deviceChip: {flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', maxWidth: '100%', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: palette.surfaceAlt},
  deviceChipText: {fontSize: 13.5, color: palette.ink, flexShrink: 1},
  headerActions: {flexDirection: 'row', alignItems: 'center'},
  fill: {flex: 1},
  headerSpace: {height: CHAT.headerH},
  fadeBottom: {bottom: 0},
  gap: {height: CHAT.separator},
  older: {height: 40, marginBottom: 8, alignSelf: 'center'},
  truncated: {alignSelf: 'center', textAlign: 'center', fontSize: 12.5, color: palette.muted, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: palette.tinted, overflow: 'hidden'},
  hero: {alignItems: 'center', gap: 8, paddingVertical: 16},
  heroTitle: {fontFamily: 'serif', fontSize: 24, lineHeight: 30, fontWeight: '700', color: palette.ink, textAlign: 'center'},
  heroText: {fontSize: 14, lineHeight: 20, color: palette.muted, textAlign: 'center', paddingHorizontal: 12},
  suggestions: {alignSelf: 'stretch', gap: 8, marginTop: 8},
  suggestion: {minHeight: 48, justifyContent: 'center', paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line},
  suggestionText: {fontSize: 15, color: palette.ink},
  queuedRow: {gap: 6},
  decided: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32},
  decidedText: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.muted},
  queuedActions: {flexDirection: 'row', justifyContent: 'flex-end', gap: 16},
  queuedAction: {fontSize: 13, fontWeight: '600', color: palette.accent},
  queuedButton: {minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center'},
  noticeClose: {minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center'},
  workingText: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.muted},
  ended: {marginTop: -8},
  askScroll: {maxHeight: 340, flexGrow: 0},
  askBox: {paddingHorizontal: 12, paddingBottom: 6},
  mentions: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignSelf: 'flex-end', maxWidth: '100%', gap: 6},
  secretOffer: {marginHorizontal: CHAT.composerMargin, marginBottom: 6},
  secretTop: {paddingHorizontal: 4, paddingBottom: 4},
  secretBubble: {justifyContent: 'flex-end', alignSelf: 'flex-end', maxWidth: '100%'},
  mention: {flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '86%', height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: palette.surfaceAlt},
  mentionText: {fontSize: 13, lineHeight: 18, color: palette.muted, flexShrink: 1},
  notice: {marginHorizontal: CHAT.composerMargin, marginBottom: 8},
  slowOpen: {marginHorizontal: CHAT.gutter, marginTop: 12},
  excluded: {opacity: .5, gap: 2},
  excludedNote: {alignSelf: 'flex-end', fontSize: 12, lineHeight: 16, color: palette.muted},
  renameInput: {minHeight: 48, paddingHorizontal: 14, borderRadius: 12, backgroundColor: palette.surfaceAlt, color: palette.ink, fontSize: 16},
  hit: {backgroundColor: palette.accentSoft, borderRadius: 12, marginHorizontal: -6, paddingHorizontal: 6, opacity: .85},
  hitNow: {backgroundColor: palette.accentSoft, borderRadius: 12, marginHorizontal: -6, paddingHorizontal: 6, borderWidth: 1.5, borderColor: palette.accent},
  chip: {minHeight: 32, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  chipText: {fontSize: 12.5, fontWeight: '600', color: palette.muted},
  workRow: {flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, minHeight: 28},
  planLink: {minHeight: 44, justifyContent: 'center'},
  hintRow: {marginHorizontal: 16, minHeight: 44, justifyContent: 'center'},
  hintText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
  link: {fontSize: 14, fontWeight: '600', color: palette.accent},
  images: {gap: 6},
  imageChip: {flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 200, paddingHorizontal: 12, height: 32, borderRadius: 16, backgroundColor: palette.sunken, marginLeft: 4},
  imageName: {fontSize: 12.5, color: palette.ink, flexShrink: 1},
  urgentRow: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 8},
  urgentText: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.accent},
  urgentCancel: {minHeight: 44, justifyContent: 'center'},
});
