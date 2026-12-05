import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate} from '../../api';
import {Icon} from '../../icons';
import {animateLayout} from '../../motion';
import {FadeIn} from '../../components/Skeleton';
import {SlidingChips} from '../../components/SlidingChips';
import {call} from '../../native';
import {BRANCH_CHIPS, branchChoices, createConversation, isGitList, visibleBranches, type BranchChoice} from '../../gora/chat-create';
import type {BranchList} from '../../gora/contracts';
import {markFreshEmpty} from '../../gora/fresh-chats';
import {writeFailureText} from '../../gora/write-error';
import {palette} from '../../theme';
import {Button, Segmented, Sheet} from '../../ui';
import {SkeletonBlock} from '../../components/Skeleton';
import {OFFLINE_CAPTION, useNewProjectForm} from '../NewProjectSheet';
import type {CreateDone} from '../../gora/new-project';

export type CreateSegment = 'chat' | 'project';
export type ProjectChoice = {id: string; name: string; path?: string};
/** The project a conversation was last started in and the segment last used, kept for the app run (A08, A09). */
let lastProjectId: string | null = null, lastSegment: CreateSegment = 'chat';

/** Branches of a project folder: one call per folder, remembered for the run; a failure is retried by the person («Повторить»). */
const branchCache = new Map<string, BranchList>();
export const resetCreateMemory = () => {lastProjectId = null; lastSegment = 'chat'; branchCache.clear();};
type BranchState = {status: 'idle' | 'loading' | 'ready' | 'error'; list: BranchList | null};
function useBranches(path: string | undefined, enabled: boolean) {
  const [state, setState] = useState<BranchState>({status: 'idle', list: null}), [round, setRound] = useState(0);
  useEffect(() => {
    if (!enabled || !path) {setState({status: 'idle', list: null}); return;}
    const known = branchCache.get(path);
    if (known && round === 0) {setState({status: 'ready', list: known}); return;}
    let live = true;
    setState({status: 'loading', list: null});
    void call<BranchList>('changes.getBranches', {worktreePath: path}).then(list => {if (!live) return; branchCache.set(path, list); setState({status: 'ready', list});}).catch(() => {if (live) setState({status: 'error', list: null});});
    return () => {live = false;};
  }, [path, enabled, round]);
  return {...state, retry: () => setRound(value => value + 1)};
}

/**
 * «Новая беседа» (A09): where to keep it (project chips; one project is a line, none is a hint), the Git branch to base it on (only for
 * a project that is a git repository; «Основа: main ›» opens the chips in place, with a search over eight), and «Создать». The
 * conversation starts in agent mode and is named after its first answer. Returns body and footer for the host sheet.
 */
