import React, {useCallback, useState} from 'react';
import {Linking, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useResource} from '../../api';
import {call, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Button, LockedNote, NoAccess, ScreenHeader, ui, useConfirm, useToast} from '../../ui';
import {HairRow} from '../../components/Rows';
import {SkeletonBlock} from '../../components/Skeleton';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {PR_CONFLICT_MESSAGE, NO_LINK, branchNameProblem, gitFailureText, localBranches, mergePullRequest, prView} from '../../gora/project-changes';
import type {GitBranchList, GitHubStatus} from '../../gora/contracts';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import type {FolderCtx} from './git-ui';

export const NO_GITHUB = 'GitHub на сервере не подключён';

/**
 * B16 «Ветка и PR»: a new branch (a name, where from, «Создать ветку») and the pull request of the current branch: none yet («Создать PR» pushes the
 * branch and opens GitHub's own page for the title and text), open (the line, «Открыть PR», «Влить», «Исправить конфликты») or merged. Without GitHub on
 * the server the block says so and the branch part stays.
 */
export function BranchPrScreen({ctx, branch, canWrite, onChanged}: {ctx: FolderCtx; branch: string; canWrite: boolean; onChanged: () => void}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess();
  const branches = useResource<GitBranchList>(rpcPath('changes.getBranches', {worktreePath: ctx.path}), {active, cache: false});
  const pr = useResource<GitHubStatus | null>(rpcPath('chats.getPrStatus', {chatId: ctx.chatId}), {active, cache: false});
  const [name, setName] = useState(''), [base, setBase] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState<'branch' | 'create' | 'merge' | null>(null), [pick, setPick] = useState(false);
  const from = base || branches.data?.current || branch;
  const live = canWrite;
  const reload = useCallback(() => {void branches.reload(); void pr.reload();}, [branches, pr]);
  const fail = (text: string) => toast.show(text, 'error');
  const create = async () => {
    const value = name.trim(), bad = branchNameProblem(value);
    if (!value) {setProblem('Введите название'); return;}
    if (bad) {setProblem(bad); return;}
    setBusy('branch'); setProblem('');
    try {
      await call('changes.createBranch', {projectPath: ctx.path, branchName: value, baseBranch: from}, true);
      toast.show(`Ветка ${value} создана`, 'success'); setName(''); void branches.reload(); onChanged();
    } catch (failure) {
      const text = gitFailureText(failure);
      if (text === NO_LINK) fail(text); else setProblem(text);
    } finally {setBusy(null);}
  };
  const open = (url: string) => {void Linking.openURL(url).catch(() => fail('Не удалось открыть ссылку'));};
  const createPr = async () => {
    setBusy('create');
    try {
      const made = await call<{url: string}>('changes.createPR', {worktreePath: ctx.path}, true);
      toast.show('Ветка отправлена, страница PR откроется на GitHub', 'success');
      if (made?.url) open(made.url);
      void pr.reload(); onChanged();
    } catch (failure) {fail(gitFailureText(failure));}
    finally {setBusy(null);}
  };
  const view = prView(pr.data);
  const merge = (number: number, url: string) => confirm.ask({title: `Влить PR #${number}?`, confirm: 'Влить', onConfirm: () => void (async () => {
    setBusy('merge');
    const outcome = await mergePullRequest({path: ctx.path, chatId: ctx.chatId}, {number, url});
    setBusy(null);
    toast.show(outcome.text, outcome.ok ? 'success' : 'error');
    if (outcome.ok) {void pr.reload(); onChanged();}
  })()});
  const block = () => {
    if (pr.loading && !pr.data && !pr.error) return <View style={s.pad}><SkeletonBlock h={20} w="70%"/><SkeletonBlock h={44} style={s.gap}/></View>;
    if (pr.error && !pr.data && OFFLINE_CODES.includes(pr.code ?? '')) return <Text style={s.muted}>{NO_LINK}</Text>;
    if (!pr.data) return <Text style={s.muted}>{NO_GITHUB}</Text>;
    if (view.kind === 'none') return <View style={s.pad}><Button title="Создать PR" icon="pull-request" loading={busy === 'create'} disabled={!live || !!busy} onPress={() => void createPr()}/></View>;
    return <View style={s.pad}>
      <Text accessibilityLiveRegion="polite" style={s.prLine}>{view.line}</Text>
      {view.kind === 'open' ? <View style={s.row}>
        <View style={s.grow}><Button title="Открыть PR" icon="external" variant="secondary" onPress={() => open(view.url)}/></View>
        <View style={s.grow}>{view.conflict
          ? <Button title="Исправить конфликты" icon="merge" disabled={!live} onPress={() => ctx.ask(PR_CONFLICT_MESSAGE, true)}/>
          : <Button title="Влить" icon="merge" loading={busy === 'merge'} disabled={!live || !!busy || view.draft} onPress={() => merge(view.number, view.url)}/>}</View>
      </View> : <View style={s.row}><View style={s.grow}><Button title="Открыть PR" icon="external" variant="secondary" onPress={() => open(view.url)}/></View></View>}
    </View>;
  };
  if (!access.canRead('projects')) return <View style={ui.screen}><ScreenHeader title="Ветка и PR" subtitle={branch} back={nav.pop}/><NoAccess area="projects" section="Ветка и PR" onBack={nav.pop} onRecheck={async () => {await recheckAccess();}}/></View>;
  return <View style={ui.screen}>
    <ScreenHeader title="Ветка и PR" subtitle={branch} back={nav.pop}/>
    <ScrollView style={ui.grow} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={branches.refreshing || pr.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>
      {!live ? <LockedNote text="Этот телефон только читает"/> : null}
      <Text style={s.section}>Новая ветка</Text>
      <View style={s.pad}>
        <TextInput accessibilityLabel="Название" value={name} onChangeText={value => {setName(value); setProblem('');}} editable={live && !busy} autoCapitalize="none" autoCorrect={false} placeholder="Название" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, !!problem && ui.inputError, !live && {opacity: .5}]}/>
        {problem ? <Text accessibilityRole="alert" style={s.problem}>{problem}</Text> : null}
      </View>
      <HairRow first icon="branch" title="От" value={from} chevron disabled={!live} onPress={() => setPick(true)} label={`От: ${from}`}/>
      <View style={s.pad}><Button title="Создать ветку" icon="branch" loading={busy === 'branch'} disabled={!live || !!busy || !name.trim()} onPress={() => void create()}/></View>
      <Text style={s.section}>Pull request</Text>
      {block()}
    </ScrollView>
    <ActionSheet visible={pick} onClose={() => setPick(false)} title="Создать от" actions={localBranches(branches.data).slice(0, 60).map(item => ({label: item, selected: item === from, icon: 'branch' as const, onPress: () => setBase(item)}))}/>
    {confirm.sheet}
  </View>;
}
const s = StyleSheet.create({
  content: {paddingBottom: 48}, pad: {paddingHorizontal: 16, paddingVertical: 10, gap: 10}, gap: {marginTop: 10},
  section: {fontSize: 13, fontWeight: '600', color: palette.muted, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 4},
  problem: {fontSize: 13, lineHeight: 18, color: palette.danger}, muted: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 12},
  prLine: {fontSize: 16, lineHeight: 21, color: palette.ink}, row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8}, grow: {flexGrow: 1, flexBasis: 140, minWidth: 0},
});
