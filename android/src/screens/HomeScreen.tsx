import React, {useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {PixelRatio, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../api';
import {rpcPath} from '../native';
import {useNav, useScreenActive} from '../nav';
import {useDockInset, useTabs} from '../tabs';
import {useKeyboardVisible} from '../keyboard';
import {palette} from '../theme';
import {NoAccess, RefreshFailed, Roll, delayAfterSheet, ui, useToast} from '../ui';
import {ListSkeleton} from '../components/Skeleton';
import {Avatar} from '../components/Avatar';
import {ConnectionStrip} from '../components/ConnectionStrip';
import {AttachChips, AttachSheet, ServerFilePicker} from '../components/AttachSheet';
import {ComposerCard, ComposerLocked} from '../components/ComposerCard';
import {SecretChips} from '../components/SecretChip';
import {SecretOffer} from '../components/SecretOffer';
import {useSecretCapture, useSecretList} from '../gora/secrets';
import {parseTokens} from '../gora/secrets-token';
import {useHubChatId} from '../gora/hub-chat';
import {CHAT} from './chat/chat-metrics';
import {HairRow, SectionLabel, StatusDot} from '../components/Rows';
import {TaskMenu} from '../components/TaskMenu';
import {useTaskControls} from '../components/TaskList';
import {EnterRow, useArrivals} from '../motion';
import {AllTasksScreen} from './AllTasksScreen';
import {WaitingScreen, useWaitingList} from './WaitingScreen';
import {WaitingShare} from '../gora/waiting-share';
import {ChatScreen, HubScreen, TaskChatScreen} from './chat/ChatScreens';
import {RemindersScreen} from './life/RemindersScreen';
import {toReminder, whenLabel, type ReminderWire} from '../gora/life';
import {useOverview, type ProjectOverview, type ProjectTask} from '../gora/projects';
import {HOME_SCOPE, WAITING_SHOWN, dateLine, taskRowLine, visibleWaiting} from '../gora/home';
import {taskDot, waitingItems, type WaitingItem} from '../gora/attention';
import {approvalsOf, cleanName, waitingCount} from '../gora/waiting';
import {normalizeOverview, todayInput, type TodayOverview} from '../gora/today';
import {greeting} from '../gora/today-mood';
import {attachmentsReady, rememberAttachments, uploading, useAttachments, withAttachments, type AttachSource} from '../gora/attachments';
import {useVoiceCapture} from './voice/useVoiceCapture';
import {useDeviceAccess} from '../gora/device-access';
import {useScrollTop} from '../gora/scroll-top';
import {dateWithWeather} from '../gora/home-today';
import {HomeToday} from './home/HomeToday';
import {DAY_TOPICS, useHomeToday} from './home/useHomeToday';

export {TabsContext, useTabs, type TabId} from '../tabs';
export {WAITING_EXPANDED, WAITING_SHOWN, dateLine, taskRowLine, visibleWaiting} from '../gora/home';

const EMPTY: ProjectOverview[] = [];

/**
 * Главная (A01), calm: the date with the avatar, a greeting, «Ждёт вас» (up to three rows, «Все N» opens up to eight on the spot) and, at
 * the bottom, «Спросить Gora…» with a paperclip. No «Сейчас работают» (the pill of the shell says it), no «+», no weather, no update banner.
 */
export function HomeScreen() {
  const nav = useNav(), active = useScreenActive(), access = useDeviceAccess();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {const timer = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(timer);}, []);
  const input = useMemo(() => todayInput(now), [now.getFullYear(), now.getMonth(), now.getDate()]); // eslint-disable-line react-hooks/exhaustive-deps
  const readProjects = access.canRead('projects'), readHub = access.canRead('hub'), writeProjects = access.canWrite('projects');
  // Only the owner's name comes from the day overview; a failure leaves the plain greeting.
  const dayRes = useResource<TodayOverview>(readHub ? rpcPath('diary.todayOverview', input) : null, {active, topics: DAY_TOPICS, cache: false, poll: 60000});
  const day = useMemo(() => normalizeOverview(dayRes.data), [dayRes.data]);
  const projectsRes = useOverview(active && readProjects, 60000);
  const remindersRes = useResource<ReminderWire[]>(readHub ? rpcPath('reminders.list', {}) : null, {active, poll: 60000, topics: ['reminders'], cache: false});
  const shared = useContext(WaitingShare), own = useWaitingList(!shared && active && readProjects), waitingRes = shared ?? own;
  const projects = projectsRes.data ?? EMPTY;
  const today = useHomeToday({active, readHub, now, day: dayRes, reminders: remindersRes});
  const reminders = useMemo(() => (remindersRes.data || []).map(toReminder), [remindersRes.data]);
  const items = useMemo(() => waitingItems({projects: readProjects ? projects : EMPTY, reminders: readHub && today.state === 'hidden' ? reminders : [], decisions: readProjects ? waitingCount(waitingRes.data) : 0, approvals: readProjects ? approvalsOf(waitingRes.data) : [], now: now.getTime()}), [projects, reminders, waitingRes.data, now, readProjects, readHub, today.state]);
  const controls = useTaskControls(() => void projectsRes.reload());
  const [all, setAll] = useState(false), [menu, setMenu] = useState<ProjectTask | null>(null);
  const top = useScrollTop('home');
  const refresh = useCallback(() => {void projectsRes.reload(); void remindersRes.reload(); void waitingRes.reload(); void dayRes.reload(); today.reload();}, [projectsRes, remindersRes, waitingRes, dayRes, today]);
  const openTask = (task: ProjectTask, project: string) => nav.push(<TaskChatScreen task={task} project={project}/>);
  const {rows, more} = visibleWaiting(items, all);
  const arrivals = useArrivals(items.map(item => item.key));
  // Nothing to show yet: skeleton rows only while there is no cache; an error says so in one thin line, the rest keeps working.
  const settled = (!projectsRes.loading || !!projectsRes.data) && (!remindersRes.loading || !!remindersRes.data);
  const failed = (!!projectsRes.error && !projectsRes.data && readProjects) || (!!waitingRes.error && !waitingRes.data && readProjects);
  const closed = !readProjects && !readHub;
  const scale = PixelRatio.getFontScale();
  const [composerHeight, setComposerHeight] = useState(CHAT.composerCompactH + CHAT.composerGap), inset = useDockInset(), typing = useKeyboardVisible();
  return <View style={ui.screen}>
    <View style={s.topRow}>
      <Text numberOfLines={1} style={s.date}>{dateWithWeather(now, day?.weather)}</Text>
      <Avatar/>
    </View>
    <ConnectionStrip/>
    <ScrollView ref={top.ref as never} {...top.props} contentContainerStyle={[s.content, {paddingBottom: composerHeight + (typing ? 0 : inset) + 24}]} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={projectsRes.refreshing || remindersRes.refreshing} onRefresh={refresh} colors={[palette.accent]} tintColor={palette.muted}/>}>
      <Text numberOfLines={scale >= 1.3 ? 2 : 1} accessibilityRole="header" style={s.hello}>{greeting(now.getHours(), day?.ownerName)}</Text>
      {readHub ? <HomeToday today={today}/> : null}
      {closed ? <NoAccess area="projects" section="Главная"/> : <>
        <SectionLabel title="Ждёт вас" right={items.length > WAITING_SHOWN ? <ExpandLink count={items.length} expanded={all} onPress={() => setAll(value => !value)}/> : undefined}/>
        {failed ? <RefreshFailed onRetry={refresh}/> : null}
        {!settled && !items.length ? <ListSkeleton count={3} rowHeight={56}/> : null}
        {rows.map((item, index) => <EnterRow key={item.key} scope={HOME_SCOPE} itemKey={item.key} index={index} fresh={arrivals.has(item.key)}>
          <WaitingRow item={item} first={index === 0} canAct={writeProjects}
            onTask={(task, project) => openTask(task, project)} onMenu={setMenu}
            onApproval={(chatId, subChatId, title) => nav.push(<ChatScreen chatId={chatId} subChatId={subChatId} title={title}/>)}
            onDecisions={() => nav.push(<WaitingScreen/>)} onReminder={() => nav.push(<RemindersScreen/>)}/>
        </EnterRow>)}
        {more > 0 ? <HairRow title={`Ещё ${more} · Все задачи`} chevron onPress={() => nav.push(<AllTasksScreen/>)}/> : null}
        {!items.length && settled && !failed ? <Text style={s.quiet}>Ничего не ждёт</Text> : null}
      </>}
    </ScrollView>
    <HomeComposer lift={typing ? 0 : inset} writable={access.canWrite('hub')} onHeight={setComposerHeight} onSend={text => nav.push(<HubScreen autoSend={text}/>)}/>
    <TaskMenu task={menu} controls={controls} canAct={writeProjects} onClose={() => setMenu(null)} open={task => openTask(task, projects.find(project => project.id === task.projectId)?.name ?? '')}/>
    {controls.sheet}
  </View>;
}