export function useChatForm({visible, active, projects, defaultProjectId, offline, onCreated, onNewProject}: {visible: boolean; active: boolean; projects: ProjectChoice[]; defaultProjectId: string | null; offline: boolean; onCreated: (chatId: string) => void; onNewProject: () => void}) {
  const [projectId, setProjectId] = useState<string | null>(null), [order, setOrder] = useState<string[]>([]);
  const [open, setOpen] = useState(false), [picked, setPicked] = useState<string | null>(null), [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  // Opening: the last project of this run, else the freshest conversation's project, else the first; that one is the first chip.
  useEffect(() => {
    if (!visible) return;
    const ids = projects.map(project => project.id);
    const first = (lastProjectId && ids.includes(lastProjectId) ? lastProjectId : defaultProjectId && ids.includes(defaultProjectId) ? defaultProjectId : ids[0]) ?? null;
    setProjectId(first); setOrder(first ? [first, ...ids.filter(id => id !== first)] : ids);
    setOpen(false); setPicked(null); setQuery(''); setError('');
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const project = projects.find(item => item.id === projectId) ?? null;
  const branches = useBranches(project?.path, visible && active && !!project);
  const choices = useMemo(() => branchChoices(branches.list), [branches.list]);
  const git = branches.status === 'ready' && isGitList(branches.list);
  const main = choices.find(item => item.main) ?? choices[0] ?? null;
  const branch: BranchChoice | null = choices.find(item => item.name === picked) ?? main;
  const choose = (id: string) => {lastProjectId = id; setProjectId(id); setPicked(null); setOpen(false); setQuery(''); setError('');};
  async function create() {
    if (!projectId || busy) return;
    setBusy(true); setError('');
    try {
      const made = await createConversation({projectId, branch: git ? branch : null});
      lastProjectId = projectId; markFreshEmpty(made.id); invalidate('chats');
      onCreated(made.id);
    } catch (failure) {setError(writeFailureText(failure));}
    finally {setBusy(false);}
  }
  const ordered = order.map(id => projects.find(item => item.id === id)).filter((item): item is ProjectChoice => !!item);
  const shown = visibleBranches(choices, query, branch?.name ?? null);
  const body = <View style={s.body}>
    {!projects.length ? <View style={s.none}>
      <Text style={s.hint}>Проектов пока нет</Text>
      <Button title="Новый проект" icon="plus" variant="secondary" onPress={onNewProject}/>
    </View> : <>
      <Text style={s.label}>Где сохранить</Text>
      {projects.length === 1 ? <Text style={s.single}>Проект: {projects[0].name}</Text>
        : <SlidingChips options={ordered.map(item => ({value: item.id, label: item.name}))} value={projectId ?? ordered[0]?.id ?? ''} onChange={choose}/>}
      {project && branches.status === 'loading' ? <View style={s.branchLoading}><SkeletonBlock w={96} h={32} radius={16}/><SkeletonBlock w={72} h={32} radius={16}/></View> : null}
      {project && branches.status === 'error' ? <View style={s.inline}><Text style={s.hint}>Не удалось загрузить ветки · </Text><Pressable accessibilityRole="button" accessibilityLabel="Повторить" hitSlop={8} onPress={branches.retry} style={s.retry}><Text style={s.link}>Повторить</Text></Pressable></View> : null}
      {git && branch ? <View style={s.branch}>
        <Text style={s.label}>Git-ветка</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Основа: ${branch.name}`} accessibilityState={{expanded: open}} onPress={() => {animateLayout(); setOpen(value => !value);}} style={s.branchRow}>
          <Text numberOfLines={1} style={s.branchText}>Основа: {branch.name}</Text>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={18} color={palette.muted}/>
        </Pressable>
        {open ? <FadeIn>
          {choices.length > BRANCH_CHIPS ? <View style={s.search}><Icon name="search" size={16} color={palette.muted}/><TextInput accessibilityLabel="Найти ветку" value={query} onChangeText={setQuery} placeholder="Найти ветку" placeholderTextColor={palette.muted} autoCapitalize="none" autoCorrect={false} style={s.searchInput}/></View> : null}
          {shown.length ? <SlidingChips options={shown.map(item => ({value: item.name, label: item.name}))} value={branch.name} onChange={name => setPicked(name)}/> : <Text style={s.hint}>Ничего не найдено</Text>}
          {!branch.main ? <Text style={s.hint}>Беседа получит свою копию на этой ветке.</Text> : null}
        </FadeIn> : null}
      </View> : null}
    </>}
  </View>;
  const footer = <View style={s.footer}>
    {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
    {offline ? <Text style={s.hint}>{OFFLINE_CAPTION}</Text> : null}
    <Button title="Создать" icon="check" size="lg" loading={busy} disabled={!projectId || offline} onPress={() => void create()}/>
  </View>;
  return {body, footer};
}

/**
 * «Создать» (A08): one sheet for «Беседа» and «Проект», no intermediate list. The segment last used is remembered; switching it
 * cross-fades the form and the sheet's height changes with `smooth`.
 */
export function CreateSheet({visible, start, onClose, projects, defaultProjectId, offline, onConversation, onProject, onServerKeys}: {visible: boolean; start: CreateSegment | null; onClose: () => void; projects: ProjectChoice[]; defaultProjectId: string | null; offline: boolean; onConversation: (chatId: string) => void; onProject: (project: CreateDone, opened: boolean) => void; onServerKeys?: () => void}) {
  const [segment, setSegmentState] = useState<CreateSegment>(lastSegment);
  const opened = useRef(false);
  useEffect(() => {if (visible && !opened.current) {opened.current = true; if (start) setSegmentState(start);} if (!visible) opened.current = false;}, [visible, start]);
  const setSegment = useCallback((value: CreateSegment) => {animateLayout(); lastSegment = value; setSegmentState(value);}, []);
  const project = useNewProjectForm({visible: visible && segment === 'project', onClose, onReady: onProject, offline, onServerKeys});
  const chat = useChatForm({visible, active: segment === 'chat', projects, defaultProjectId, offline, onCreated: id => {onClose(); onConversation(id);}, onNewProject: () => setSegment('project')});
  return <Sheet visible={visible} onClose={onClose} title="Создать" footer={segment === 'chat' ? chat.footer : project.footer}>
    <Segmented<CreateSegment> options={[{value: 'chat', label: 'Беседа'}, {value: 'project', label: 'Проект'}]} value={segment} onChange={setSegment}/>
    <FadeIn key={segment}>{segment === 'chat' ? chat.body : project.body}</FadeIn>
  </Sheet>;
}

const s = StyleSheet.create({
  body: {gap: 8, marginTop: 14},
  label: {fontSize: 13, fontWeight: '600', color: palette.muted, marginBottom: 4},
  single: {fontSize: 16, color: palette.ink, minHeight: 36},
  hint: {fontSize: 13, lineHeight: 18, color: palette.muted},
  none: {gap: 10, alignItems: 'flex-start'},
  branch: {marginTop: 8, gap: 8},
  branchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  branchText: {flex: 1, fontSize: 16, color: palette.ink},
  branchLoading: {flexDirection: 'row', gap: 8, marginTop: 8},
  inline: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap'},
  retry: {minHeight: 44, justifyContent: 'center'},
  link: {fontSize: 13, fontWeight: '600', color: palette.accent},
  search: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, marginBottom: 8, borderRadius: 8, backgroundColor: palette.surfaceAlt},
  searchInput: {flex: 1, minHeight: 44, color: palette.ink, fontSize: 15, paddingVertical: 6},
  footer: {gap: 8},
  error: {fontSize: 14, lineHeight: 20, color: palette.danger},
});
