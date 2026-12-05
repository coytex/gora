import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, StyleSheet, Text, TextInput, View} from 'react-native';
import {call} from '../../native';
import {palette} from '../../theme';
import {Button, Notice, Sheet, ui, useConfirm, useToast} from '../../ui';
import {HairRow} from '../../components/Rows';
import {GIT_LABELS, NO_LINK, commitSelected, hasRemote, pushLabel, runGitAction, type GitAction} from '../../gora/project-changes';
import type {GitBranchList, GitChangesStatus} from '../../gora/contracts';
import type {FolderCtx} from './git-ui';

/**
 * B14 «Коммит» (sheet): a message field (empty is allowed: Gora writes the message itself and says it in the toast) and two words, «Коммит» and
 * «Коммит и пуш». An error stays in the sheet with its first line; a push that failed after a good commit says so in a toast with «Git».
 */
export function CommitSheet({visible, onClose, ctx, branch, files, hasUpstream, onDone, onOpenGit}: {visible: boolean; onClose: () => void; ctx: FolderCtx; branch: string; files: string[]; hasUpstream: boolean; onDone: () => void; onOpenGit: () => void}) {
  const toast = useToast();
  const [message, setMessage] = useState(''), [busy, setBusy] = useState<'commit' | 'push' | null>(null), [error, setError] = useState('');
  useEffect(() => {if (visible) {setError(''); setBusy(null);}}, [visible]);
  const run = async (push: boolean) => {
    if (busy) return;
    setBusy(push ? 'push' : 'commit'); setError('');
    const outcome = await commitSelected({path: ctx.path, chatId: ctx.chatId}, files, message, push, hasUpstream);
    setBusy(null);
    if (!outcome.ok) {
      if (outcome.error === NO_LINK) toast.show(NO_LINK, 'error'); else setError(outcome.error);
      return;
    }
    setMessage(''); onClose(); onDone();
    if (outcome.pushError) toast.show(`Закоммичено, но не отправлено: ${outcome.pushError}`, 'error', {label: 'Git', onPress: onOpenGit, duration: 6000});
    else toast.show(push ? 'Закоммичено и отправлено' : `Закоммичено: ${outcome.message}`, 'success');
  };
  return <Sheet visible={visible} onClose={() => {if (!busy) onClose();}} title="Коммит" subtitle={branch}
    footer={<View style={s.buttons}>
      <View style={s.grow}><Button title="Коммит" size="lg" icon="commit" loading={busy === 'commit'} disabled={busy === 'push' || !files.length} onPress={() => void run(false)}/></View>
      <View style={s.grow}><Button title="Коммит и пуш" size="lg" variant="secondary" icon="arrow-up" loading={busy === 'push'} disabled={busy === 'commit' || !files.length} onPress={() => void run(true)}/></View>
    </View>}>
    <TextInput accessibilityLabel="Сообщение" value={message} onChangeText={setMessage} multiline autoFocus placeholder="Сообщение" placeholderTextColor={palette.subtle} selectionColor={palette.accent} editable={!busy} style={[ui.input, ui.inputMultiline, s.input]}/>
    {error ? <View style={s.notice}><Notice tone="error" text={error}/></View> : null}
  </Sheet>;
}

/**
 * B15 «Git» (sheet): bring in what is new, send, merge main, send by force (a dialog), and the way into «Ветка и PR». The result of an action is one line
 * under the title; the running action has a spinner and the others wait.
 */
export function GitSheet({visible, onClose, ctx, status, canWrite, onChanged, onBranchPr}: {visible: boolean; onClose: () => void; ctx: FolderCtx; status: GitChangesStatus | null; canWrite: boolean; onChanged: () => void; onBranchPr: () => void}) {
  const toast = useToast(), confirm = useConfirm();
  const [branches, setBranches] = useState<GitBranchList | null>(null), [running, setRunning] = useState<GitAction | null>(null), [result, setResult] = useState<{ok: boolean; text: string} | null>(null);
  useEffect(() => {
    if (!visible) return;
    setResult(null); setRunning(null);
    let alive = true;
    call<GitBranchList>('changes.getBranches', {worktreePath: ctx.path}).then(list => {if (alive) setBranches(list);}, () => {if (alive) setBranches(null);});
    return () => {alive = false;};
  }, [visible, ctx.path]);
  const defaultBranch = branches?.defaultBranch || status?.defaultBranch || 'main';
  const remote = hasRemote(branches, status);
  const act = useCallback(async (action: GitAction) => {
    if (running) return;
    setRunning(action); setResult(null);
    const outcome = await runGitAction(action, {path: ctx.path, chatId: ctx.chatId}, status, defaultBranch);
    setRunning(null);
    if (!outcome.ok && outcome.text === NO_LINK) {toast.show(NO_LINK, 'error'); return;}
    setResult(outcome); onChanged();
  }, [running, ctx.path, ctx.chatId, status, defaultBranch, toast, onChanged]);
  const wait = !!running;
  const spinner = (action: GitAction) => running === action ? <ActivityIndicator size="small" color={palette.accent}/> : undefined;
  const sub = status?.branch ? `${status.branch}${status.hasUpstream === false ? '' : ` · ↑${status.pushCount ?? 0} ↓${status.pullCount ?? 0}`}` : undefined;
  return <>
    <Sheet visible={visible} onClose={() => {if (!running) onClose();}} title="Git" subtitle={sub}>
      {result ? <Text accessibilityLiveRegion="polite" style={[s.result, !result.ok && {color: palette.danger}]}>{result.text}</Text> : null}
      <View>
        {remote ? <>
          <HairRow first icon="download" title={GIT_LABELS.update} disabled={wait && running !== 'update'} trailing={spinner('update')} onPress={() => void act('update')}/>
          <HairRow icon="arrow-up" title={pushLabel(status)} disabled={wait && running !== 'push'} trailing={spinner('push')} onPress={() => void act('push')}/>
          <HairRow icon="merge" title={`Влить из ${defaultBranch}`} disabled={wait && running !== 'merge'} trailing={spinner('merge')} onPress={() => void act('merge')}/>
          <HairRow icon="alert" danger title={GIT_LABELS.force} disabled={wait && running !== 'force'} trailing={spinner('force')}
            onPress={() => confirm.ask({title: 'Отправить принудительно?', text: 'Удалённая ветка будет перезаписана.', confirm: 'Отправить принудительно', danger: true, onConfirm: () => void act('force')})}/>
        </> : <Text style={s.none}>Удалённого репозитория нет</Text>}
        <HairRow first={!remote} icon="pull-request" title="Ветка и PR" chevron disabled={wait} onPress={() => {onClose(); onBranchPr();}}/>
      </View>
      {!canWrite ? <Text style={s.none}>Этот телефон только читает</Text> : null}
    </Sheet>
    {confirm.sheet}
  </>;
}

const s = StyleSheet.create({
  buttons: {flexDirection: 'row', gap: 8, flexWrap: 'wrap'}, grow: {flexGrow: 1, flexBasis: 140, minWidth: 0},
  input: {minHeight: 96}, notice: {marginTop: 10},
  result: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingBottom: 8},
  none: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 12},
});
