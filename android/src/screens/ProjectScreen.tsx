import React, {useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, Pressable, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../api';
import {Native, call, errorText, failureText, rpcPath} from '../native';
import {useNav, useScreenActive} from '../nav';
import {useTabs, type ProjectSegment} from '../tabs';
import {amount, spring, tween, Roll} from '../motion';
import {Button, Icon, IconButton, ActionSheet, NoAccess, Notice, StateView, ui, useConfirm, useToast, type SheetAction} from '../ui';
import {palette} from '../theme';
import {plural} from '../format';
import {useKeyboardVisible} from '../keyboard';
import {Segments, type SegmentItem} from '../components/Segments';
import {PressableText} from '../components/PressableText';
import {StatusDot} from '../components/Rows';
import {ProjectGlyph} from '../components/ProjectGlyph';
import {ChatSkeleton} from '../components/Skeleton';
import {recheckAccess, useDeviceAccess} from '../gora/device-access';
import {OFFLINE_CODES} from '../gora/contracts/errors';
import {peekProjectIntent, takeProjectIntent} from '../gora/project-intent';
import {useBackLayer} from '../gora/back';
import {PreviewFullscreenContext} from '../gora/preview-fullscreen';
import {taskActions} from '../gora/task-actions';
import {openLinkedPage} from '../gora/page-links';
import {backgroundChatIds, useBackgroundRuns} from '../gora/project-background';
import {setChatHandoff} from '../gora/chat-handoff';
import {SEGMENT_DEFS, segmentDots, segmentLabel, useProjectWorkspace, visibleSegments} from '../gora/project-workspace';
import {questionBanner, taskGroups} from '../gora/attention';
import {refreshProjects, type ProjectTask} from '../gora/projects';
import {useProjectTasks} from '../gora/project-tasks';
import {writeFailureText} from '../gora/write-error';
import type {BackgroundRun, ProjectRow} from '../gora/contracts';
import {Conversation} from './chat/Conversation';
import {TaskChatScreen} from './chat/ChatScreens';
import {TasksPane, useQueueInfo} from './project/TasksPane';
import {BackgroundSheet} from './project/BackgroundSheet';
import {DetailsPane, useMcpState, type PlanRow} from './project/DetailsPane';
import {McpSheet} from './project/McpSheet';
import {ResultsScreen} from './project/ResultsScreen';
import {PlanScreen} from './project/PlanScreen';
import {GoalScreen} from './project/GoalScreen';
import {ProjectSettings} from './project/ProjectSettings';
import {ChatMenuActions} from './project/chat-menu';
import {useProjectManage} from './project/ProjectManage';
import {pinKey, usePins} from '../gora/pins';
import {availablePanes, projectPage, projectPane} from './project/pages';
import {useWaitingList} from './WaitingScreen';
import {WaitingShare} from '../gora/waiting-share';
import type {WaitingResult} from '../gora/waiting';

/** «2 работают · 1 ждёт тебя»: the numbers roll (the only place in the project that does), a quiet project says so. */
export function ProjectSubtitle({working, waiting}: {working: number; waiting: number}) {
  if (!working && !waiting) return <Text numberOfLines={1} style={s.subtitle}>Агенты не заняты</Text>;
  const label = [working ? `${working} ${plural(working, 'работает', 'работают', 'работают')}` : '', waiting ? `${waiting} ${plural(waiting, 'ждёт', 'ждут', 'ждут')} тебя` : ''].filter(Boolean).join(' · ');
  return <View accessible accessibilityLabel={label} style={s.subRow}>
    {working ? <><Roll value={working} style={s.subtitle}/><Text style={s.subtitle}> {plural(working, 'работает', 'работают', 'работают')}</Text></> : null}
    {working && waiting ? <Text style={s.subtitle}> · </Text> : null}
    {waiting ? <><Roll value={waiting} style={s.subtitle}/><Text style={s.subtitle}> {plural(waiting, 'ждёт', 'ждут', 'ждут')} тебя</Text></> : null}
  </View>;
}

/**
 * A project (B01): the header (name, who works and who waits, the one «…» menu), the row of segments (Чат · Задачи · Превью · Изменения ·
 * Проект; a glyph each, the word only on the active one, a dot where something waits) and the segment. «Чат» stays mounted, the others mount on
 * their first opening and live while the project is open. A project without a folder shows no Превью, Изменения, Файлы or Терминал; a pane
 * that is not built yet is not on the screen (`project/pages.ts`). Back goes segment → Чат → out of the project.
 */
export function ProjectScreen({projectId, name}: {projectId: string; name: string}) {
  const nav = useNav(), tabs = useTabs(), toast = useToast(), active = useScreenActive(), access = useDeviceAccess(), confirm = useConfirm(), typing = useKeyboardVisible();
  const manage = useProjectManage(), pinned = usePins();
  const {chat, error, ensure, tasks} = useProjectTasks(projectId, active && access.canRead('projects'));
  const list = useMemo(() => tasks.data ?? [], [tasks.data]);
  const groups = useMemo(() => taskGroups(list), [list]);
  const banner = questionBanner(list);
  const projects = useResource<ProjectRow[]>(rpcPath('projects.list', {}), {active, topics: ['projects'], cache: false});
  const row = projects.data?.find(item => item.id === projectId);
  const workspace = useProjectWorkspace(projectId, row ? row.path ?? '' : undefined, active);
  const panes = availablePanes();
  const segments = visibleSegments(workspace, panes);
  const [asked] = useState(() => takeProjectIntent(projectId)), [previewIntent, setPreviewIntent] = useState<{port?: number; versionChatId?: string} | undefined>(() => asked && (asked.port || asked.versionChatId) ? {port: asked.port, versionChatId: asked.versionChatId} : undefined);
  const [segment, setSegment] = useState<ProjectSegment>(() => asked?.segment ?? (asked?.port || asked?.versionChatId ? 'preview' : asked?.page ? 'project' : 'chat'));
  const [pageAsk, setPageAsk] = useState<{page: 'results' | 'plan' | 'settings'; chatId?: string; subChatId?: string} | null>(() => asked?.page ? {page: asked.page, chatId: asked.chatId, subChatId: asked.subChatId} : null);
  const [visited, setVisited] = useState<Set<ProjectSegment>>(() => new Set(['chat', segment]));
  const [source, setSource] = useState<ProjectSegment | null>(null), [topSignal, setTopSignal] = useState(0);
  const [menu, setMenu] = useState(false), [engine, setEngine] = useState(''), [chatActions, setChatActions] = useState<SheetAction[]>([]);
  const [bg, setBg] = useState<BackgroundRun | null>(null), [mcpOpen, setMcpOpen] = useState(false);
  const reopenMcp = useRef(false);
  const shown: ProjectSegment = segments.includes(segment) ? segment : 'chat';
  const select = useCallback((id: ProjectSegment) => {
    if (id === shown) {if (id === 'tasks' || id === 'changes') setTopSignal(value => value + 1); return;}
    setSource(null); setSegment(id); setVisited(previous => previous.has(id) ? previous : new Set([...previous, id]));
  }, [shown]);
  /** Goes to another segment by a link (not by tapping its glyph): Back returns to this one with one press. */
  const link = useCallback((id: ProjectSegment) => {
    if (id === shown) return;
    setSource(shown); setSegment(id); setVisited(previous => previous.has(id) ? previous : new Set([...previous, id]));
  }, [shown]);
  useBackLayer('segment', () => {
    if (source && source !== shown && segments.includes(source)) {select(source); return true;}
    select('chat'); return true;
  }, active && shown !== 'chat');
  useEffect(() => {if (active && reopenMcp.current) {reopenMcp.current = false; setMcpOpen(true);}}, [active]);
  // A project that was raised in the stack (not mounted anew) takes the segment a link asked for.
  useEffect(() => {
    if (!active || !(peekProjectIntent(projectId)?.segment || peekProjectIntent(projectId)?.page)) return;
    const taken = takeProjectIntent(projectId), wanted = taken?.segment ?? (taken?.port || taken?.versionChatId ? 'preview' as const : undefined);
    if (taken && (taken.port || taken.versionChatId)) setPreviewIntent({port: taken.port, versionChatId: taken.versionChatId});
    if (taken?.page) setPageAsk({page: taken.page, chatId: taken.chatId, subChatId: taken.subChatId});
    if (wanted && segments.includes(wanted) && wanted !== shown) select(wanted);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // What waits for the owner, for the dots: the shared decisions list of the app, else one of our own (a role without projects reads nothing).
  const shared = useContext(WaitingShare), readable = access.canRead('projects'), own = useWaitingList(!shared && active && readable), decisions = shared ?? own;
  const versionsWaiting = useMemo(() => (decisions.data?.items ?? []).filter((item): item is WaitingResult => item.kind === 'result' && item.projectId === projectId).length, [decisions.data, projectId]);
  const dots = segmentDots({waitingTasks: groups.waiting.length, versionsWaiting, uncommitted: workspace.uncommitted, working: groups.working.length});
  const counts = {waitingTasks: groups.waiting.length, versionsWaiting, uncommitted: workspace.uncommitted};
  const items: SegmentItem<ProjectSegment>[] = segments.map(id => ({id, icon: SEGMENT_DEFS[id].icon, label: SEGMENT_DEFS[id].label, badge: dots[id], accessibilityLabel: segmentLabel(id, counts)}));

  // B05: while the site scrolls down the header and the segment row fold away (the window gets their height), up brings them back.
  const [fullscreen, setFullscreen] = useState(false);
  const [chrome, setChrome] = useState(true), [chromeHeight, setChromeHeight] = useState(0), fold = useRef(new Animated.Value(1)).current;
  const folded = !chrome && shown === 'preview' && !typing;
  const wasFolded = useRef(false);
  useEffect(() => {if (wasFolded.current === folded) return; wasFolded.current = folded; spring(fold, folded ? 0 : 1, 'smooth', {native: false}).start();}, [folded, fold]);
  // The dot of «Изменения» must not wait for the pane to be opened: re-read the folder when the last agent finishes and every 20 s while another segment shows.
  const workingNow = groups.working.length, wasWorking = useRef(workingNow), refreshFolder = workspace.refresh;
  useEffect(() => {const before = wasWorking.current; wasWorking.current = workingNow; if (before > 0 && workingNow === 0) refreshFolder();}, [workingNow, refreshFolder]);
  useEffect(() => {
    if (!active || shown === 'changes' || !workspace.hasFolder) return;
    const timer = setInterval(refreshFolder, 20000);
    return () => clearInterval(timer);
  }, [active, shown, workspace.hasFolder, refreshFolder]);
  const canAct = access.canWrite('projects');
  const bgIds = useMemo(() => backgroundChatIds(chat?.chatId, list), [chat?.chatId, list]);
  const bgRuns = useBackgroundRuns(bgIds, active && visited.has('tasks') && shown === 'tasks' && readable, groups.working.length > 0 || (bg?.status === 'running'));
  const queue = useQueueInfo(groups.working, active && shown === 'tasks');
  const mcp = useMcpState(projectId, active && readable && (visited.has('project') || mcpOpen));
  const currentBg = bg ? (bgRuns.data ?? []).find(run => run.runId === bg.runId) ?? null : null;

  const openTask = useCallback((task: ProjectTask) => nav.push(<TaskChatScreen task={task} project={name} fromProject/>), [nav, name]);
  // A page asked for by a link (push, plan card, long press in Чаты) is pushed once the project is ready; «Проект» is where Back returns.
  useEffect(() => {
    if (!pageAsk || !chat || !active) return;
    const want = pageAsk; setPageAsk(null);
    if (shown !== 'project') link('project');
    if (want.page === 'results') nav.push(<ResultsScreen projectId={projectId} name={name}/>);
    else if (want.page === 'settings') nav.push(<ProjectSettings projectId={projectId} name={name} chatId={chat.chatId} engine={engine} tasksCount={list.length}/>);
    else if (want.chatId && want.subChatId) nav.push(<PlanScreen projectId={projectId} name={name} chatId={want.chatId} subChatId={want.subChatId} onBuilt={() => select('chat')}/>);
  }, [pageAsk, chat, active]); // eslint-disable-line react-hooks/exhaustive-deps
  const reloadTasks = useCallback(() => {void tasks.reload(); void bgRuns.reload(); workspace.refresh();}, [tasks, bgRuns, workspace]);
  const refresh = useCallback(async () => {
    await tasks.reload(); await bgRuns.reload(); workspace.refresh();
    if (tasks.error && OFFLINE_CODES.includes(tasks.code ?? '')) toast.show('Нет связи', 'error');
  }, [tasks, bgRuns, workspace, toast]);
  async function cancelAll() {
    if (!chat) return;
    try {const result = await call<{cancelled: number}>('projectOrchestrator.cancelAll', {chatId: chat.chatId}, true); toast.show(result?.cancelled ? `Остановлено задач: ${result.cancelled}` : 'Активных задач нет'); void tasks.reload(); refreshProjects();}
    catch (failure) {toast.show(writeFailureText(failure) || failureText(failure), 'error');}
  }
  const resolveBanner = async (task: ProjectTask) => {
    try {await taskActions.resolve(task); toast.show('Отмечено решённым'); void tasks.reload();}
    catch (failure) {toast.show(errorText(failure), 'error');}
  };

  // A page of the folder (Файлы, a file) hands a line to the chat: the pages above the project close and «Чат» shows, the composer takes the line.
  const navRef = useRef(nav), pagesBase = useRef<number | null>(null);
  navRef.current = nav;
  const askChat = useCallback((text: string, send?: boolean) => {
    if (!chat) return;
    setChatHandoff(chat.chatId, {text, send});
    if (pagesBase.current !== null) for (let left = navRef.current.depth - pagesBase.current; left > 0; left--) navRef.current.pop();
    link('chat');
  }, [chat, link]);
  const page = (id: 'files' | 'terminal') => {
    const Page = projectPage(id);
    if (Page && chat && row) {pagesBase.current = nav.depth; nav.push(<Page projectId={projectId} name={name} path={row.path} chatId={chat.chatId} ask={askChat}/>);}
  };
  const openMcpLink = (kind: 'mcp-list' | 'mcp-server' | 'mcp-login', server?: {engine: string; origin: string; name: string}) => {
    reopenMcp.current = true; setMcpOpen(false);
    if (!openLinkedPage(kind, nav.push, {projectId, projectName: name, projectPath: row?.path ?? undefined, server})) tabs.openProfile();
  };

  const header = <View style={s.head}>
    <IconButton name="close" label="Закрыть проект" onPress={nav.pop}/>
    <Pressable accessibilityRole="header" accessibilityLabel={name} onLongPress={() => {void Native.copyText(name); toast.show('Название скопировано', 'info');}} style={[ui.grow, s.titleRow]}>
      <ProjectGlyph seed={projectId} size={32}/>
      <View style={ui.grow}>
        <Text numberOfLines={1} style={s.title}>{row?.name?.trim() || name}</Text>
        <ProjectSubtitle working={groups.working.length} waiting={groups.waiting.length}/>
      </View>
    </Pressable>
    <IconButton name="more" label="Действия проекта" onPress={() => setMenu(true)}/>
  </View>;
  if (!readable || projects.forbidden) return <View style={ui.screen}>{header}<NoAccess info={projects.forbidden ?? null} area="projects" section="Проект" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); await projects.reload();}}/></View>;
  // The chat tab opens its conversation once, at the project's sub-chat: a chat the list primed without that id (`{chatId, subChatId: null}`) opened the
  // conversation by chat id first and again when `ensure` named the sub-chat (D4, 2026-12-02: the first open was always replaced). Wait for the id instead.
  if (!chat?.subChatId) return <View style={ui.screen}>{header}
    {error ? <StateView icon="alert" title="Не удалось открыть проект" detail={error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={() => void ensure(true)}/>}/> : <ChatSkeleton full/>}
  </View>;
  const running = groups.working.length;
  const folderGone = workspace.known && !workspace.hasFolder && !!row;
  const Preview = projectPane('preview'), Changes = projectPane('changes');
  const paneProps = {projectId, name, path: row?.path ?? '', chatId: chat.chatId, subChatId: chat.subChatId, go: link, onChrome: setChrome, refreshWorkspace: workspace.refresh, openResults: () => nav.push(<ResultsScreen projectId={projectId} name={name}/>), intent: previewIntent};
  return <ChatMenuActions.Provider value={setChatActions}><PreviewFullscreenContext.Provider value={setFullscreen}><View style={ui.screen}>
    <Animated.View style={[s.chrome, fullscreen && shown === 'preview' && s.hidden, chromeHeight > 0 && {height: fold.interpolate({inputRange: [0, 1], outputRange: [0, chromeHeight]}), opacity: fold}]} pointerEvents={folded ? 'none' : 'auto'}>
      <Animated.View onLayout={event => {const height = Math.round(event.nativeEvent.layout.height); if (height > 0 && Math.abs(height - chromeHeight) > 1 && chrome) setChromeHeight(height);}} style={chromeHeight > 0 ? [s.chromeInner, {transform: [{translateY: fold.interpolate({inputRange: [0, 1], outputRange: [-chromeHeight, 0]})}]}] : undefined}>
        {header}
        {folderGone ? <View style={s.notice}><Notice tone="warning" text="Папки проекта нет на сервере" action={<PressableText label="Настройки проекта" onPress={() => nav.push(<ProjectSettings projectId={projectId} name={name} chatId={chat.chatId} engine={engine} tasksCount={list.length} />)}/>}/></View> : null}
        {typing && shown === 'chat' ? null : <View style={s.segs}><Segments items={items} value={shown} onChange={select}/></View>}
      </Animated.View>
    </Animated.View>
    <SegmentBody visible={shown === 'chat'}>
      <Conversation bare target={{kind: 'chat', chatId: chat.chatId, subChatId: chat.subChatId}} title={name} watchRuns modelFit="tasks" onModelText={setEngine}
        empty={{title: 'Чат проекта', text: 'Опишите задачу — ассистент проекта разобьёт её на задачи и раздаст агентам.'}}
        above={banner ? <View style={s.banner}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Агент ждёт ответа: ${banner.task.title || 'Задача'}`} onPress={() => openTask(banner.task)} style={({pressed}) => [s.bannerMain, pressed && {opacity: .7}]}>
            <StatusDot kind="waiting"/>
            <Text numberOfLines={1} style={s.bannerText}>Агент ждёт ответа: {banner.task.title || 'Задача'}{banner.more ? ` · ещё ${banner.more}` : ''}</Text>
          </Pressable>
          {canAct ? <PressableText label="Решено" accessibilityLabel="Отметить решённым" onPress={() => void resolveBanner(banner.task)}/> : null}
          <Icon name="chevron-right" size={16} color={palette.muted}/>
        </View> : undefined}/>
    </SegmentBody>
    {visited.has('tasks') ? <SegmentBody visible={shown === 'tasks'}>
      <TasksPane projectId={projectId} groups={groups} background={bgRuns.data ?? []} queue={queue} loading={!tasks.data && !tasks.error} error={tasks.error} refreshing={tasks.refreshing} onReload={() => void refresh()}
        onOpen={openTask} onOpenBackground={setBg} onChanged={reloadTasks} onOpenChat={() => select('chat')} canAct={canAct} topSignal={topSignal}/>
    </SegmentBody> : null}
    {Preview && visited.has('preview') && segments.includes('preview') ? <SegmentBody visible={shown === 'preview'}><Preview {...paneProps} active={active && shown === 'preview'}/></SegmentBody> : null}
    {Changes && visited.has('changes') && segments.includes('changes') ? <SegmentBody visible={shown === 'changes'}><Changes {...paneProps} active={active && shown === 'changes'} topSignal={topSignal}/></SegmentBody> : null}
    {visited.has('project') ? <SegmentBody visible={shown === 'project'}>
      <DetailsPane projectId={projectId} active={active && shown === 'project'} versionsWaiting={versionsWaiting} subChatIds={[chat.subChatId, ...list.filter(task => task.taskSubChatId && task.status !== 'done').map(task => task.taskSubChatId!)].filter((id): id is string => !!id).slice(0, 12)}
        tasksVersion={list.length + ':' + groups.waiting.length} hasFolder={workspace.hasFolder} uncommitted={workspace.uncommitted} engine={engine} mcp={mcp.mcp}
        onResults={() => nav.push(<ResultsScreen projectId={projectId} name={name}/>)}
        onPlan={(plan: PlanRow) => nav.push(<PlanScreen projectId={projectId} name={name} chatId={plan.chatId} subChatId={plan.subChatId} onBuilt={() => select('chat')}/>)}
        onGoal={() => nav.push(<GoalScreen projectId={projectId} name={name} tasks={list} onOpenChat={() => select('chat')}/>)}
        onFiles={() => page('files')} onTerminal={() => page('terminal')} onMcp={() => setMcpOpen(true)}
        onSettings={() => nav.push(<ProjectSettings projectId={projectId} name={name} chatId={chat.chatId} engine={engine} tasksCount={list.length}/>)}/>
    </SegmentBody> : null}
    {confirm.sheet}
    <BackgroundSheet run={bg} current={currentBg} onClose={() => setBg(null)} canAct={access.canWrite('chats')} onChanged={() => {void bgRuns.reload(); void tasks.reload();}}/>
    <McpSheet visible={mcpOpen} onClose={() => setMcpOpen(false)} mcp={mcp.mcp} onRetry={() => void mcp.reload()} canLogin={canAct}
      onOpenServer={server => openMcpLink('mcp-server', server.ref)} onLogin={server => openMcpLink('mcp-login', server.ref)} onAll={() => openMcpLink('mcp-list')}/>
    {manage.sheets}
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title={row?.name?.trim() || name} actions={[
      ...(shown === 'chat' ? chatActions : []),
      ...manage.actions({id: projectId, name: row?.name?.trim() || name}, {
        pinned: pinned.isPinned(pinKey.project(projectId)), onPin: () => pinned.toggle(pinKey.project(projectId)),
        onSettings: () => nav.push(<ProjectSettings projectId={projectId} name={name} chatId={chat.chatId} engine={engine} tasksCount={list.length}/>),
        tasksCount: list.length, onRenamed: () => {void projects.reload();}, onDeleted: nav.pop,
      }),
      {label: running ? `Остановить все задачи (${running})` : 'Остановить все задачи', detail: running ? undefined : 'Сейчас ни одна задача не работает', icon: 'close', danger: true, disabled: !running,
        onPress: () => canAct ? confirm.ask({title: 'Остановить все задачи проекта?', text: 'Агенты прекратят работу; уже сделанное сохранится.', confirm: 'Остановить', danger: true, onConfirm: () => void cancelAll()}) : toast.show('Для этого телефона отключено владельцем', 'error')},
    ]}/>
  </View></PreviewFullscreenContext.Provider></ChatMenuActions.Provider>;
}

/** One segment's place: a pane that is not shown stays mounted (the chat always, the rest once opened) but takes no room and is not read aloud; a switch fades it in with a 6 dp shift. */
function SegmentBody({visible, children}: {visible: boolean; children: React.ReactNode}) {
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current, first = useRef(true);
  useEffect(() => {
    if (first.current) {first.current = false; return;}
    if (!visible) {progress.setValue(0); return;}
    progress.setValue(0); tween(progress, 1, 'fade', {kind: 'opacity'}).start();
  }, [visible, progress]);
  return <Animated.View accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'} style={[s.fill, !visible && s.hidden, visible && {opacity: progress, transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: [amount.riseSmall, 0]})}]}]}>{children}</Animated.View>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, hidden: {display: 'none'}, chrome: {overflow: 'hidden'}, chromeInner: {position: 'absolute', left: 0, right: 0, top: 0},
  head: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 4, paddingRight: 4, minHeight: 48},
  titleRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  title: {fontSize: 16, lineHeight: 20, fontWeight: '600', color: palette.ink},
  subtitle: {fontSize: 13, lineHeight: 16, color: palette.muted}, subRow: {flexDirection: 'row', alignItems: 'center'},
  notice: {paddingHorizontal: 12, paddingBottom: 6},
  segs: {paddingHorizontal: 8, paddingBottom: 4},
  banner: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, marginHorizontal: 12, marginBottom: 4, paddingLeft: 12, paddingRight: 8, borderRadius: 8, backgroundColor: palette.surfaceAlt},
  bannerMain: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44}, bannerText: {flex: 1, fontSize: 14, color: palette.ink},
});
