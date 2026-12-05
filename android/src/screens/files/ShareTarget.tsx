import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {hubChatId} from '../../gora/hub-chat';
import {Animated, BackHandler, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {SafeAreaProvider} from '../../SafeArea';
import {AccountContext, Native, call, errorCode, errorText} from '../../native';
import {followSystemTheme, palette} from '../../theme';
import {Button, EnterRow, Icon, IconButton, ToastProvider, useToast} from '../../ui';
import {AiMarkTile} from '../../components/AiMark';
import {HairRow} from '../../components/HairRow';
import {ProjectGlyph} from '../../components/ProjectGlyph';
import {ListSkeleton} from '../../components/Skeleton';
import {fileSize} from '../../format';
import {accountKey, reconnect, startSession, useSession} from '../../gora/session';
import {assistant} from '../../gora/assistant';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {startInboxUpload} from '../../gora/attachments';
import {files, type Picked} from '../../gora/files';
import {openRequestFor, projectChatId, setHandoff, type HandoffTarget} from '../../gora/handoff';
import {noteTargetSpace, rememberNoteSpace} from '../../gora/note-target';
import {FolderChooser, ensureNotifications} from './FilesScreens';
import {NO_SHARE, OFFLINE_SHARE, glyphOf, isOfflineFailure, noteTitleOf, previewOf, shareActions, shareSubtitle, textGist, type ShareActionId} from './share-logic';
import {spring, tween} from '../../motion';

/** The folder used last time («Отправить в Gora» is often repeated into the same place); lives for the JS runtime. */
let lastDir = '';

/**
 * D46 «Приём файлов»: the translucent ShareActivity (ACTION_SEND / SEND_MULTIPLE, and a plain text or link) renders this bottom sheet.
 * Like the assistant overlay it starts the session itself (unlock → tunnel), shows what was shared and offers three actions with
 * words: «Спросить Gora» (the conversation with Gora, the attachment waits in its composer, nothing is sent), «В проект…» (a list of
 * projects, then the same in that project's chat) and «В файлы» (a folder on the server, «Загрузить сюда»). A text or a link also
 * goes «В заметку» (the last space used). No quiet queue: without a link the sheet says so and nothing is kept.
 */
export function ShareRoot() {
  return <SafeAreaProvider><ToastProvider><Overlay/></ToastProvider></SafeAreaProvider>;
}

function Overlay() {
  const session = useSession();
  const {height} = useWindowDimensions();
  const enter = useRef(new Animated.Value(0)).current, drag = useRef(new Animated.Value(0)).current, closing = useRef(false);
  const back = useRef<() => boolean>(() => false);
  useEffect(() => startSession(), []);
  useEffect(() => followSystemTheme(() => Native.reloadUi()), []);
  useEffect(() => {spring(enter, 1, 'smooth').start();}, [enter]);
  const close = useCallback(() => {
    if (closing.current) return; closing.current = true;
    tween(enter, 0, 'sheetExit').start(() => void files.closeShare());
  }, [enter]);
  useEffect(() => {const sub = BackHandler.addEventListener('hardwareBackPress', () => {if (!back.current()) close(); return true;}); return () => sub.remove();}, [close]);
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => g.dy > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_e, g) => drag.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_e, g) => {if (g.dy > 110 || g.vy > 1) close(); else spring(drag, 0, 'release').start();},
  }), [drag, close]);
  const connected = session.phase === 'connected' || (session.phase === 'connecting' && !!session.identity);
  const translateY = Animated.add(enter.interpolate({inputRange: [0, 1], outputRange: [height * .6, 0]}), drag);
  return <View style={s.fill}>
    <Animated.View style={[StyleSheet.absoluteFill, {backgroundColor: palette.overlay, opacity: enter}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" style={s.fill} onPress={close}/>
    </Animated.View>
    <Animated.View style={[s.sheet, {maxHeight: height * .86, transform: [{translateY}]}]}>
      <View {...pan.panHandlers} style={s.grabZone}><View style={s.grabber}/></View>
      {connected ? <AccountContext.Provider value={accountKey(session)}><Share close={close} backRef={back}/></AccountContext.Provider> : <Connecting close={close}/>}
    </Animated.View>
  </View>;
}

function Head({title, subtitle, close, live, back}: {title: string; subtitle?: string; close: () => void; live?: boolean; back?: () => void}) {
  return <View style={s.head}>
    {back ? <IconButton name="arrow-left" label="Назад" size={44} onPress={back}/> : <AiMarkTile size={40} live={live}/>}
    <View style={s.titles}><Text style={s.title} numberOfLines={2}>{title}</Text>{subtitle ? <Text style={s.subtitle} numberOfLines={2}>{subtitle}</Text> : null}</View>
    <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={10} onPress={close} style={s.round}><Icon name="close" size={18} color={palette.muted}/></Pressable>
  </View>;
}

/** Not connected yet: unlock (when locked) → tunnel → session. */
function Connecting({close}: {close: () => void}) {
  const session = useSession();
  const [failure, setFailure] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const attempt = useCallback(async () => {
    setBusy(true); setFailure(null);
    if (await assistant.keyguardLocked() && !(await assistant.dismissKeyguard())) {setBusy(false); setFailure('UNLOCK_CANCELLED'); return;}
    const code = await reconnect(); setBusy(false); if (code) setFailure(code);
  }, []);
  const tried = useRef(false);
  useEffect(() => {if (session.phase !== 'boot' && session.enrollmentsCount > 0 && !tried.current) {tried.current = true; void attempt();}}, [session.phase, session.enrollmentsCount, attempt]);
  const enrolled = session.enrollmentsCount > 0;
  const connecting = busy || session.phase === 'boot';
  return <View style={s.connect}>
    <Head title="Отправить в Gora" live={busy} close={close} subtitle={!enrolled && !connecting ? 'Телефон не подключён' : connecting ? 'Подключаюсь…' : 'Нужно подтверждение'}/>
    {!enrolled && !connecting ? <Text style={s.note}>Подключите телефон к серверу Gora в приложении — после этого можно отправлять из любого приложения.</Text>
      : failure && failure !== 'UNLOCK_CANCELLED' ? <Text style={s.note}>{errorText(failure)}</Text>
      : failure ? <Text style={s.note}>Подтвердите, что это вы, — ключ подключения хранится в Android Keystore.</Text> : null}
    <View style={s.actions}>
      {enrolled && !connecting ? <Button title="Подключиться" icon="unlock" size="lg" onPress={() => void attempt()}/> : null}
      <Button title="Открыть Gora" variant="tonal" onPress={() => {void assistant.openGora('hub');}}/>
    </View>
  </View>;
}

type Step = 'choose' | 'folder' | 'project';
type Project = {id: string; name: string; path: string};

function Share({close, backRef}: {close: () => void; backRef: React.MutableRefObject<() => boolean>}) {
  const toast = useToast(), access = useDeviceAccess();
  const [shared, setShared] = useState<{items: Picked[]; text: string | null} | null>(null);
  const items = shared?.items ?? null, text = shared?.text ?? null;
  const [step, setStep] = useState<Step>('choose'), [dir, setDir] = useState(lastDir), [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState<ShareActionId | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null), [projectsFailed, setProjectsFailed] = useState(false);
  useEffect(() => {
    void recheckAccess();
    void Promise.all([files.sharedIn().catch(() => [] as Picked[]), files.sharedText().catch(() => null)]).then(([picked, shared]) => setShared({items: picked, text: shared}));
  }, []);
  backRef.current = () => {if (step === 'choose') return false; setStep('choose'); setProblem(null); return true;};
  const isText = !!text && !items?.length;
  const ready = shared !== null;
  const actions = shareActions(isText, {chats: access.canRead('chats'), projects: access.canRead('projects'), files: access.canWrite('files'), hub: access.canWrite('hub')});
  const fail = (failure: unknown) => {const code = errorCode(failure); setProblem(isOfflineFailure(code) ? OFFLINE_SHARE : errorText(failure));};

  /** The conversation takes the text and the files; the app opens there. Files are queued for upload now, while this activity holds their read grant. */
  async function handOff(target: HandoffTarget) {
    try {
      let uploading: {id: string; name: string; size: number | null; mime: string}[] | undefined;
      if (items?.length) {
        await startInboxUpload(items, target.chatId, target.kind === 'project' ? target.projectId : null);
        uploading = items.map(item => ({id: item.id, name: item.name, size: item.size, mime: item.mime}));
      }
      setHandoff({target, text: isText ? text! : undefined, uploading});
      void assistant.openGora(openRequestFor(target));
      void files.closeShareKeep();
    } catch (failure) {setBusy(null); fail(failure);}
  }
  async function ask() {
    setBusy('ask'); setProblem(null);
    try {
      await handOff({kind: 'gora', chatId: await hubChatId()});
    } catch (failure) {setBusy(null); fail(failure);}
  }
  async function toProject(project: Project) {
    setBusy('project'); setProblem(null);
    try {await handOff({kind: 'project', projectId: project.id, chatId: await projectChatId(project.id), name: project.name});}
    catch (failure) {setBusy(null); fail(failure);}
  }
  const loadProjects = useCallback(async () => {
    setProjects(null); setProjectsFailed(false);
    try {setProjects(await call<Project[]>('projects.list', {}));} catch {setProjectsFailed(true);}
  }, []);
  async function upload() {
    if (!dir || !items?.length) return;
    setBusy('files'); setProblem(null);
    try {
      await ensureNotifications();
      await files.upload(dir, items.map(item => item.id));
      lastDir = dir; toast.show('Загрузка началась', 'info');
      setTimeout(close, 900);
    } catch (failure) {setBusy(null); if (errorCode(failure) === 'CONFLICT') setProblem('Файл с таким именем уже есть'); else fail(failure);}
  }
  async function note() {
    setBusy('note'); setProblem(null);
    try {
      const spaces = await call<Array<{id: string; name: string}>>('diary.spacesList', {});
      const target = noteTargetSpace(spaces) ?? spaces[0];
      if (!target) throw new Error('NO_SPACE');
      await call('diary.entriesCreate', {spaceId: target.id, folderId: null, title: noteTitleOf(text!), contentMarkdown: text!}, true);
      rememberNoteSpace(target.id, target.name);
      toast.show(`Сохранено в «${target.name}»`);
      setTimeout(close, 900);
    } catch (failure) {setBusy(null); fail(failure);}
  }
  const choose = (id: ShareActionId) => {
    if (busy) return;
    if (id === 'ask') void ask();
    else if (id === 'project') {setStep('project'); setProblem(null); void loadProjects();}
    else if (id === 'files') {setStep('folder'); setProblem(null);}
    else void note();
  };

  const subtitle = shareSubtitle(items, text);
  if (!ready) return <View><Head title="Отправить в Gora" subtitle="Читаем…" close={close}/><ListSkeleton count={3} rowHeight={56}/></View>;
  // Nothing could be read (no files, no text): a dead end with one word, never an empty hand-off.
  const empty = !items?.length && !text;
  if (empty || !actions.length) return <View>
    <Head title="Отправить в Gora" subtitle={subtitle} close={close}/>
    {empty ? null : <Text style={s.note}>{NO_SHARE}</Text>}
    <View style={s.actions}><Button title="Закрыть" variant="secondary" onPress={close}/></View>
  </View>;

  if (step === 'folder') return <View>
    <Head title="В файлы" subtitle="Выберите папку на сервере" close={close} back={() => backRef.current()}/>
    <ScrollView style={s.chooser} contentContainerStyle={{paddingBottom: 8}} keyboardShouldPersistTaps="handled"><FolderChooser value={dir} onChange={setDir} create onNaming={setNaming}/></ScrollView>
    {problem ? <Text style={s.problem} accessibilityLiveRegion="polite">{problem}</Text> : null}
    <View style={s.actions}>
      <Button title="Загрузить сюда" icon="upload" size="lg" loading={busy === 'files'} disabled={!dir || naming} onPress={() => void upload()}/>
      {!dir ? <Text style={s.hint}>Выберите папку, чтобы загрузить файлы.</Text> : null}
    </View>
  </View>;

  if (step === 'project') return <View>
    <Head title="В проект…" subtitle={subtitle} close={close} back={() => backRef.current()}/>
    <ScrollView style={s.chooser} keyboardShouldPersistTaps="handled">
      {projectsFailed ? <View style={s.pad}><Text style={s.note}>Не удалось загрузить</Text><Button title="Повторить" variant="secondary" onPress={() => void loadProjects()}/></View>
        : !projects ? <ListSkeleton count={4} rowHeight={56}/>
        : projects.length ? projects.map((project, index) => <EnterRow key={project.id} index={index} scope="share-projects" itemKey={project.id}><HairRow first={index === 0} leading={<ProjectGlyph seed={project.id} size={32}/>} title={project.name} lines={2} chevron onPress={() => void toProject(project)} disabled={!!busy}/></EnterRow>)
        : <Text style={s.note}>Проектов пока нет</Text>}
    </ScrollView>
    {problem ? <Text style={s.problem} accessibilityLiveRegion="polite">{problem}</Text> : null}
  </View>;

  const preview = items?.length ? previewOf(items) : null;
  return <View>
    <Head title="Отправить в Gora" subtitle={subtitle} close={close}/>
    {preview ? <View style={s.items}>
      {preview.shown.map(item => <View key={item.id} style={s.item}><Icon name={glyphOf(item)} size={18} color={palette.muted}/><Text numberOfLines={1} style={s.itemName}>{item.name}</Text><Text style={s.itemSize}>{fileSize(item.size)}</Text></View>)}
      {preview.rest > 0 ? <Text style={s.itemSize}>и ещё {preview.rest}</Text> : null}
    </View> : text ? <View style={s.items}><Text numberOfLines={3} style={s.itemName}>{textGist(text, 220)}</Text></View> : null}
    {actions.map((action, index) => <EnterRow key={action.id} index={index} scope="share-actions" itemKey={action.id}>
      <HairRow first={index === 0} icon={action.icon} title={action.title} line={action.line} lines={2} lineLines={2} chevron disabled={!!busy} onPress={() => choose(action.id)} trailing={busy === action.id ? <Text style={s.itemSize}>…</Text> : undefined}/>
    </EnterRow>)}
    {problem ? <Text style={s.problem} accessibilityLiveRegion="polite">{problem}</Text> : null}
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1},
  sheet: {position: 'absolute', left: 8, right: 8, bottom: 8, borderRadius: 28, backgroundColor: palette.surface, paddingBottom: 12, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, boxShadow: '0px -6px 32px rgba(16,24,40,0.22)'},
  grabZone: {alignItems: 'center', paddingTop: 10, paddingBottom: 4},
  grabber: {width: 40, height: 5, borderRadius: 3, backgroundColor: palette.lineStrong},
  head: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8},
  titles: {flex: 1, minWidth: 0},
  title: {fontSize: 19, lineHeight: 24, fontWeight: '700', letterSpacing: -.3, color: palette.ink},
  subtitle: {fontSize: 13, lineHeight: 18, color: palette.muted},
  round: {width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.tinted},
  connect: {paddingBottom: 6},
  note: {fontSize: 15, lineHeight: 21, color: palette.muted, paddingHorizontal: 18, paddingVertical: 10},
  problem: {fontSize: 14, lineHeight: 20, color: palette.danger, paddingHorizontal: 18, paddingTop: 8},
  hint: {fontSize: 13, color: palette.muted},
  pad: {gap: 8, paddingHorizontal: 16, paddingVertical: 8},
  actions: {gap: 8, paddingHorizontal: 16, paddingTop: 8},
  items: {marginHorizontal: 16, marginBottom: 4, paddingVertical: 8, gap: 6},
  item: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28},
  itemName: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.ink},
  itemSize: {fontSize: 12, color: palette.muted, fontVariant: ['tabular-nums']},
  chooser: {maxHeight: 320, paddingHorizontal: 16},
});
