import React, {useContext, useEffect, useMemo, useState} from 'react';
import {FlatList, PixelRatio, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate, readShared, useResource} from '../api';
import {EnterRow, useArrivals, WorkingDot} from '../motion';
import {Roll} from '../components/Roll';
import {AGENT_PREVIEW, agentChatLine, agentChatRows, agentChatTitle, agentMoreTitle, AGENTS_TITLE, archivedProjectsTitle, conversationLine, filterShown, groupChats, projectTimes, rowSignature, shownAgentRows, startableAgents, type AgentChatRow, type ConversationRow, type ProjectRow} from '../gora/chat-list';
import {startAgentChat, useAgentChats, type AgentInfo} from '../gora/agent-chats';
import {isTimeout} from '../gora/deadline';
import {archiveChats, archivedText, failureLine, restoreChats} from '../gora/chat-actions';
import {useTabs} from '../tabs';
import {AccountContext, call, rpcPath} from '../native';
import {useNav, useScreenActive} from '../nav';
import {useScrollTop} from '../gora/scroll-top';
import {palette} from '../theme';
import {ActionSheet, Button, Icon, IconButton, ui, useToast} from '../ui';
import {RootHeader} from '../components/RootHeader';
import {HairRow, IconMark, SectionLabel} from '../components/Rows';
import {ProjectGlyph} from '../components/ProjectGlyph';
import {ChatScreen, HubScreen} from './chat/ChatScreens';
import {ListSkeleton} from '../components/Skeleton';
import {ErrorState, OfflineState, RefreshFailed, StateView} from '../components/StateView';
import {NoAccess} from '../components/NoAccess';
import {since, toMs, useOverview, refreshProjects, type ProjectOverview} from '../gora/projects';
import {useOrchestratorWork} from '../gora/orchestrator-work';
import {MISSING_PATHS, type CreateDone} from '../gora/new-project';
import {useTaskEvents} from '../gora/task-events';
import {HUB_KEY, useLiveCheck, useLiveChats} from '../gora/live-chats';
import {OFFLINE_CODES} from '../gora/contracts/errors';
import {useDeviceAccess} from '../gora/device-access';
import {useBackLayer} from '../gora/back';
import {useHideBar} from '../gora/bar-hide';
import {pinKey, usePins} from '../gora/pins';
import {useProjectManage} from './project/ProjectManage';
import {ArchivedProjectsScreen} from './chats/ArchivedProjects';
import {useFreshEmpty} from '../gora/fresh-chats';
import {useOffline} from '../gora/offline';
import {WaitingShare} from '../gora/waiting-share';
import {writeFailureText} from '../gora/write-error';
import {CreateSheet, type CreateSegment} from './chats/CreateSheet';
import {ArchiveScreen} from './chats/ArchiveScreen';
import {ChangeFlash, CheckSlot, SelectBox, SelectionHeader, SelectionPanel, type PanelButton} from './chats/parts';
import {useFrozenOrder} from './chats/useFrozenOrder';
import {chatIsLive, type ChatRow, type ProjectRef} from './chats/model';

export {ArchiveScreen, chatIsLive};
const EMPTY_PROJECTS: ProjectOverview[] = [];
/** Conversations are drawn this many at a time; the list asks for the next ones when it reaches the end (no «Показать ещё»). */
export const PAGE = 30;
/** From this font scale the number of working agents moves under the project's name (into its line). */
const BIG_FONT = 1.5;

type Item =
  | {type: 'hub'}
  | {type: 'label'; id: 'projects' | 'chats' | 'agents'}
  | {type: 'project'; row: ProjectRow; index: number}
  | {type: 'archive'; count: number}
  | {type: 'agent'; row: AgentChatRow; index: number}
  | {type: 'agentMore'; hidden: number}
  | {type: 'agentNote'; kind: 'empty' | 'failed' | 'stale'; timeout: boolean}
  | {type: 'chat'; row: ConversationRow<ChatRow>; index: number}
  | {type: 'none'};

