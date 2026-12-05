import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, Linking, PixelRatio, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent} from 'react-native';
import {useResource} from '../../api';
import {bridge, rpcPath} from '../../native';
import {useBackLayer} from '../../gora/back';
import {useKeyboardVisible} from '../../keyboard';
import {isReduced, tween, useDisableSwipeBack, WorkingDot} from '../../motion';
import {Button, Icon, IconButton, LockedNote, NoAccess, StateView, ActionSheet, useConfirm, useToast, ui} from '../../ui';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {serverHas} from '../../gora/capabilities';
import {writeFailureText} from '../../gora/write-error';
import {cleanName, waitingApi} from '../../gora/waiting';
import {toWaitingResult} from '../../gora/project-results';
import {usePreviewProxy, useSite, type Site} from '../../gora/preview-hooks';
import {
  ACCEPT_LINES, CONFLICT_ASK, EXTERNAL_LINK, browserTarget, SIZE_ICONS, SIZE_NAMES, SIZE_ORDER, canRotate, currentStepText, failureLine, hasCopyToShow, isOffline, nothingLine,
  beforeProblem, parseAddress, pathOfUrl, previewApi, hasPreviewMemory, recallPreview, rememberPreview, shownPath, siteUrl, statusLineFor, stoppedLine, TRUST_LINE,
  type PreviewMemory, type Scope, type VersionKey, type WindowSize,
} from '../../gora/preview';
import {readPreviewState, writePreviewState} from '../../gora/preview-store';
import {setChatHandoff} from '../../gora/chat-handoff';
import type {PreviewVersionInfo, ResultFeed, ResultCardRow} from '../../gora/contracts';
import {palette} from '../../theme';
import type {PaneProps} from './pages';
import {PreviewWindow, type SiteState, type SiteWebHandle} from './PreviewWindow';
import {ReworkSheet, RunSheet, NO_LINK, READ_ONLY} from './PreviewSheets';
import {FullscreenPill} from './FullscreenPill';
import {DecisionBar} from './DecisionBar';
import {BeforeShot} from './BeforeShot';
import {usePreviewFullscreen} from '../../gora/preview-fullscreen';

export const NO_SITE = {title: 'У проекта нет сайта для показа', action: 'Попросить ИИ настроить запуск'};
export const NOT_STARTED = {title: 'Сайт не запущен'};
export const DOWNLOAD_BLOCKED = 'Скачивание в превью не поддерживается';
export const SOCKET_LOST = 'Нет связи с сервером';

/**
 * B05 «Превью»: the site of the project in a real WebView through the proxy of the app. The address bar (status chip → B06, the path, refresh,
 * window size, «Ещё» → B08), one status line when there is something to say, the row «Было | Стало» when a task's copy is chosen (B09), the window
 * and, when a decision waits, the bar «Принять · Отклонить · Доработать…». The windows stay mounted while the project is open (the segment does not
 * reload them); the height of the window is frozen while the keyboard is up so the site is not pushed.
 */
