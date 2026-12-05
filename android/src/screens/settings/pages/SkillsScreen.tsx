import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {byName, commandHint, cwdOf, isForeign, oneLine, pluginTag, USER, whereLabel, type Where} from '../../../gora/settings/extensions';
import type {FileCommand, FileSkill} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {read} from '../../../gora/settings/access';
import {NoAccess, Button, EmptyState, ErrorState, HairRow, LoadingState, Pill, Segmented, StateView, useToast} from '../../../ui';
import {ActionRow, NavRow, Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {ProjectChip, projectOf, useProjectRefs, WhereRow} from './ExtParts';
import {SkillEditorScreen} from './SkillEditorScreen';
import {SkillInstallSheet} from './SkillInstallSheet';
import {plural} from '../../../gora/settings/mcp';

/** C29 «Навыки и команды»: skills (instructions the agent picks up itself) and slash-commands, mine or of one project. */
export function SkillsScreen({projectPath, projectName, tab: first = 'skills'}: {projectPath?: string; projectName?: string; tab?: 'skills' | 'commands'}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), {access, can: allowed} = useSettingsAccess();
  const guard = useGuard(read('settings'), 'Навыки и команды', 'settings');
  const [where, setWhere] = useState<Where>(projectOf(projectPath, projectName)), [tab, setTab] = useState<'skills' | 'commands'>(first), [install, setInstall] = useState(false), [updating, setUpdating] = useState(false);
  const projects = useProjectRefs(active && !guard);
  const skills = useResource<FileSkill[]>(rpcPath('skills.list', cwdOf(where) ? {cwd: cwdOf(where)} : {}), {active: active && !guard, cache: false, topics: ['skills']});
  const commandsAllowed = allowed(read('chats'));
  const commands = useResource<FileCommand[]>(commandsAllowed ? rpcPath('commands.list', cwdOf(where) ? {projectPath: cwdOf(where)} : {}) : null, {active: active && !guard, cache: false, topics: ['skills']});
  const power = useResource<{installed: boolean; updatedAt: string | null}>(rpcPath('superpowers.status', {}), {active: active && !guard, cache: false, topics: ['skills']});
  const can = access.canWrite('settings') && !link.offline;
  if (guard) return guard;
  if (skills.forbidden && !skills.data) return <SettingsPage title="Навыки и команды"><NoAccess info={skills.forbidden} section="Настройки"/></SettingsPage>;
  const showCommands = commandsAllowed && !commands.forbidden, kind = tab === 'commands' && showCommands ? 'command' : 'skill';
  const list = byName(kind === 'skill' ? skills.data ?? [] : commands.data ?? []);
  const res = kind === 'skill' ? skills : commands;
  const open = (item?: FileSkill | FileCommand) => nav.push(<SkillEditorScreen kind={kind} item={item} where={where} projects={projects.list}/>);
  const updatePack = async () => {
    setUpdating(true);
    try {const answer = await rpc('superpowers.update', {}); if (answer.success) {toast.show(answer.action === 'cloned' ? 'Пакет установлен' : 'Пакет обновлён', 'success'); invalidate('skills'); void power.reload();} else toast.show(answer.action === 'busy' ? 'Обновление уже идёт' : 'Не удалось обновить пакет', 'error');}
    catch (error) {toast.show(errorText(error), 'error');} finally {setUpdating(false);}
  };
  /** After an install the new skill opens in its editor (it lands in «Мои», so the list is read for the user level). */
  const installed = async (name: string) => {
    setInstall(false); invalidate('skills');
    try {
      const fresh = await rpc('skills.list', {});
      const item = fresh.find(entry => entry.name === name && entry.source === 'user');
      void skills.reload();
      if (item) setTimeout(() => nav.push(<SkillEditorScreen kind="skill" item={item} where={USER} projects={projects.list}/>), 260);
    } catch {void skills.reload();}
  };
  const footer = access.canWrite('settings') && res.data ? <View style={st.footer}>
    <Button title={kind === 'skill' ? 'Создать навык' : 'Создать команду'} size="lg" disabled={!can} onPress={() => open()}/>
    {kind === 'skill' ? <Button title="Установить по ссылке" variant="secondary" disabled={!can} onPress={() => setInstall(true)}/> : null}
    {link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
  </View> : undefined;
  return <SettingsPage title="Навыки и команды" onRefresh={() => {void skills.reload(); void commands.reload(); void power.reload();}} refreshing={res.refreshing} footer={footer}>
    {projectPath ? <ProjectChip name={projectName ?? whereLabel(where).replace(/^Проект /, '')} onClear={() => setWhere(USER)}/> : null}
    <View style={st.seg}><Segmented value={showCommands ? tab : 'skills'} onChange={setTab} options={[{value: 'skills', label: `Навыки · ${skills.data?.length ?? '…'}`}, ...(showCommands ? [{value: 'commands' as const, label: `Команды · ${commands.data?.length ?? '…'}`}] : [])]}/></View>
    <Section><WhereRow first where={where} projects={projects.list} onChange={setWhere}/></Section>
    {kind === 'skill' && power.data ? <Section><HairRow first icon="blocks" title="Пакет Superpowers" line={power.data.installed ? `Обновлён ${(power.data.updatedAt ?? '').slice(0, 10) || 'ранее'}` : 'Не установлен'} lines={2}
      trailing={access.canWrite('settings') ? undefined : undefined}/>{access.canWrite('settings') ? <ActionRow title={updating ? 'Обновляем…' : power.data.installed ? 'Обновить' : 'Установить'} disabled={!can || updating} onPress={() => void updatePack()}/> : null}</Section> : null}
    {res.loading && !res.data ? <LoadingState rows={5} rowHeight={56}/> : null}
    {res.error && !res.data ? <ErrorState what={kind === 'skill' ? 'навыки' : 'команды'} detail={res.error} onRetry={() => void res.reload()}/> : null}
    {res.data && !list.length ? <EmptyState icon={kind === 'skill' ? 'book' : 'terminal'} title={kind === 'skill' ? 'Навыков пока нет' : 'Команд пока нет'}
      hint={kind === 'skill' ? 'Навык это инструкция, которую агент подхватывает сам, когда она нужна.' : 'Команда запускается строкой /имя в беседе.'}
      actionLabel={access.canWrite('settings') ? (kind === 'skill' ? 'Создать навык' : 'Создать команду') : undefined} onAction={can ? () => open() : undefined}/> : null}
    {list.length ? <Section>
      {list.map((item, index) => <HairRow key={`${item.source}:${item.path}`} first={index === 0} icon={kind === 'skill' ? 'book' : 'terminal'} title={kind === 'skill' ? item.name : commandHint(item as FileCommand)} line={oneLine(item.description)} lines={2}
        trailing={isForeign(item) ? <Pill label={pluginTag(item)}/> : undefined} chevron={!isForeign(item)} onPress={() => open(item)}/>)}
    </Section> : null}
    {kind === 'skill' && skills.data?.length && skills.data.length > 1 ? <Note text={`${skills.data.length} ${plural(skills.data.length, 'навык', 'навыка', 'навыков')}: ${whereLabel(where).toLowerCase()} и плагинов`}/> : null}
    {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    <SkillInstallSheet visible={install} onClose={() => setInstall(false)} onInstalled={name => void installed(name)}/>
  </SettingsPage>;
}
const st = StyleSheet.create({
  seg: {paddingHorizontal: 16, paddingVertical: 8},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
void NavRow; void StateView;