/**
 * «Чаты» (A07): everything the owner talks to in one list. Gora (pinned) is first, then one row per project (what needs the owner, else what
 * runs, else the last activity; one mark on the right: the number of working agents, or a dot when the project waits), then the free
 * conversations under a header that keeps «Архив» within reach. Agent tasks are never rows here. Pins lift a row inside its group; the
 * order stays put while the tab is open (it is made again when the tab is opened, on pull-to-refresh and when a pin changes). A long
 * press on a conversation starts the selection mode (A12), on a project it opens its actions (A13).
 */
export function ChatsScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), access = useDeviceAccess(), tabs = useTabs(), offline = useOffline();
  const live = useTaskEvents(active), waiting = useContext(WaitingShare);
  const chats = useResource<ChatRow[]>(rpcPath('chats.list', {}), {active, poll: live ? 60000 : 20000, topics: ['chats'], cache: false});
  const overview = useOverview(active, live ? 60000 : 15000);
  const projects = useResource<ProjectRef[]>(rpcPath('projects.list', {}), {active, topics: ['projects'], cache: false});
  const assistants = useOrchestratorWork(overview.data ?? EMPTY_PROJECTS, active);
  // «Папки нет на сервере» is the owner's call: another role never asks (it would be refused), a role that is not known yet is assumed to be the owner.
  const missing = useResource<{ids: string[]}>(!access.role || access.role.preset === 'owner' ? MISSING_PATHS : null, {active, topics: ['projects'], cache: false});
  const missingIds = new Set(missing.data?.ids ?? []);
  const liveChats = useLiveChats();
  // The list of every active run is the one the project badges above already read: one shared read, not a second poll of the same call.
  const account = useContext(AccountContext), ACTIVE_RUNS = rpcPath('runs.listActive', {});
  // Conversations with the system agents (chats.kind = agent) are not in chats.list: they are read per agent, kept when a refresh fails, and absent on a server that cannot list them.
  const agentsRead = useAgentChats(active);
  useLiveCheck(active, subChatId => subChatId ? call<unknown[]>('runs.listActive', {subChatId}) : readShared<unknown[]>(account, ACTIVE_RUNS, () => call<unknown[]>('runs.listActive', {})));
  const {pins, isPinned, toggle: togglePin, prune, refresh: refreshPins} = usePins(), fresh = useFreshEmpty();
  const manage = useProjectManage(), projectArchive = manage.archive;
  const rowTimes = useMemo(() => projectTimes(projects.data), [projects.data]);

  const [query, setQuery] = useState(''), [searching, setSearching] = useState(false), [filter, setFilter] = useState<string | null>(null), [filterOpen, setFilterOpen] = useState(false);
  const [create, setCreate] = useState<CreateSegment | null>(null), [projectMenu, setProjectMenu] = useState<ProjectRef | null>(null);
  const [selecting, setSelecting] = useState(false), [selected, setSelected] = useState<ReadonlySet<string>>(new Set()), [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false), [draft, setDraft] = useState('');
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set()), [limit, setLimit] = useState(PAGE), [resort, setResort] = useState(0);
  const [agentsOpen, setAgentsOpen] = useState(false), [agentPick, setAgentPick] = useState(false), [starting, setStarting] = useState(false);
  const writable = access.canWrite('projects');
  const fontScale = PixelRatio.getFontScale();

  // A search belongs to the visit: leaving the tab clears it and the selection mode (a stale query hid 45 of 46 rows after the way back); opening the tab sorts the list again.
  const {tab, dockInset} = tabs, top = useScrollTop('chats');
  useEffect(() => {if (tab !== 'chats') {setQuery(''); setSearching(false); setFilter(null); setSelecting(false); setSelected(new Set()); setRenaming(false);} else {setResort(value => value + 1); refreshPins();}}, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {setGone(new Set());}, [chats.data]);
  useEffect(() => {setLimit(PAGE);}, [query, filter]);

  const hidden = useMemo(() => new Set([...fresh, ...gone]), [fresh, gone]);
  const groups = useMemo(() => groupChats({chats: chats.data ?? [], overview: overview.data ?? EMPTY_PROJECTS, query, assistants, pins, projectId: filter, hidden, archived: projectArchive.ids, rowTimes}), [chats.data, overview.data, query, assistants, pins, filter, hidden, projectArchive.ids, rowTimes]);
  const everything = useMemo(() => groupChats({chats: chats.data ?? [], overview: overview.data ?? EMPTY_PROJECTS, hidden, archived: projectArchive.ids, rowTimes}), [chats.data, overview.data, hidden, projectArchive.ids, rowTimes]);
  // Pins of things that are gone are forgotten once both lists are known.
  useEffect(() => {
    if (!chats.data && !overview.data) return;
    // A chat that left chats.list may only be archived (its pin comes back with «Отменить» and «Восстановить»): chat pins are not pruned here.
    const alive = new Set<string>(); const kinds: ('chat' | 'project')[] = [];
    if (overview.data) {kinds.push('project'); overview.data.forEach(project => alive.add(pinKey.project(project.id)));}
    prune(alive, kinds); projectArchive.prune(alive, kinds);
  }, [chats.data, overview.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const sortKey = `${resort}|${query}|${filter ?? ''}|${[...pins].join(',')}|${[...projectArchive.ids].sort().join(',')}`;
  const projectOrder = useFrozenOrder(groups.projects.map(row => row.project.id), sortKey);
  const chatOrder = useFrozenOrder(groups.conversations.map(row => row.chat.id), sortKey);
  const agentsAll = useMemo(() => filter ? [] : agentChatRows(agentsRead.data?.chats, agentsRead.data?.agents, query), [agentsRead.data, query, filter]);
  const agentOrder = useFrozenOrder(agentsAll.map(row => row.chat.id), sortKey);
  const projectById = new Map(groups.projects.map(row => [row.project.id, row])), chatById = new Map(groups.conversations.map(row => [row.chat.id, row]));
  const projectRows = projectOrder.map(id => projectById.get(id)).filter((row): row is ProjectRow => !!row);
  const chatRows = chatOrder.map(id => chatById.get(id)).filter((row): row is ConversationRow<ChatRow> => !!row);
  const agentById = new Map(agentsAll.map(row => [row.chat.id, row]));
  const agentRows = agentOrder.map(id => agentById.get(id)).filter((row): row is AgentChatRow => !!row);
  const arrived = useArrivals([...projectRows.map(row => 'p:' + row.project.id), ...agentRows.map(row => 'a:' + row.chat.id), ...chatRows.map(row => 'c:' + row.chat.id)]);
  const visibleChats = chatRows.slice(0, limit);
  const names = useMemo(() => new Map((projects.data ?? []).map(project => [project.id, project.name])), [projects.data]);

  const hubChat = (chats.data ?? []).find(chat => chat.kind === 'hub');
  const hubWaits = !!hubChat && !!waiting?.data?.items.some(item => item.kind !== 'result' && item.chatId === hubChat.id);
  const hubLive = liveChats.has(HUB_KEY);
  const hubLine = hubLive ? 'Идёт ответ' : hubWaits ? 'Ждёт вас' : hubChat?.updatedAt ? `Главный чат · ${since(toMs(hubChat.updatedAt))}` : 'Главный чат';
  const search = query.trim();
  const noAccess = !!chats.forbidden || !access.canRead('chats');
  const loading = chats.data === null && chats.loading && !chats.error;
  const offlineEmpty = chats.data === null && !!chats.error && !!chats.code && OFFLINE_CODES.includes(chats.code);
  const failed = chats.data === null && !!chats.error && !offlineEmpty;
  const agentsEverything = agentChatRows(agentsRead.data?.chats, agentsRead.data?.agents);
  const noChats = !!chats.data && !!overview.data && !everything.projects.length && !everything.archived.length && !everything.conversations.length && !agentsEverything.length;
  const nothingFound = !!(search || filter) && !groups.hub && !groups.projects.length && !groups.conversations.length && !agentRows.length;
  const agentChoices = startableAgents(agentsRead.data?.agents);
  const canStartAgent = access.canWrite('chats') && agentChoices.length > 0 && !filter && !search;
  // The group is drawn when there is something to say: conversations, a failed read, or (with agents to talk to) a way to start one. Never while the first read is still out.
  const agentNote: 'empty' | 'failed' | 'stale' | null = agentsRead.error ? agentsRead.data ? 'stale' : 'failed' : !agentRows.length && canStartAgent ? 'empty' : null;
  const agentsShown = !agentsRead.unavailable && !filter && (agentRows.length > 0 || agentNote !== null);
  const agentsMore = agentRows.length > AGENT_PREVIEW && !search;

  const stop = () => {setSelecting(false); setSelected(new Set()); setRenaming(false);};
  useHideBar(selecting);
  useBackLayer('segment', () => {if (!selecting) return false; if (renaming) setRenaming(false); else stop(); return true;}, selecting);
  const begin = (id: string) => {setSelecting(true); setSelected(new Set([id])); setRenaming(false);};
  const toggle = (id: string) => {setRenaming(false); setSelected(previous => {const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next;});};
  const openProject = (project: ProjectRef) => tabs.openProject(project.id, undefined, {name: project.name});
  const ready = (done: CreateDone, opened: boolean) => {
    refreshProjects();
    const name = done.project.name || done.folderName;
    if (opened) {toast.show(`Проект «${name}» создан`); tabs.openProject(done.project.id, undefined, {name});}
    else toast.show(`Проект «${name}» готов`, 'success', {label: 'Открыть', onPress: () => tabs.openProject(done.project.id, undefined, {name}), duration: 8000});
  };
  const refresh = () => {setResort(value => value + 1); void chats.reload(); void overview.reload(); if (!agentsRead.unavailable) void agentsRead.reload();};
  async function startWith(agent: AgentInfo) {
    if (starting) return;
    setStarting(true);
    const result = await startAgentChat(agent.id);
    setStarting(false);
    if (result.ok) {nav.push(<ChatScreen chatId={result.chatId} subChatId={result.subChatId} title="Новая беседа" subtitle={`Агент · ${agent.name}`}/>); return;}
    toast.show(result.missing ? 'Этот сервер ещё не умеет начинать беседы с агентами. Обновите Gora на сервере.' : writeFailureText(result.error), 'error');
  }

  async function archive() {
    const ids = [...selected]; if (!ids.length || busy) return;
    setBusy(true);
    const result = await archiveChats(ids);
    setBusy(false);
    if (result.done.length) setGone(previous => new Set([...previous, ...result.done]));
    invalidate('chats'); void chats.reload();
    if (result.failed.length) {setSelected(new Set(result.failed)); toast.show(failureLine(result, ids.length), 'error'); return;}
    stop();
    const done = result.done;
    toast.show(archivedText(done.length), 'success', {label: 'Отменить', duration: 6000, onPress: () => {
      setGone(previous => {const next = new Set(previous); done.forEach(id => next.delete(id)); return next;});
      void restoreChats(done).then(back => {invalidate('chats'); void chats.reload(); if (back.failed.length) toast.show(failureLine(back, done.length), 'error');});
    }});
  }
  const only = selected.size === 1 ? [...selected][0] : null;
  const onlyChat = only ? (chats.data ?? []).find(chat => chat.id === only) ?? null : null;
  const startRename = () => {if (!onlyChat) return; setDraft(onlyChat.name?.trim() || ''); setRenaming(true);};
  async function saveRename() {
    if (!only || !draft.trim() || busy) return;
    setBusy(true);
    try {await call('chats.rename', {id: only, name: draft.trim()}, true); invalidate('chats'); void chats.reload(); stop(); toast.show('Переименовано');}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setBusy(false);}
  }
  const buttons: PanelButton[] = renaming ? [
    {id: 'save', title: 'Сохранить', icon: 'check', variant: 'primary', disabled: !draft.trim(), loading: busy, onPress: () => void saveRename()},
    {id: 'cancel', title: 'Отмена', variant: 'secondary', disabled: busy, onPress: () => setRenaming(false)},
  ] : [
    ...(writable ? [{id: 'archive', title: 'В архив', icon: 'archive' as const, variant: 'primary' as const, disabled: !selected.size, loading: busy, onPress: () => void archive()}] : []),
    ...(only && writable ? [{id: 'rename', title: 'Переименовать', icon: 'edit' as const, disabled: busy, onPress: startRename}] : []),
    ...(only ? [{id: 'pin', title: isPinned(pinKey.chat(only)) ? 'Открепить' : 'Закрепить', icon: 'pin' as const, disabled: busy, onPress: () => {togglePin(pinKey.chat(only)); stop();}}] : []),
  ];

  const items: Item[] = [];
  if (groups.hub) items.push({type: 'hub'});
  if (projectRows.length) {items.push({type: 'label', id: 'projects'}); projectRows.forEach((row, index) => items.push({type: 'project', row, index}));}
  if (groups.archived.length && !search) items.push({type: 'archive', count: groups.archived.length});
  if (agentsShown) {
    items.push({type: 'label', id: 'agents'});
    shownAgentRows(agentRows, agentsOpen, !!search).forEach((row, index) => items.push({type: 'agent', row, index}));
    if (agentsMore) items.push({type: 'agentMore', hidden: agentRows.length - AGENT_PREVIEW});
    if (agentNote) items.push({type: 'agentNote', kind: agentNote, timeout: isTimeout(agentsRead.code)});
  }
  // The «Беседы» header holds «Архив»: it stays once the list is known, also when everything is archived or a search finds nothing.
  const showChatsLabel = !!chats.data && !loading && !failed && !offlineEmpty;
  let stickyAt = -1;
  if (showChatsLabel) {stickyAt = items.length; items.push({type: 'label', id: 'chats'});}
  visibleChats.forEach((row, index) => items.push({type: 'chat', row, index}));
  if (showChatsLabel && !noChats && !chatRows.length && !search && !filter) items.push({type: 'none'});

  const renderProject = ({row, index}: {row: ProjectRow; index: number}) => {
    const {project, line, dot, running, pinned} = row, absent = missingIds.has(project.id);
    const big = fontScale >= BIG_FONT && running > 0, text = absent ? 'Папки нет на сервере' : big ? `${line} · агентов: ${running}` : line;
    return <EnterRow scope="chats" itemKey={'p:' + project.id} index={index} fresh={arrived.has('p:' + project.id)}>
      <ChangeFlash signature={rowSignature(row)}><View style={selecting ? s.dim : undefined} pointerEvents={selecting ? 'none' : 'auto'}>
        <HairRow first={index === 0} title={project.name} line={text} lineTone={absent ? 'warning' : undefined} lineIcon={pinned ? 'pin' : undefined} leading={<ProjectGlyph seed={project.id}/>} lineLines={big ? 2 : 1}
          label={`Проект ${project.name}. ${text}${pinned ? '. Закреплён' : ''}${running && !big ? `. Агентов в работе: ${running}` : ''}${dot && !absent ? '. Ждёт вас' : ''}`}
          trailing={dot ? <View accessibilityElementsHidden style={s.dot}/> : running && !big ? <Roll value={running} style={s.count}/> : undefined}
          onPress={() => openProject(project)} onLongPress={() => setProjectMenu(project)}/>
      </View></ChangeFlash>
    </EnterRow>;
  };
  const renderChat = ({row, index}: {row: ConversationRow<ChatRow>; index: number}) => {
    const {chat, at, pinned} = row, title = chat.name?.trim() || 'Беседа', answering = chatIsLive(chat, liveChats.has(chat.id)), checked = selected.has(chat.id);
    const line = conversationLine({answering, projectName: names.get(chat.projectId), at}), renamingNow = renaming && selected.size === 1 && checked;
    return <EnterRow scope="chats" itemKey={'c:' + chat.id} index={index} fresh={arrived.has('c:' + chat.id)}>
      <ChangeFlash signature={rowSignature(row)}><View style={s.row}>
        <CheckSlot open={selecting}><SelectBox selected={checked}/></CheckSlot>
        <View style={s.fill}><HairRow first={index === 0} title={title} line={line} lineIcon={pinned ? 'pin' : undefined} leading={<IconMark icon="comment"/>}
          titleNode={renamingNow ? <TextInput accessibilityLabel="Название беседы" value={draft} onChangeText={setDraft} autoFocus selectTextOnFocus maxLength={200} returnKeyType="done" onSubmitEditing={() => void saveRename()} style={s.renaming}/> : undefined}
          label={`${title}. ${line}${pinned ? '. Закреплена' : ''}${selecting ? checked ? '. Выбрано' : '. Не выбрано' : ''}`}
          trailing={answering ? <WorkingDot/> : undefined}
          onPress={() => selecting ? toggle(chat.id) : nav.push(<ChatScreen chatId={chat.id} title={title}/>)} onLongPress={() => selecting ? toggle(chat.id) : begin(chat.id)}/></View>
      </View></ChangeFlash>
    </EnterRow>;
  };
  const renderAgent = ({row, index}: {row: AgentChatRow; index: number}) => {
    const {chat, agentName, at} = row, title = agentChatTitle(chat), answering = liveChats.has(chat.id), line = agentChatLine({agentName, at, answering});
    return <EnterRow scope="chats" itemKey={'a:' + chat.id} index={index} fresh={arrived.has('a:' + chat.id)}>
      <ChangeFlash signature={`${title}|${at}`}><View style={selecting ? s.dim : undefined} pointerEvents={selecting ? 'none' : 'auto'}>
        <HairRow first={index === 0} title={title} line={line} leading={<IconMark icon="bot"/>} label={`Агент ${agentName}. ${title}. ${line}`} trailing={answering ? <WorkingDot/> : undefined}
          onPress={() => nav.push(<ChatScreen chatId={chat.id} title={title} subtitle={`Агент · ${agentName}`}/>)}/>
      </View></ChangeFlash>
    </EnterRow>;
  };
  const renderItem = ({item}: {item: Item}) => {
    switch (item.type) {
      case 'hub': return <View style={selecting ? s.dim : undefined} pointerEvents={selecting ? 'none' : 'auto'}><HairRow first title="Gora" line={hubLine} titleStrong leading={<IconMark icon="chat"/>} trailing={hubLive ? <WorkingDot/> : hubWaits ? <View accessibilityElementsHidden style={s.dot}/> : undefined} onPress={() => nav.push(<HubScreen/>)}/></View>;
      case 'label': return item.id === 'projects' ? <SectionLabel title="Проекты"/> : item.id === 'agents'
        ? <SectionLabel title={AGENTS_TITLE} right={canStartAgent ? <IconButton name="plus" label="Новая беседа с агентом" size={36} onPress={() => setAgentPick(true)}/> : undefined}/>
        : <View style={s.sticky}><SectionLabel title="Беседы" right={<Pressable accessibilityRole="button" accessibilityLabel="Архив" hitSlop={6} onPress={() => nav.push(<ArchiveScreen/>)} style={s.archive}><Text style={s.archiveText}>Архив</Text></Pressable>}/></View>;
      case 'project': return renderProject(item);
      case 'archive': return <HairRow first={!projectRows.length} title={archivedProjectsTitle(item.count)} leading={<IconMark icon="archive"/>} chevron label={`Архив проектов: ${item.count}`} onPress={() => nav.push(<ArchivedProjectsScreen/>)}/>;
      case 'chat': return renderChat(item);
      case 'agent': return renderAgent(item);
      case 'agentMore': return <Pressable accessibilityRole="button" accessibilityLabel={agentsOpen ? 'Свернуть агентов' : `Показать ещё беседы с агентами: ${item.hidden}`} onPress={() => setAgentsOpen(value => !value)} style={s.more}><Text style={s.archiveText}>{agentMoreTitle(item.hidden, agentsOpen)}</Text></Pressable>;
      case 'agentNote': return item.kind === 'empty' ? <Text style={s.agentNote}>Бесед с агентами пока нет. Начните новую кнопкой «+».</Text>
        : <RefreshFailed text={item.kind === 'stale' ? 'Агенты не обновились' : item.timeout ? 'Агенты отвечают слишком долго' : 'Не удалось загрузить агентов'} onRetry={() => void agentsRead.reload()}/>;
      default: return <Text style={s.none}>{writable ? 'Бесед пока нет. Начните новую кнопкой «+» вверху.' : 'Бесед пока нет.'}</Text>;
    }
  };

  const footer = <>
    {loading ? <View style={s.pad}><ListSkeleton count={5} rowHeight={56}/></View> : null}
    {offlineEmpty ? <OfflineState onRetry={() => void chats.reload()}/> : null}
    {failed ? <ErrorState what="чаты" detail={chats.error} onRetry={() => void chats.reload()}/> : null}
    {nothingFound ? <View style={s.nothing}><Text style={s.none}>Ничего не найдено</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Сбросить поиск и фильтр" hitSlop={6} onPress={() => {setQuery(''); setFilter(null);}} style={s.reset}><Text style={s.archiveText}>Сбросить</Text></Pressable></View> : null}
    {noChats && !search ? <StateView icon="chat" title="Здесь будут ваши чаты" detail={writable ? 'Спросите Gora на главной, начните беседу или создайте проект — кнопка «+» вверху.' : 'Спросите Gora на главной.'} action={writable ? <Button title="Новый проект" icon="plus" variant="secondary" onPress={() => setCreate('project')}/> : undefined}/> : null}
  </>;

  return <View style={ui.screen}>
    {selecting ? <SelectionHeader count={selected.size} onCancel={stop} onAll={() => setSelected(new Set(visibleChats.map(row => row.chat.id)))}/>
      : <RootHeader title="Чаты" actions={noAccess ? undefined : <View style={s.actions}>
        <IconButton name="search" label="Поиск по чатам" onPress={() => {setSearching(value => !value); if (searching) {setQuery(''); setFilter(null);}}}/>
        {writable ? <IconButton name="plus" label="Новая беседа или проект" onPress={() => setCreate('chat')}/> : null}
      </View>}/>}
    {noAccess ? <NoAccess info={chats.forbidden} area="chats" section="Чаты" onRecheck={async () => {await access.recheck(); await chats.reload();}}/> : <>
    {searching && !selecting ? <View style={s.searchBox}>
      <View style={s.search}>
        <Icon name="search" size={18} color={palette.muted}/>
        <TextInput accessibilityLabel="Найти чат" autoFocus value={query} onChangeText={setQuery} placeholder="Найти по названию" placeholderTextColor={palette.muted} style={s.searchInput} autoCorrect={false}/>
        {query ? <Pressable accessibilityRole="button" accessibilityLabel="Очистить поиск" hitSlop={10} onPress={() => setQuery('')}><Icon name="close" size={18} color={palette.muted}/></Pressable> : null}
      </View>
      {filterShown((projects.data ?? []).length) ? <Pressable accessibilityRole="button" accessibilityLabel={`Проект: ${filter ? names.get(filter) ?? 'Все' : 'Все'}`} onPress={() => setFilterOpen(true)} style={s.filter}>
        <Text numberOfLines={1} style={s.filterText}>Проект: {filter ? names.get(filter) ?? 'Все' : 'Все'}</Text><Icon name="chevron-down" size={16} color={palette.muted}/>
      </Pressable> : null}
    </View> : null}
    <FlatList ref={top.ref as never} {...top.props} data={items} keyExtractor={item => item.type === 'hub' ? 'hub' : item.type === 'archive' ? 'archive' : item.type === 'agent' ? 'a:' + item.row.chat.id : item.type === 'agentMore' ? 'agent-more' : item.type === 'agentNote' ? 'agent-note' : item.type === 'label' ? 'label:' + item.id : item.type === 'project' ? 'p:' + item.row.project.id : item.type === 'chat' ? 'c:' + item.row.chat.id : 'none'}
      renderItem={renderItem} extraData={[selecting, selected, renaming, draft, pins, projectArchive.ids, hubLine, liveChats, missingIds.size, names]} stickyHeaderIndices={stickyAt >= 0 ? [stickyAt] : undefined}
      // Android: clipped subviews with a sticky header far down the list (49 projects put «Беседы» at 52) crash with «addViewAt: failed to insert view».
      removeClippedSubviews={false}
      initialNumToRender={PAGE} windowSize={9} keyboardShouldPersistTaps="handled" refreshing={chats.refreshing} onRefresh={refresh}
      onEndReached={() => {if (chatRows.length > limit) setLimit(value => value + PAGE);}} onEndReachedThreshold={0.6}
      ListHeaderComponent={chats.error && chats.data ? <RefreshFailed onRetry={() => void chats.reload()}/> : undefined} ListFooterComponent={footer}
      contentContainerStyle={{paddingBottom: 24 + (selecting ? 0 : dockInset)}}/>
    </>}
    {selecting ? <SelectionPanel buttons={buttons} locked={!writable}/> : null}
    <CreateSheet visible={create !== null} start={create} onClose={() => setCreate(null)} projects={projects.data ?? []} defaultProjectId={chatRows[0]?.chat.projectId ?? null} offline={offline}
      onConversation={id => nav.push(<ChatScreen chatId={id} title="Новая беседа"/>)} onProject={ready} onServerKeys={tabs.openProfile}/>
    <ActionSheet visible={!!projectMenu} onClose={() => setProjectMenu(null)} title={projectMenu?.name} actions={projectMenu ? manage.actions(projectMenu, {
      pinned: isPinned(pinKey.project(projectMenu.id)), onPin: () => {togglePin(pinKey.project(projectMenu.id));},
      onSettings: () => tabs.openProject(projectMenu.id, undefined, {name: projectMenu.name, page: 'settings'}),
      tasksCount: (overview.data ?? EMPTY_PROJECTS).find(project => project.id === projectMenu.id)?.tasks.length,
      onRenamed: () => {void projects.reload(); void overview.reload();},
      onDeleted: () => {void projects.reload(); void overview.reload();},
    }) : []}/>
    {manage.sheets}
    <ActionSheet visible={agentPick} onClose={() => setAgentPick(false)} title="Беседа с агентом" actions={agentChoices.map(agent => ({id: agent.id, label: agent.name, detail: agent.description ? agent.description.split('\n')[0].slice(0, 80) : undefined, icon: 'bot' as const, onPress: () => void startWith(agent)}))}/>
    <ActionSheet visible={filterOpen} onClose={() => setFilterOpen(false)} title="Проект" actions={[
      {label: 'Все проекты', selected: !filter, onPress: () => setFilter(null)},
      ...(projects.data ?? []).map(project => ({id: project.id, label: project.name, selected: filter === project.id, onPress: () => setFilter(project.id)})),
    ]}/>
  </View>;
}

const s = StyleSheet.create({
  actions: {flexDirection: 'row', alignItems: 'center'},
  pad: {paddingHorizontal: 16},
  row: {flexDirection: 'row', alignItems: 'center'},
  fill: {flex: 1, minWidth: 0},
  dim: {opacity: .45},
  dot: {width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent},
  count: {fontSize: 13.5, color: palette.muted, minWidth: 12, textAlign: 'right'},
  sticky: {backgroundColor: palette.bg},
  archive: {minHeight: 44, minWidth: 56, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'flex-end'},
  archiveText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  searchBox: {paddingHorizontal: 16, paddingBottom: 4, gap: 4},
  search: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: 8, backgroundColor: palette.surfaceAlt},
  searchInput: {flex: 1, minHeight: 44, color: palette.ink, fontSize: 16, paddingVertical: 8},
  filter: {flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, minHeight: 44, paddingRight: 8},
  filterText: {fontSize: 14, fontWeight: '600', color: palette.accent, maxWidth: 260},
  nothing: {alignItems: 'center'},
  reset: {minHeight: 44, minWidth: 44, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center'},
  more: {minHeight: 44, paddingHorizontal: 16, justifyContent: 'center', alignSelf: 'flex-start'},
  agentNote: {color: palette.muted, fontSize: 14, lineHeight: 20, paddingHorizontal: 16, paddingVertical: 10},
  none: {textAlign: 'center', color: palette.muted, marginTop: 24, paddingHorizontal: 24},
  renaming: {fontSize: 16, lineHeight: 21, color: palette.ink, minHeight: 44, paddingVertical: 0, borderBottomWidth: 1.5, borderColor: palette.accent},
});
