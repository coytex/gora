import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {errorText} from '../../../native';
import {useNav} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {cwdOf, draftDiffers, draftEmpty, draftKey, nameError, pluginTag, safeName, sourceOf, USER, whereKey, type EditorDraft, type Where} from '../../../gora/settings/extensions';
import type {FileCommand, FileSkill} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {read} from '../../../gora/settings/access';
import {Button, TextField, useConfirm, useToast} from '../../../ui';
import {ActionRow, Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {RedLine} from '../parts';
import {DraftBanner, useEditorDraft, WhereRow, type ProjectRef} from './ExtParts';

/**
 * C30 «Редактор навыка/команды»: read, create or change. The name and the place are fixed once it exists. A foreign item (a plugin's)
 * is read-only. The text is kept as a draft in the app's storage while it is typed; the last save wins (the server has no revisions).
 */
export function SkillEditorScreen({kind, item, where: initialWhere, projects}: {kind: 'skill' | 'command'; item?: FileSkill | FileCommand; where: Where; projects: ProjectRef[]}) {
  const nav = useNav(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const word = kind === 'skill' ? 'навык' : 'команду', noun = kind === 'skill' ? 'навыка' : 'команды';
  const foreign = !!item && item.source === 'plugin';
  const itemWhere: Where = item ? (item.source === 'project' && initialWhere.kind === 'project' ? initialWhere : item.source === 'project' ? {kind: 'project', path: initialWhere.kind === 'project' ? initialWhere.path : '', name: ''} : USER) : initialWhere;
  const [where, setWhere] = useState<Where>(itemWhere);
  const base: EditorDraft = {name: item?.name ?? '', description: item?.description ?? '', hint: (item as FileCommand | undefined)?.argumentHint ?? '', content: item?.content ?? '', where: whereKey(itemWhere)};
  const guard = useGuard(read('settings'), item ? item.name : `Новый ${kind === 'skill' ? 'навык' : 'команда'}`, 'settings');
  const store = useEditorDraft(draftKey(kind, item ? item.path : null, itemWhere), base, !foreign && access.canWrite('settings'));
  const {draft, update} = store;
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [touched, setTouched] = useState(false);
  const can = access.canWrite('settings') && !link.offline && !foreign, readonly = foreign || !access.canWrite('settings');
  const problem = item ? undefined : nameError(draft.name);
  const needsDescription = kind === 'skill' && !draft.description.trim();
  const needsProject = where.kind === 'project' && !where.path;
  const valid = !problem && !needsDescription && !needsProject && !!draft.content.trim();
  const changed = item ? draftDiffers({...draft, where: base.where}, base) : !draftEmpty(draft);
  const fail = (error: unknown) => roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error);
  const done = (text: string) => {store.forget(); invalidate('skills'); toast.show(text, 'success'); nav.pop();};
  const submit = async () => {
    setTouched(true);
    if (!valid || !can) return;
    setBusy(true); setFailure('');
    try {
      const cwd = cwdOf(where), name = item ? item.name : safeName(draft.name);
      if (kind === 'skill') {
        if (item) await rpc('skills.update', {path: item.path, name, description: draft.description.trim(), content: draft.content, ...(item.source === 'project' ? {cwd: cwdOf(itemWhere)} : {})});
        else await rpc('skills.create', {name, description: draft.description.trim(), content: draft.content, source: sourceOf(where), ...(cwd ? {cwd} : {})});
      } else if (item) await rpc('commands.update', {path: item.path, name, description: draft.description.trim(), content: draft.content, argumentHint: draft.hint.trim() || undefined, ...(item.source === 'project' ? {projectPath: cwdOf(itemWhere)} : {})});
      else await rpc('commands.create', {name, description: draft.description.trim(), content: draft.content, argumentHint: draft.hint.trim() || undefined, source: sourceOf(where), ...(cwd ? {projectPath: cwd} : {})});
      done(item ? 'Сохранено' : kind === 'skill' ? 'Навык создан' : 'Команда создана');
    } catch (error) {setFailure(fail(error)); setBusy(false);}
  };
  const remove = () => item && confirm.ask({title: `Удалить ${noun === 'навыка' ? 'навык' : 'команду'} «${item.name}»?`, confirm: `Удалить ${word}`, danger: true, onConfirm: () => void (async () => {
    try {
      const project = item.source === 'project' ? cwdOf(itemWhere) : undefined;
      if (kind === 'skill') await rpc('skills.delete', {path: item.path, ...(project ? {cwd: project} : {})}); else await rpc('commands.delete', {path: item.path, ...(project ? {projectPath: project} : {})});
      done(kind === 'skill' ? 'Навык удалён' : 'Команда удалена');
    } catch (error) {toast.show(fail(error), 'error');}
  })()});
  if (guard) return guard;
  const footer = readonly ? undefined : <View style={st.footer}>
    {failure ? <RedLine text={failure}/> : null}{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    <Button title="Сохранить" size="lg" loading={busy} disabled={!can || !changed || (touched && !valid)} onPress={() => void submit()}/>
  </View>;
  return <SettingsPage title={item ? item.name : kind === 'skill' ? 'Новый навык' : 'Новая команда'} footer={footer} style={st.page}>
    {store.restored && !readonly ? <DraftBanner onReset={store.reset}/> : null}
    {foreign ? <Note text={`Принадлежит плагину ${pluginTag(item!).replace(/^Плагин /, '')}. Изменить можно в самом плагине`}/> : null}
    <View style={st.form}>
      <TextField label="Название" value={draft.name} onChangeText={text => update({name: text})} editable={!item && !readonly} autoCapitalize="none" autoCorrect={false} hint={item ? undefined : 'Латиница, цифры и дефисы'} error={touched || draft.name ? problem : undefined}/>
      <TextField label={kind === 'skill' ? 'Описание: когда применять' : 'Описание'} value={draft.description} onChangeText={text => update({description: text})} editable={!readonly} multiline error={touched && needsDescription ? 'Опишите, когда применять навык' : undefined}/>
      {kind === 'command' ? <TextField label="Подсказка по аргументам" value={draft.hint} onChangeText={text => update({hint: text})} editable={!readonly} autoCapitalize="none" placeholder="[файл] [цель]"/> : null}
    </View>
    <Section><WhereRow first where={where} projects={projects} locked={!!item || readonly} onChange={next => {setWhere(next); update({where: whereKey(next)});}}/></Section>
    <View style={st.form}>
      <TextField label="Содержимое" value={draft.content} onChangeText={text => update({content: text})} editable={!readonly} multiline autoCapitalize="none" autoCorrect={false} style={st.body} textAlignVertical="top" error={touched && !draft.content.trim() ? 'Добавьте текст' : undefined}/>
    </View>
    {item && access.canWrite('settings') && !foreign ? <ActionRow danger title={`Удалить ${word}`} disabled={!can} onPress={remove}/> : null}
    {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    {confirm.sheet}
  </SettingsPage>;
}
const st = StyleSheet.create({
  page: {paddingBottom: 24}, form: {paddingHorizontal: 16, paddingTop: 12, gap: 16}, body: {minHeight: 240, maxHeight: 520, fontSize: 15, lineHeight: 21},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