export function PreviewPane({projectId, name, path: folder, chatId, active, go, refreshWorkspace, openResults, intent, onChrome}: PaneProps) {
  const toast = useToast(), confirm = useConfirm(), access = useDeviceAccess(), typing = useKeyboardVisible();
  const readable = access.canRead('projects'), canWrite = access.canWrite('projects');
  const proxy = usePreviewProxy(readable);
  const [memo, setMemo] = useState<PreviewMemory>(() => ({...recallPreview(projectId), ...(intent?.versionChatId ? {versionChatId: intent.versionChatId} : {})}));
  const patch = useCallback((next: Partial<PreviewMemory>) => {rememberPreview(projectId, next); setMemo(previous => ({...previous, ...next}));}, [projectId]);
  // What a link asked for (a port, the copy of a task) is taken once; the person's own choice wins after that.
  const [ask, setAsk] = useState<number | null>(intent?.port ?? null);
  useEffect(() => {if (intent?.port) setAsk(intent.port);}, [intent?.port]);
  useEffect(() => {if (intent?.versionChatId) patch({versionChatId: intent.versionChatId});}, [intent?.versionChatId]); // eslint-disable-line react-hooks/exhaustive-deps
  // What the pane remembers (size, port, page, copy): in memory while the app lives, on the phone's vault after a restart; saved only once it is read.
  const [stored, setStored] = useState(() => hasPreviewMemory(projectId));
  useEffect(() => {
    if (stored) return;
    let alive = true;
    void readPreviewState(projectId).then(saved => {
      if (!alive) return;
      if (saved) {rememberPreview(projectId, saved); setMemo(previous => ({...saved, versionChatId: intent?.versionChatId ?? saved.versionChatId ?? previous.versionChatId}));}
      setStored(true);
    });
    return () => {alive = false;};
  }, [projectId, stored]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (stored) void writePreviewState(projectId, memo);}, [projectId, memo, stored]);

  // ---- the versions: the copies tasks made (the cards that wait in `results.list`), the one chosen
  const feed = useResource<ResultFeed>(readable ? rpcPath('results.list', {projectId}) : null, {active, poll: 30000, cache: false, topics: ['waiting']});
  // decided in this session: out of the choice at once (the feed catches up a moment later)
  const [done, setDone] = useState<string[]>([]);
  const copies = useMemo(() => (feed.data?.cards ?? []).filter(card => (card.state === 'waiting' || card.state === 'rework') && !done.includes(card.chatId)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 8), [feed.data, done]);
  const only = copies.length === 1 ? copies[0].chatId : null;
  const versionChatId = memo.versionChatId ?? only;
  const card: ResultCardRow | null = copies.find(item => item.chatId === versionChatId) ?? null;
  const vres = useResource<PreviewVersionInfo>(readable && versionChatId ? rpcPath('previewVersion.status', {chatId: versionChatId}) : null, {active, poll: 5000, cache: false});
  const vinfo = hasCopyToShow(vres.data) ? vres.data : null;
  const copyOn = !!versionChatId && !!vinfo;

  // ---- the two sites: the main one and the copy
  const mainScope = useMemo<Scope>(() => ({projectId}), [projectId]), copyScope = useMemo<Scope>(() => ({projectId, chatId: versionChatId ?? undefined}), [projectId, versionChatId]);
  const main = useSite(mainScope, {enabled: readable, active, chosen: memo.port, ask, withPorts: true, mainOnly: copyOn});
  // the task's copy: its own runner, else its own page among the ports the main site lists (a port the person picked for it in the sheet wins)
  const [copyPort, setCopyPort] = useState<number | null>(null);
  useEffect(() => {setCopyPort(null);}, [versionChatId]);
  const copy = useSite(copyScope, {enabled: readable && copyOn, active: active && copyOn, chosen: copyPort, withPorts: false, sharedPorts: main.ports});
  const [view, setView] = useState<VersionKey>('after');
  useEffect(() => {if (!copyOn && view === 'before') setView('after');}, [copyOn, view]);
  const showing: 'main' | 'copy' = copyOn && view === 'after' ? 'copy' : 'main';
  const site = showing === 'copy' ? copy : main, scope = showing === 'copy' ? copyScope : mainScope;

  // ---- the windows
  const mainWin = useRef<SiteWebHandle>(null), copyWin = useRef<SiteWebHandle>(null);
  const win = () => showing === 'copy' ? copyWin.current : mainWin.current;
  const [page, setPage] = useState<{path: string; loading: boolean; canGoBack: boolean}>({path: memo.path, loading: false, canGoBack: false});
  const sockets = useRef({main: 0, copy: 0}), pathOf = useRef({main: memo.path, copy: memo.path});
  const [refreshed, setRefreshed] = useState(0), [editing, setEditing] = useState(false), [draft, setDraft] = useState(''), [addressError, setAddressError] = useState('');
  const onState = (which: 'main' | 'copy') => (state: SiteState) => {
    const port = (which === 'copy' ? copy : main).port, next = port ? pathOfUrl(state.url, proxy.base, port) : null;
    if (next !== null) pathOf.current[which] = next;
    if (which !== showing) return;
    setPage(previous => ({path: next ?? previous.path, loading: state.loading, canGoBack: state.canGoBack}));
    if (next !== null && !state.loading && next !== memo.path) patch({path: next});
  };
  // a new port starts at «/»; the port the person chose is remembered
  const choosePort = (port: number) => {
    if (showing === 'copy') {setCopyPort(port); pathOf.current.copy = '/'; setPage(previous => ({...previous, path: '/'})); if (proxy.base) copyWin.current?.load(siteUrl(proxy.base, port, '/')); return;}
    setAsk(null); patch({port, path: '/'}); pathOf.current.main = '/'; setPage(previous => ({...previous, path: '/'})); if (proxy.base) mainWin.current?.load(siteUrl(proxy.base, port, '/'));};
  const loadPath = (target: string) => {
    if (!proxy.base || !site.port) return;
    setPage(previous => ({...previous, path: target, loading: true})); pathOf.current[showing] = target; win()?.load(siteUrl(proxy.base, site.port, target));
  };
  const switchView = (next: VersionKey) => {
    if (next === view) return;
    setView(next);
    const other = next === 'after' ? copy : main, handle = next === 'after' ? copyWin.current : mainWin.current, key = next === 'after' ? 'copy' : 'main';
    if (proxy.base && other.port && pathOf.current[key] !== page.path) {handle?.load(siteUrl(proxy.base, other.port, page.path)); pathOf.current[key] = page.path;}
    setPage(previous => ({...previous, path: pathOf.current[key] || previous.path}));
  };
  const reload = () => win()?.reload();
  // The site scrolls down: the project's header and segment row fold away (the window gets their height); up, or a tap on the address bar, brings them back.
  const scrolled = (which: 'main' | 'copy') => (direction: 'up' | 'down') => {if (which === showing && active && !editing && !full && !sheetOpen) onChrome?.(direction === 'up');};
  useEffect(() => {if (!active) onChrome?.(true);}, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onChrome?.(true), []); // eslint-disable-line react-hooks/exhaustive-deps
  // «На весь экран» is this same window made big (no second one: the page, its scroll and its state stay): the project hides its header, the pane its bars.
  const tellProject = usePreviewFullscreen(), [full, setFull] = useState(false), wakePill = useRef<(() => void) | null>(null);
  const bindPill = useCallback((wake: () => void) => {wakePill.current = wake;}, []);
  const leaveFull = useCallback(() => {setFull(false); onChrome?.(true);}, []); // eslint-disable-line react-hooks/exhaustive-deps
  useDisableSwipeBack(full); // the left-edge drag belongs to the site while it is full screen, it must not close the project
  useEffect(() => {
    if (!full) return;
    tellProject(true);
    void Promise.resolve(bridge.setOrientationMode('sensor')).catch(() => {}); void Promise.resolve(bridge.setImmersive(true)).catch(() => {});
    return () => {
      tellProject(false);
      void Promise.resolve(bridge.setOrientationMode('app')).catch(() => {}); void Promise.resolve(bridge.setImmersive(false)).catch(() => {});
    };
  }, [full]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (!active && full) setFull(false);}, [active, full]);
  // Back goes through the pages of the site first (0.6), then (in full screen) out of it, then the project takes it (to «Чат»).
  useBackLayer('viewer', () => {if (page.canGoBack) win()?.goBack(); else setFull(false); return true;}, active && (page.canGoBack || full) && !editing);
  const external = useCallback((url: string) => {
    const target = browserTarget(url);
    toast.show(EXTERNAL_LINK, 'info', target ? {label: 'Открыть в браузере', duration: 6000, onPress: () => void Linking.openURL(target).catch(() => {})} : undefined);
  }, [toast]);
  useEffect(() => {
    const off = bridge.on('previewBlocked', () => toast.show(DOWNLOAD_BLOCKED, 'info'));
    return () => {try {off();} catch {/* gone */}};
  }, [toast]);

  // ---- the agent finished: reload only when the page has no open socket (HMR keeps it fresh), else say «Обновлено»
  const mark = vinfo ? `${vinfo.fingerprint}|${vinfo.working}` : '';
  const lastMark = useRef(mark);
  useEffect(() => {
    const before = lastMark.current; lastMark.current = mark;
    if (!before || before === mark || !vinfo) return;
    const [oldPrint, oldWorking] = before.split('|');
    const finished = oldWorking === 'true' && !vinfo.working, changed = oldPrint !== vinfo.fingerprint;
    if (!finished && !changed) return;
    if (sockets.current.copy > 0) setRefreshed(Date.now()); else copyWin.current?.reload();
  }, [mark, vinfo]);
  const [recent, setRecent] = useState(false);
  useEffect(() => {if (!refreshed) return; setRecent(true); const timer = setTimeout(() => setRecent(false), 2000); return () => clearTimeout(timer);}, [refreshed]);

  // ---- the run sheet and the actions of the run
  const [runOpen, setRunOpen] = useState(false), [menu, setMenu] = useState(false), [sizeMenu, setSizeMenu] = useState(false), [copyMenu, setCopyMenu] = useState(false), [rework, setRework] = useState(false);
  const sheetOpen = runOpen || menu || sizeMenu || copyMenu || rework;
  // a sheet over the pane never leaves the header folded behind it
  useEffect(() => {if (sheetOpen) onChrome?.(true);}, [sheetOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busyStart, setBusyStart] = useState(false), [asked, setAsked] = useState(false), [actionError, setActionError] = useState<string | null>(null);
  const locked = () => toast.show('Для этого телефона действие отключено владельцем', 'error');
  const start = async (trust: boolean) => {
    if (!canWrite) return locked();
    setBusyStart(true); setActionError(null);
    try {await previewApi.start(scope, trust); await site.reload();}
    catch (failure) {toast.show(isOffline((failure as {code?: string})?.code) ? NO_LINK : writeFailureText(failure), 'error');}
    finally {setBusyStart(false);}
  };
  const askAi = async () => {
    if (!canWrite) return locked();
    setActionError(null);
    try {await previewApi.askAi(scope); setAsked(true); setRunOpen(false); await site.reload();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
  };
  const aiWorking = !!site.status && (site.status.aiRunning || site.status.phase === 'asking-ai');
  const wasAi = useRef(false);
  useEffect(() => {
    if (aiWorking) {wasAi.current = true; return;}
    if (!wasAi.current || !asked) return;
    wasAi.current = false; setAsked(false);
    if (site.status?.phase === 'failed' || site.status?.phase === 'nothing') toast.show('Не получилось', 'error', {label: 'Журнал', duration: 6000, onPress: () => setRunOpen(true)});
    else toast.show('Готово, запускаю', 'success');
  }, [aiWorking, asked, site.status?.phase, toast]);

  // ---- decisions (B09)
  const [acting, setActing] = useState<string | null>(null), [accepted, setAccepted] = useState(false), [codeLine, setCodeLine] = useState<{kind: 'conflict' | 'main-dirty' | 'made-up'; count?: number} | null>(null);
  const [undoOk, setUndoOk] = useState(true);
  useEffect(() => {if (versionChatId && canWrite) void waitingApi.probeUndo().then(setUndoOk).catch(() => {});}, [versionChatId, canWrite]);
  useEffect(() => {setCodeLine(null); setActionError(null);}, [versionChatId]);
  const afterDecision = () => {void feed.reload(); void vres.reload(); refreshWorkspace?.();};
  const pending = card?.madeUpPending ?? 0;
  const accept = async () => {
    if (!versionChatId || acting) return;
    if (!canWrite) return locked();
    setActing('accept'); setActionError(null); setCodeLine(null);
    try {
      const answer = await previewApi.accept(versionChatId);
      if (answer.kind === 'ok') {
        toast.show('Принято в сайт', 'success'); setAccepted(true); setDone(previous => [...previous, versionChatId]); patch({versionChatId: null}); setView('before'); afterDecision();
        setTimeout(() => mainWin.current?.reload(), 300);
      } else if (answer.kind === 'made-up') setCodeLine({kind: 'made-up', count: pending || 1});
      else if (answer.kind === 'conflict' || answer.kind === 'main-dirty') setCodeLine({kind: answer.kind});
      else setActionError(answer.kind === 'nothing' ? ACCEPT_LINES.nothing : answer.text);
    } catch (failure) {setActionError(isOffline((failure as {code?: string})?.code) ? NO_LINK : writeFailureText(failure));}
    finally {setActing(null);}
  };
  const rejectNow = async () => {
    if (!versionChatId || acting) return;
    const rejected = versionChatId;
    setActing('reject'); setActionError(null);
    try {
      await previewApi.reject(rejected);
      setDone(previous => [...previous, rejected]); patch({versionChatId: null}); setView('before'); afterDecision();
      toast.show('Отклонено', 'info', undoOk && serverHas('previewVersion.reopen') ? {label: 'Отменить', duration: 6000, onPress: () => void (async () => {
        const result = await previewApi.reopen(rejected);
        if (result.ok) {setDone(previous => previous.filter(id => id !== rejected)); patch({versionChatId: rejected}); afterDecision();} else toast.show(result.missing ? 'Вернуть нельзя: обновите Gora на компьютере' : writeFailureText(result.error), 'error');
      })()} : undefined);
    } catch (failure) {setActionError(isOffline((failure as {code?: string})?.code) ? NO_LINK : writeFailureText(failure));}
    finally {setActing(null);}
  };
  const reject = () => {
    if (!canWrite) return locked();
    if (undoOk && serverHas('previewVersion.reopen')) void rejectNow();
    else confirm.ask({title: 'Отклонить версию?', text: 'Правки агента не попадут в проект.', confirm: 'Отклонить версию', danger: true, onConfirm: () => void rejectNow()});
  };
  const sendRework = async (text: string): Promise<boolean> => {
    if (!card) return false;
    const outcome = await waitingApi.rework(card.id, text).catch(failure => ({ok: false as const, text: writeFailureText(failure)}));
    if (outcome.ok) {toast.show('Отправлено агенту', 'info'); afterDecision(); return true;}
    toast.show(outcome.text, 'error'); return false;
  };
  const askConflict = () => {
    if (!card) return;
    void waitingApi.rework(card.id, CONFLICT_ASK).then(outcome => {if (outcome.ok) {toast.show('Отправлено агенту', 'info'); setCodeLine(null);} else toast.show(outcome.text, 'error');});
  };
  const restore = async () => {
    if (!versionChatId) return;
    const result = await previewApi.reopen(versionChatId);
    if (result.ok) afterDecision(); else toast.show(result.missing ? 'Вернуть нельзя: обновите Gora на компьютере' : writeFailureText(result.error), 'error');
  };

  // ---- the height of the window is frozen while the keyboard is up
  const room = useRef(0), [frozen, setFrozen] = useState<number | null>(null);
  const measure = (event: LayoutChangeEvent) => {if (!typing) room.current = event.nativeEvent.layout.height;};
  useEffect(() => {setFrozen(typing && room.current > 0 ? room.current : null);}, [typing]);

  const line = statusLineFor({error: actionError, aiWorking: aiWorking || asked, agentWorking: !!vinfo?.working && copyOn, behind: copyOn ? vinfo?.behind : 0});
  const large = PixelRatio.getFontScale() >= 1.3;
  if (!readable) return <NoAccess info={main.forbidden} area="projects" section="Превью" onRecheck={async () => {await recheckAccess();}}/>;
  const fullscreen = () => {
    if (!proxy.base || !site.port) return;
    onChrome?.(true); setEditing(false); setFull(true); wakePill.current?.();
  };
  const clearData = () => confirm.ask({title: 'Очистить данные сайта?', text: 'Выйдете из сайта: кэш, cookie и локальные данные превью будут стёрты.', confirm: 'Очистить', danger: true, onConfirm: () => void (async () => {
    try {win()?.clearCache(); await bridge.previewClearData(); toast.show('Данные сайта очищены', 'info'); setTimeout(reload, 200);}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
  })()});
  const hasPage = !!proxy.base && site.port !== null;
  // «Было» with no live main site: why, what to do, and the picture from before the changes (never an empty window)
  const problem = copyOn ? beforeProblem(main.kind) : null;
  const beforeFallback = problem && !(proxy.error && !proxy.base) ? <BeforeShot problem={problem} status={main.status} card={card} canWrite={canWrite} busy={busyStart && showing === 'main'} onStart={trust => void start(trust)} onLog={() => setRunOpen(true)} onRetry={() => void main.reload()}/> : null;
  /** B08 «Снимок»: a picture of the window as it is now goes into the composer of «Чат» and the chat shows. */
  const snapshot = async () => {
    try {
      const picked = await bridge.previewSnapshot();
      setChatHandoff(chatId, {text: '', picked: [picked]});
      go('chat');
    } catch {toast.show('Не удалось сделать снимок', 'error');}
  };

  return <View style={ui.grow} onTouchStart={full ? () => wakePill.current?.() : undefined}>
    {full ? null : <AddressBar chip={site.chip} editing={editing} draft={draft} path={page.path} loading={page.loading && hasPage} size={memo.size} canUse={hasPage} recent={recent}
      onChip={() => {onChrome?.(true); setRunOpen(true);}} onEdit={() => {onChrome?.(true); if (!hasPage) return; setDraft(shownPath(page.path)); setAddressError(''); setEditing(true);}} onDraft={value => {setDraft(value); setAddressError('');}}
      onCancel={() => {setEditing(false); setAddressError('');}}
      onSubmit={() => {const parsed = parseAddress(draft, proxy.base, site.port ?? 0); if (!parsed.ok) {setAddressError(parsed.text); return;} setEditing(false); setAddressError(''); loadPath(parsed.path);}}
      onRefresh={reload} onSize={() => setSizeMenu(true)} onMore={() => setMenu(true)} onTouch={() => onChrome?.(true)} error={addressError}/>}
    {line && !full ? <View accessibilityLiveRegion="polite" style={s.statusLine}><Text numberOfLines={2} style={[s.statusText, actionError ? {color: palette.danger} : null]}>{line}</Text></View> : null}
    <View style={[s.stage, frozen !== null && {flex: 0, height: frozen}]} onLayout={measure}>
      <Stage visible={showing === 'main'} name="main" site={main} base={proxy.base} proxyError={proxy.error} onRetryProxy={proxy.retry} memo={memo} path={memo.path} winRef={mainWin} canWrite={canWrite} busy={busyStart && showing === 'main'}
        onStart={start} onAskAi={() => void askAi()} onLog={() => setRunOpen(true)} onState={onState('main')} onExternal={external} onSockets={count => {sockets.current.main = count;}} onScroll={scrolled('main')} label="Основной сайт"
        override={beforeFallback}/>
      {copyOn ? <Stage visible={showing === 'copy'} name="copy" site={copy} base={proxy.base} proxyError={proxy.error} onRetryProxy={proxy.retry} memo={memo} path={memo.path} winRef={copyWin} canWrite={canWrite} busy={busyStart && showing === 'copy'}
        onStart={start} onAskAi={() => void askAi()} onLog={() => setRunOpen(true)} onState={onState('copy')} onExternal={external} onSockets={count => {sockets.current.copy = count;}} onScroll={scrolled('copy')} label="Версия задачи"/> : null}
    </View>
    {full || typing ? null : versionChatId || accepted || copies.length > 1 ? <DecisionBar info={vinfo} canWrite={canWrite} acting={acting} pending={pending} codeLine={codeLine} accepted={accepted} large={large} agentWorking={!!vinfo?.working}
      showToggle={copyOn && !!vinfo} view={view} onView={switchView} picker={copies.length > 1 ? <Pressable accessibilityRole="button" hitSlop={{top: 4, bottom: 4}} accessibilityLabel={`Копия: ${copyOn && card ? cleanName(card.chatName) : 'выбрать'}`} onPress={() => setCopyMenu(true)} style={s.copyChip}>
        <Text numberOfLines={1} style={s.copyName}>{copyOn && card ? cleanName(card.chatName) : `Версии задач: ${copies.length}`}</Text><Icon name="chevron-down" size={14} color={palette.muted}/>
      </Pressable> : undefined}
      onAccept={() => void accept()} onReject={reject} onRework={() => canWrite ? setRework(true) : locked()} onRestore={() => void restore()} onCommit={() => go('changes')} onOpenResults={() => openResults?.()} onAskConflict={askConflict}/> : null}
    {full ? <FullscreenPill onClose={leaveFull} bind={bindPill}/> : null}
    <RunSheet visible={runOpen} onClose={() => setRunOpen(false)} site={site} ports={main.ports} chatId={showing === 'copy' ? versionChatId : null} scope={scope} canWrite={canWrite} onPick={choosePort} onAskAi={() => {setAsked(true);}} onChanged={() => {void main.reload(); refreshWorkspace?.();}}/>
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title="Превью" actions={[
      {label: 'Обновить без кэша', icon: 'rotate-ccw', disabled: !hasPage, detail: hasPage ? undefined : 'Сайт ещё не открыт', onPress: () => {win()?.clearCache(); setTimeout(reload, 50);}},
      {label: 'Снимок', icon: 'camera', disabled: !hasPage, detail: hasPage ? undefined : 'Сайт ещё не открыт', onPress: () => void snapshot()},
      {label: 'Очистить данные сайта', icon: 'trash', disabled: !hasPage, detail: hasPage ? undefined : 'Сайт ещё не открыт', onPress: clearData},
      {label: 'На весь экран', icon: 'maximize', disabled: !hasPage, detail: hasPage ? undefined : 'Сайт ещё не открыт', onPress: fullscreen},
    ]}/>
    <ActionSheet visible={sizeMenu} onClose={() => setSizeMenu(false)} title="Размер окна" actions={[
      ...SIZE_ORDER.map(size => ({id: size, label: SIZE_NAMES[size], icon: SIZE_ICONS[size], selected: memo.size === size, onPress: () => patch({size, landscape: size === 'laptop' ? false : memo.landscape})})),
      {label: 'Повернуть', icon: 'rotate-ccw' as const, selected: memo.landscape, disabled: !canRotate(memo.size), detail: canRotate(memo.size) ? undefined : 'Для ноутбука не нужно', onPress: () => patch({landscape: !memo.landscape})},
    ]}/>
    <ActionSheet visible={copyMenu} onClose={() => setCopyMenu(false)} title="Версия задачи" wrap actions={copies.map(item => ({id: item.chatId, label: cleanName(item.chatName), detail: `+${item.added ?? 0} −${item.removed ?? 0}`, selected: item.chatId === versionChatId, onPress: () => {patch({versionChatId: item.chatId}); setView('after');}}))}/>
    <ReworkSheet visible={rework} onClose={() => setRework(false)} onSend={sendRework}/>
    {confirm.sheet}
  </View>;
}

/* ───────────── the address bar ───────────── */
function AddressBar({chip, editing, draft, path, loading, size, canUse, recent, error, onChip, onEdit, onDraft, onCancel, onSubmit, onRefresh, onSize, onMore, onTouch}: {
  chip: Site['chip']; editing: boolean; draft: string; path: string; loading: boolean; size: WindowSize; canUse: boolean; recent: boolean; error: string;
  onChip: () => void; onEdit: () => void; onDraft: (value: string) => void; onCancel: () => void; onSubmit: () => void; onRefresh: () => void; onSize: () => void; onMore: () => void; onTouch: () => void;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (loading) {progress.setValue(0.08); tween(progress, 0.85, 'reveal', {kind: 'transform'}).start();}
    else tween(progress, 0, 'fade', {kind: 'opacity'}).start();
  }, [loading, progress]);
  const color = chip.tone === 'ok' ? palette.success : chip.tone === 'error' ? palette.danger : chip.tone === 'busy' ? palette.accent : palette.subtle;
  const word = recent ? 'Обновлено' : chip.text;
  return <View onTouchStart={onTouch}>
    <View style={s.address}>
      <Pressable accessibilityRole="button" hitSlop={{top: 2, bottom: 2}} accessibilityLabel={`Состояние сайта: ${recent ? 'обновлено' : chip.port ? `порт ${chip.port}` : 'не запущен'}`} onPress={onChip} style={s.chipHit}>
        <View style={s.chip}>
          {chip.tone === 'busy' ? <WorkingDot size={8} color={color}/> : <View style={[s.dot, {backgroundColor: color}]}/>}
          <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={s.chipText}>{word}</Text>
        </View>
      </Pressable>
      <View style={s.field}>
        <Animated.View pointerEvents="none" style={[s.load, {opacity: progress.interpolate({inputRange: [0, 0.08, 1], outputRange: [0, 1, 1]}), transform: [{scaleX: progress}]}]}/>
        {editing
          ? <TextInput accessibilityLabel="Адрес страницы" value={draft} onChangeText={onDraft} autoFocus autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go" onSubmitEditing={onSubmit} onBlur={onCancel} selectTextOnFocus
              selectionColor={palette.accent} style={s.input}/>
          : <Pressable accessibilityRole="button" accessibilityLabel={`Адрес страницы: ${shownPath(path)}`} accessibilityState={{disabled: !canUse}} disabled={!canUse} onPress={onEdit} style={s.pathHit}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={[s.path, !canUse && {color: palette.subtle}]}>{canUse ? shownPath(path) : '—'}</Text>
            </Pressable>}
      </View>
      <IconButton name="refresh" label="Обновить" size={36} disabled={!canUse} onPress={onRefresh}/>
      <IconButton name={SIZE_ICONS[size]} label={`Размер окна: ${SIZE_NAMES[size]}`} size={36} onPress={onSize}/>
      <IconButton name="more" label="Ещё" size={36} onPress={onMore}/>
    </View>
    {error ? <Text accessibilityLiveRegion="polite" style={s.addressError}>{error}</Text> : null}
  </View>;
}