/** «Все 5» / «Свернуть» in the section label; the number rolls when it changes. */
function ExpandLink({count, expanded, onPress}: {count: number; expanded: boolean; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Свернуть' : `Все ${count}`} hitSlop={8} onPress={onPress} style={s.expand}>
    {expanded ? <Text style={s.expandText}>Свернуть</Text> : <View style={s.expandRow}><Text style={s.expandText}>Все </Text><Roll value={count} style={s.expandText}/></View>}
  </Pressable>;
}

/** One row of «Ждёт вас»: a status dot, the title, one muted line; a long press opens a task's actions (not for a phone that only reads). */
export function WaitingRow({item, first, canAct, onTask, onMenu, onApproval, onDecisions, onReminder}: {item: WaitingItem; first: boolean; canAct: boolean; onTask: (task: ProjectTask, project: string) => void; onMenu: (task: ProjectTask) => void; onApproval: (chatId: string, subChatId: string | null | undefined, title: string) => void; onDecisions: () => void; onReminder: () => void}) {
  if (item.kind === 'task') {
    const {task, project} = item, line = taskRowLine(task, project.name);
    return <HairRow first={first} title={task.title || 'Задача'} lines={2} line={line} leading={<StatusDot kind={taskDot(task)} size={10}/>}
      label={`${task.title || 'Задача'}. ${line}${canAct ? '. Удерживайте для действий' : ''}`} onPress={() => onTask(task, project.name)} onLongPress={canAct ? () => onMenu(task) : undefined}/>;
  }
  if (item.kind === 'approval') {
    const {approval} = item;
    return <HairRow first={first} title="Агент ждёт одобрения" line={approval.projectName} leading={<StatusDot kind="waiting" size={10}/>}
      label={`Агент ждёт одобрения. ${approval.projectName}`} onPress={() => onApproval(approval.chatId, approval.subChatId, cleanName(approval.chatName))}/>;
  }
  if (item.kind === 'decisions') return <HairRow first={first} title="Решения агентов" line={`${item.count} ${item.count === 1 ? 'ждёт' : 'ждут'} вашего решения`} leading={<StatusDot kind="waiting" size={10}/>} disabled={!canAct} onPress={onDecisions}/>;
  const late = item.reminder.at < Date.now();
  return <HairRow first={first} title={item.reminder.title} lines={2} line={`Напоминание · ${whenLabel(item.reminder.at)}`} lineTone={late ? 'warning' : undefined} leading={<StatusDot kind={late ? 'failed' : 'waiting'} size={10}/>} onPress={onReminder}/>;
}

/**
 * «Спросить Gora…» pinned at the bottom (above the bar and the pill): the compact variant of the shared composer card: one 52 dp pill, «+» for a photo or a file, the field
 * (it grows only while typing, up to 168 dp), the microphone while empty and the round «Отправить» once there is text. The text and the attachments go to
 * Gora's chat, which opens and sends them. No model pill.
 * A phone whose role only reads gets one locked line instead.
 */
export function HomeComposer({lift, writable, onHeight, onSend}: {lift: number; writable: boolean; onHeight: (height: number) => void; onSend: (text: string) => void}) {
  const toast = useToast(), [text, setText] = useState(''), [sheet, setSheet] = useState(false), [server, setServer] = useState(false);
  const hubId = useHubChatId(writable);
  // A pasted key is cut out and offered as a secret (global here: Home knows no project).
  const secretList = useSecretList(null, writable), secretNames = useMemo(() => (secretList.data ?? []).map(item => item.name), [secretList.data]);
  const secretCapture = useSecretCapture({existing: secretNames, projectId: null, setText});
  const attach = useAttachments({chatId: hubId, projectId: null}, message => toast.show(message, 'error'));
  const ready = (!!text.trim() || !!attach.items.length) && attachmentsReady(attach.items), busy = uploading(attach.items);
  const send = (said = text) => {
    const hasSomething = !!said.trim() || !!attach.items.length;
    if (!hasSomething || !attachmentsReady(attach.items)) {if (busy) toast.show('Файлы ещё загружаются. Подождите немного.'); return;}
    const message = withAttachments(said, attach.items);
    rememberAttachments(attach.items); setText(''); attach.clear(); onSend(message);
  };
  // The microphone shows while the field is empty: a clear sentence goes straight to Gora's chat, a doubtful one lands in the field.
  const capture = useVoiceCapture({enabled: writable, onFinal: (heard, sendNow) => {if (sendNow) send(heard); else setText(heard);}});
  const pick = (source: AttachSource) => {setSheet(false); setTimeout(() => {if (source === 'server') setServer(true); else void attach.add(source);}, delayAfterSheet() + 40);};
  return <View style={s.composerWrap}>
    {writable ? <>
      {secretCapture.offer ? <View style={s.secretOffer}><SecretOffer offer={secretCapture.offer} onEdit={secretCapture.edit} onAccept={() => void secretCapture.accept()} onDismiss={secretCapture.dismiss}/></View> : null}
      <ComposerCard onPaste={secretCapture.intercept} value={text} onChangeText={setText} placeholder="Спросить Gora…" label="Спросить Gora" lift={lift} onHeight={onHeight} compact
        top={<><AttachChips items={attach.items} onRetry={attach.retry} onRemove={attach.remove}/><SecretChips names={parseTokens(text).map(token => token.name)}/></>}
        plus={hubId ? {label: 'Приложить фото или файл', onPress: () => setSheet(true)} : null} pill={null}
        mic={{pressProps: capture.pressProps, listening: capture.listening, processing: capture.processing, label: capture.listening ? 'Остановить запись' : capture.processing ? 'Распознаю' : 'Сказать голосом', hint: 'Нажмите и говорите; удерживайте, чтобы говорить пока держите'}}
        action={{kind: 'send', label: 'Отправить', disabled: !ready, onPress: () => send()}}/>
      <AttachSheet visible={sheet} onClose={() => setSheet(false)} onPick={pick}/>
      <ServerFilePicker visible={server} onClose={() => setServer(false)} onPick={entries => entries.forEach(entry => void attach.addServerFile(entry.path, entry.name, entry.size))}/>
    </> : <View onLayout={event => onHeight(event.nativeEvent.layout.height)}><ComposerLocked lift={lift}/></View>}
  </View>;
}

const s = StyleSheet.create({
  topRow: {flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, minHeight: 48},
  date: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted},
  content: {paddingTop: 4},
  hello: {fontFamily: 'serif', fontSize: 28, lineHeight: 36, fontWeight: '700', letterSpacing: -.3, color: palette.ink, paddingHorizontal: 16, paddingBottom: 4},
  quiet: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8},
  expand: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 8},
  expandRow: {flexDirection: 'row', alignItems: 'center'},
  expandText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
  secretOffer: {marginHorizontal: 12, marginBottom: 6},
  composerWrap: {position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: palette.bg},
});
