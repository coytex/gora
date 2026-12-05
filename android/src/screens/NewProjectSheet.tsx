import React, {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Button, ProgressBar, Segmented, Sheet, TextField, useToast} from '../ui';
import {StillRunning, createFailureText, createProject, looksLikeGitUrl, progressText, projectTarget, repoAccessProblem, repoName, type CreateDone, type ProjectTarget} from '../gora/new-project';
import {PressableText} from '../components/PressableText';

type Tab = 'empty' | 'git';
export const GIT_ADDRESS_ERROR = 'Нужен адрес репозитория: https://…';
export const REPO_ACCESS_TEXT = 'Нужен доступ к репозиторию';
export const SERVER_KEYS_LINK = 'Ключи сервера';
export const OFFLINE_CAPTION = 'Нет связи';
export const PROJECT_CAPTION = 'Папка на сервере со своим главным чатом и агентами';

/**
 * 2.0.0-beta.38 «Новый проект»: «Пустой» (a folder with README and git init in «Проекты» on the server) or «Из Git» (a clone on the server);
 * area A10 (plan 2.0): it is the second segment of the «Создать» sheet (CreateSheet) and still works alone as `NewProjectSheet`.
 * The project's folder lands in the server's «Проекты»; nothing on the phone is uploaded. Closing while a clone runs is fine: `onReady`
 * still fires (the screen shows «Проект готов · Открыть»). Returns the body and the footer separately so the host sheet places them.
 */
export function useNewProjectForm({visible, onClose, onReady, offline = false, onServerKeys}: {visible: boolean; onClose: () => void; onReady: (project: CreateDone, opened: boolean) => void; offline?: boolean; /** «Ключи сервера» under the access error; none: the link is not shown */ onServerKeys?: () => void}) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('empty'), [name, setName] = useState(''), [url, setUrl] = useState(''), [gitName, setGitName] = useState('');
  const [preview, setPreview] = useState<ProjectTarget | null>(null), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState(''), [percent, setPercent] = useState<number | null>(null), [access, setAccess] = useState(false);
  const shown = useRef(visible); shown.current = visible;
  const running = !!busy;
  useEffect(() => {if (visible && !running) {setError(''); setAccess(false); setPercent(null);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  // What folder the name becomes (and whether it is taken), asked 300 ms after typing stops.
  useEffect(() => {
    if (!visible || tab !== 'empty' || !name.trim()) {setPreview(null); return;}
    let live = true;
    const timer = setTimeout(() => {void projectTarget(name).then(value => {if (live) setPreview(value);});}, 300);
    return () => {live = false; clearTimeout(timer);};
  }, [name, tab, visible]);

  async function create() {
    if (running) return;
    const git = tab === 'git';
    if (git && !looksLikeGitUrl(url)) {setError(GIT_ADDRESS_ERROR); setAccess(false); return;}
    setError(''); setAccess(false); setBusy(git ? 'Клонирую…' : 'Создаю…'); setPercent(null);
    try {
      const done = await createProject({name: git ? gitName : name, source: git ? {kind: 'git', url} : {kind: 'empty'}}, {
        onProgress: status => {setBusy(progressText(status)); setPercent(status.percent);},
      });
      setBusy(null); setName(''); setUrl(''); setGitName(''); setPreview(null);
      const opened = shown.current;
      if (opened) onClose();
      onReady(done, opened);
    } catch (failure) {
      setBusy(null);
      if (failure instanceof StillRunning) {toast.show(failure.message, 'info'); onClose(); return;}
      const text = createFailureText(failure), denied = git && repoAccessProblem(failure);
      if (shown.current) {setError(denied ? REPO_ACCESS_TEXT : text); setAccess(!!denied);} else toast.show(denied ? REPO_ACCESS_TEXT : text, 'error');
    }
  }
  const emptyBlocked = !name.trim() || !!preview?.exists || !!preview?.error;
  const footer = <View style={s.footer}>
    {running ? <View style={s.progress}><Text style={s.progressText}>{busy}</Text><ProgressBar value={percent ?? 30} color={percent == null ? palette.accentSoft : palette.accent}/></View> : null}
    {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
    {access && onServerKeys ? <PressableText label={SERVER_KEYS_LINK} onPress={onServerKeys}/> : null}
    {offline && !running ? <Text style={s.hint}>{OFFLINE_CAPTION}</Text> : null}
    <Button title={running ? tab === 'git' ? 'Клонирую…' : 'Создаю…' : 'Создать'} icon="check" size="lg" loading={running}
      disabled={running || offline || (tab === 'empty' ? emptyBlocked : !url.trim())} onPress={() => void create()}/>
    {running ? <Text style={s.hint}>Можно закрыть — проект появится в списке, когда будет готов.</Text> : null}
  </View>;
  const body = <View>
    <Text style={s.hint}>{PROJECT_CAPTION}</Text>
    <View style={s.gap}><Segmented<Tab> options={[{value: 'empty', label: 'Пустой'}, {value: 'git', label: 'Из Git'}]} value={tab} onChange={value => {if (!running) {setTab(value); setError(''); setAccess(false);}}}/></View>
    {tab === 'empty' ? <View style={s.body}>
      <TextField label="Название" value={name} onChangeText={setName} placeholder="Например, Сайт студии" maxLength={120} autoFocus={!onServerKeys} editable={!running} onSubmitEditing={() => {if (!emptyBlocked) void create();}}/>
      {preview?.exists ? <Text style={s.warn}>Папка «{preview.folderName}» уже есть. Выберите другое название.</Text>
        : preview?.error ? <Text style={s.warn}>{preview.error}</Text>
        : preview?.folderName ? <Text style={s.hint}>Папка: {preview.rootLabel}/{preview.folderName}</Text> : null}
    </View> : <View style={s.body}>
      <TextField label="Адрес репозитория" value={url} onChangeText={setUrl} placeholder="https://github.com/владелец/проект.git" autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={2048} editable={!running}/>
      <TextField label="Название (по желанию)" value={gitName} onChangeText={setGitName} placeholder={repoName(url) || 'Как у репозитория'} maxLength={120} editable={!running}/>
    </View>}
  </View>;
  return {body, footer, running};
}

/** The sheet alone (no «Беседа» segment): kept for places that only make a project. */
export function NewProjectSheet({visible, onClose, onReady, offline, onServerKeys}: {visible: boolean; onClose: () => void; onReady: (project: CreateDone, opened: boolean) => void; offline?: boolean; onServerKeys?: () => void}) {
  const form = useNewProjectForm({visible, onClose, onReady, offline, onServerKeys});
  return <Sheet visible={visible} onClose={onClose} title="Новый проект" footer={form.footer}>{form.body}</Sheet>;
}

const s = StyleSheet.create({
  body: {gap: 8, marginTop: 12},
  gap: {marginTop: 12},
  footer: {gap: 8},
  progress: {gap: 6},
  progressText: {fontSize: 14, color: palette.text},
  hint: {fontSize: 13, lineHeight: 18, color: palette.muted, marginTop: 4},
  warn: {fontSize: 13, lineHeight: 18, color: palette.warning},
  error: {fontSize: 14, lineHeight: 20, color: palette.danger},
});