/* ───────────── one site: its window or the state that stands in its place ───────────── */
function Stage({visible, name, site, base, proxyError, onRetryProxy, memo, path, winRef, canWrite, busy, onStart, onAskAi, onLog, onState, onExternal, onSockets, onScroll, label, override}: {
  visible: boolean; name: string; site: Site; base: string | null; proxyError: string | null; onRetryProxy: () => void; memo: PreviewMemory; path: string; winRef: React.RefObject<SiteWebHandle | null>; canWrite: boolean; busy: boolean;
  onStart: (trust: boolean) => Promise<void>; onAskAi: () => void; onLog: () => void; onState: (state: SiteState) => void; onExternal: (url: string) => void; onSockets: (open: number) => void; onScroll: (direction: 'up' | 'down') => void; label: string; override?: React.ReactNode;
}) {
  const fade = useRef(new Animated.Value(visible ? 1 : 0)).current;
  useEffect(() => {if (isReduced()) fade.setValue(visible ? 1 : 0); else tween(fade, visible ? 1 : 0, 'state', {kind: 'opacity'}).start();}, [visible, fade]);
  let body: React.ReactNode;
  if (proxyError && !base) body = <StateView icon="alert" title="Превью недоступно" detail={proxyError === 'LOCKED' ? 'Приложение заблокировано.' : proxyError === 'TUNNEL_CLOSED' ? 'Нет связи с сервером.' : 'Не удалось подготовить показ сайта.'} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={onRetryProxy}/>}/>;
  else if (override) body = override;
  else if (site.kind === 'ready' && base && site.port) body = <PreviewWindow ref={winRef} base={base} port={site.port} path={path} size={memo.size} landscape={memo.landscape} onState={onState} onExternal={onExternal} onSockets={onSockets} onScroll={onScroll} onLog={onLog}/>;
  else if (site.kind === 'ready') body = <StateView icon="globe" title="Открываю сайт" loading/>;
  else if (site.kind === 'loading') body = <View accessibilityLabel="Загрузка" style={s.loading}>{[0, 1, 2, 3].map(index => <View key={index} style={[s.bar, {width: `${100 - index * 14}%`}]}/>)}</View>;
  else if (site.kind === 'error') body = <StateView icon="alert" title="Не удалось открыть превью" detail={isOffline(site.statusCode) ? SOCKET_LOST : undefined} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void site.reload()}/>}/>;
  else if (site.kind === 'nosite') body = <StateView icon="globe" title={NO_SITE.title} detail={nothingLine(site.status)} action={canWrite ? <Button title={NO_SITE.action} variant="secondary" onPress={onAskAi}/> : <LockedNote text={READ_ONLY}/>}/>;
  else if (site.kind === 'starting') body = <StateView icon="globe" title="Запускаю сайт" detail={currentStepText(site.status)} loading action={<Button title="Подробнее" variant="ghost" onPress={onLog}/>}/>;
  else if (site.kind === 'failed') body = <StateView icon="alert" title="Не удалось запустить сайт" detail={failureLine(site.status)} action={<View style={s.actions}>
    {canWrite ? <Button title="Попросить ИИ" disabled={site.status?.aiAvailable === false} onPress={onAskAi}/> : <LockedNote text={READ_ONLY}/>}<Button title="Журнал" variant="secondary" onPress={onLog}/></View>}/>;
  else {
    const untrusted = !!site.status && !site.status.trusted;
    body = <StateView icon="globe" title={NOT_STARTED.title} detail={canWrite || !site.denied ? (untrusted ? TRUST_LINE : stoppedLine(site.status)) : undefined}
      action={canWrite ? <Button title={untrusted ? 'Доверять и запустить' : 'Запустить'} loading={busy} onPress={() => void onStart(untrusted)}/> : <LockedNote text={READ_ONLY}/>}/>;
  }
  return <Animated.View accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'} pointerEvents={visible ? 'auto' : 'none'} testID={`stage-${name}`} accessibilityLabel={label}
    style={[s.layer, {opacity: fade}, !visible && s.layerHidden]}>{body}</Animated.View>;
}

const s = StyleSheet.create({
  address: {flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 40, paddingLeft: 8, paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  chipHit: {minHeight: 40, justifyContent: 'center', maxWidth: 104, marginRight: 4},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 6, height: 28, paddingHorizontal: 9, borderRadius: 14, backgroundColor: palette.surfaceAlt}, dot: {width: 8, height: 8, borderRadius: 4}, chipText: {flexShrink: 1, fontSize: 13, fontWeight: '600', color: palette.ink, fontVariant: ['tabular-nums']},
  field: {flex: 1, minWidth: 80, minHeight: 32, justifyContent: 'center', backgroundColor: palette.surfaceAlt, borderRadius: 8, overflow: 'hidden', marginRight: 2},
  load: {position: 'absolute', top: 0, left: 0, right: 0, height: 2, backgroundColor: palette.accent, transformOrigin: 'left center'},
  pathHit: {minHeight: 32, justifyContent: 'center', paddingHorizontal: 10}, path: {fontSize: 14, color: palette.ink}, input: {minHeight: 32, paddingHorizontal: 10, paddingVertical: 0, fontSize: 14, color: palette.ink},
  addressError: {fontSize: 13, color: palette.danger, paddingHorizontal: 16, paddingVertical: 4},
  statusLine: {minHeight: 28, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, statusText: {fontSize: 13, lineHeight: 17, color: palette.muted},
  copyChip: {minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, copyName: {flexShrink: 1, fontSize: 13.5, color: palette.ink},
  stage: {flex: 1, backgroundColor: palette.sunken, overflow: 'hidden'}, layer: {...StyleSheet.absoluteFill, backgroundColor: palette.bg}, layerHidden: {zIndex: -1},
  loading: {flex: 1, gap: 12, padding: 16, backgroundColor: palette.sunken}, bar: {gap: 6, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center'},
});
