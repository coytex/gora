import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {addTag, agentSegments, byName, cwdOf, draftDiffers, draftEmpty, draftKey, groupOfAgent, MODEL_WORD, modelWord, nameError, oneLine, pluginTag, safeName, sourceOf, suggestTools, toolsText, unknownTool, USER, whereKey, type AgentGroup, type EditorDraft, type Where} from '../../../gora/settings/extensions';
import type {AgentModel, FileAgent} from '../../../gora/contracts';
import {useMcpOverview} from '../../../gora/settings/use-mcp';
import {rpc} from '../../../gora/settings/rpc';
import {read} from '../../../gora/settings/access';
import {NoAccess, Button, Chip, EmptyState, ErrorState, HairRow, LinkButton, LoadingState, Segmented, Sheet, TextField, useConfirm, useToast} from '../../../ui';
import {ActionRow, NavRow, Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {RedLine} from '../parts';
import {DraftBanner, ProjectChip, projectOf, useEditorDraft, useProjectRefs, WhereRow, type ProjectRef} from './ExtParts';

/** C32 «Свои агенты»: roles with their own instruction, model and tools. Mine, a project's, a plugin's, the built-in ones. */
export function AgentsScreen({projectPath, projectName}: {projectPath?: string; projectName?: string}) {
  const nav = useNav(), active = useScreenActive(), link = useLink(), {access} = useSettingsAccess();
  const guard = useGuard(read('chats'), 'Свои агенты', 'chats');
  const [where, setWhere] = useState<Where>(projectOf(projectPath, projectName)), [group, setGroup] = useState<AgentGroup>('mine');
  const projects = useProjectRefs(active && !guard);
  const res = useResource<FileAgent[]>(rpcPath('agents.list', cwdOf(where) ? {cwd: cwdOf(where)} : {}), {active: active && !guard, cache: false, topics: ['agents']});
  const can = access.canWrite('settings') && !link.offline;
  if (guard) return guard;
  if (res.forbidden && !res.data) return <SettingsPage title="Свои агенты"><NoAccess info={res.forbidden} section="Чаты"/></SettingsPage>;
  const agents = res.data ?? [], segments = agentSegments(agents), shownGroup = segments.some(item => item.id === group) ? group : 'mine';
  const list = byName(agents.filter(agent => groupOfAgent(agent) === shownGroup));
  const open = (agent?: FileAgent) => nav.push(<AgentEditorScreen agent={agent} where={where} projects={projects.list}/>);
  const footer = access.canWrite('settings') && res.data ? <View style={st.footer}><Button title="Создать агента" size="lg" disabled={!can} onPress={() => open()}/>{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}</View> : undefined;
  return <SettingsPage title="Свои агенты" onRefresh={() => void res.reload()} refreshing={res.refreshing} footer={footer}>
    {projectPath ? <ProjectChip name={projectName ?? (where.kind === 'project' ? where.name : '')} onClear={() => setWhere(USER)}/> : null}
    <Section><WhereRow first where={where} projects={projects.list} onChange={setWhere}/></Section>
    {segments.length > 1 ? <View style={st.seg}><Segmented value={shownGroup} onChange={setGroup} options={segments.map(item => ({value: item.id, label: item.label}))}/></View> : null}
    {res.loading && !res.data ? <LoadingState rows={4} rowHeight={56}/> : null}
    {res.error && !res.data ? <ErrorState what="агентов" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {res.data && !list.length ? <EmptyState icon="bot" title={shownGroup === 'mine' ? 'Своих агентов нет' : 'Здесь пусто'} hint={shownGroup === 'mine' ? 'Агент это роль со своей инструкцией и моделью. Попросите прямо: «позови ревьюера».' : undefined}
      actionLabel={shownGroup === 'mine' && access.canWrite('settings') ? 'Создать агента' : undefined} onAction={can ? () => open() : undefined}/> : null}
    {list.length ? <Section>{list.map((agent, index) => <HairRow key={`${agent.source}:${agent.path}`} first={index === 0} icon="bot" title={agent.name} line={oneLine(agent.description)} lines={2} value={modelWord(agent.model)} chevron onPress={() => open(agent)}/>)}</Section> : null}
    {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
  </SettingsPage>;
}

const MODELS: AgentModel[] = ['inherit', 'sonnet', 'opus', 'haiku'];
/** C33 «Редактор агента»: name, when to call it, model, tools, place, the instruction. A plugin's or a built-in agent is read-only. */
export function AgentEditorScreen({agent, where: initialWhere, projects}: {agent?: FileAgent; where: Where; projects: ProjectRef[]}) {
  const nav = useNav(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const foreign = !!agent && (agent.source === 'plugin' || !!agent.builtin);
  const itemWhere: Where = agent ? (agent.source === 'project' ? initialWhere : USER) : initialWhere;
  const [where, setWhere] = useState<Where>(itemWhere), [toolsOpen, setToolsOpen] = useState(false);
  const base: EditorDraft = {name: agent?.name ?? '', description: agent?.description ?? '', hint: '', content: agent?.prompt ?? '', where: whereKey(itemWhere), model: agent?.model ?? 'inherit', tools: agent?.tools ?? [], disallowed: agent?.disallowedTools ?? []};
  const guard = useGuard(read('chats'), agent ? agent.name : 'Новый агент', 'chats');
  const store = useEditorDraft(draftKey('agent', agent ? agent.name : null, itemWhere), base, !foreign && access.canWrite('settings'));
  const {draft, update} = store;
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [touched, setTouched] = useState(false);
  const can = access.canWrite('settings') && !link.offline && !foreign, readonly = foreign || !access.canWrite('settings');
  const problem = agent ? undefined : nameError(draft.name), needsProject = where.kind === 'project' && !where.path;
  const valid = !problem && !!draft.description.trim() && !!draft.content.trim() && !needsProject;
  const changed = agent ? draftDiffers({...draft, where: base.where}, base) : !draftEmpty(draft);
  const fail = (error: unknown) => roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error);
  const done = (text: string) => {store.forget(); invalidate('agents'); toast.show(text, 'success'); nav.pop();};
  const submit = async () => {
    setTouched(true);
    if (!valid || !can) return;
    setBusy(true); setFailure('');
    try {
      const name = agent ? agent.name : safeName(draft.name), cwd = cwdOf(agent ? itemWhere : where), shared = {description: draft.description.trim(), prompt: draft.content, tools: draft.tools?.length ? draft.tools : undefined, disallowedTools: draft.disallowed?.length ? draft.disallowed : undefined, model: draft.model, source: sourceOf(agent ? itemWhere : where), ...(cwd ? {cwd} : {})};
      if (agent) await rpc('agents.update', {originalName: agent.name, name, ...shared}); else await rpc('agents.create', {name, ...shared});
      done(agent ? 'Сохранено' : 'Агент создан');
    } catch (error) {setFailure(fail(error)); setBusy(false);}
  };
  const remove = () => agent && confirm.ask({title: `Удалить агента «${agent.name}»?`, confirm: 'Удалить агента', danger: true, onConfirm: () => void (async () => {
    try {const cwd = cwdOf(itemWhere); await rpc('agents.delete', {name: agent.name, source: agent.source === 'project' ? 'project' : 'user', ...(cwd ? {cwd} : {})}); done('Агент удалён');} catch (error) {toast.show(fail(error), 'error');}
  })()});
  if (guard) return guard;
  const footer = readonly ? undefined : <View style={st.footer}>
    {failure ? <RedLine text={failure}/> : null}{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    <Button title="Сохранить" size="lg" loading={busy} disabled={!can || !changed || (touched && !valid)} onPress={() => void submit()}/>
  </View>;
  return <SettingsPage title={agent ? agent.name : 'Новый агент'} footer={footer}>
    {store.restored && !readonly ? <DraftBanner onReset={store.reset}/> : null}
    {foreign ? <Note text={agent?.builtin ? 'Встроенный агент Gora. Изменить его нельзя' : `Принадлежит плагину ${pluginTag(agent!).replace(/^Плагин /, '')}. Изменить можно в самом плагине`}/> : null}
    <View style={st.form}>
      <TextField label="Название" value={draft.name} onChangeText={text => update({name: text})} editable={!agent && !readonly} autoCapitalize="none" autoCorrect={false} hint={agent ? undefined : 'Латиница, цифры и дефисы'} error={touched || draft.name ? problem : undefined}/>
      <TextField label="Описание: когда звать этого агента" value={draft.description} onChangeText={text => update({description: text})} editable={!readonly} multiline error={touched && !draft.description.trim() ? 'Опишите, когда звать агента' : undefined}/>
      <View style={st.block}><Text style={st.label}>Модель</Text>
        <Segmented value={(draft.model ?? 'inherit') as AgentModel} onChange={model => update({model})} options={MODELS.map(model => ({value: model, label: MODEL_WORD[model]}))}/></View>
    </View>
    <Section>
      <NavRow first title="Инструменты" line={toolsText(draft.tools, draft.disallowed)} onPress={() => setToolsOpen(true)}/>
      <WhereRow where={where} projects={projects} locked={!!agent || readonly} onChange={next => {setWhere(next); update({where: whereKey(next)});}}/>
    </Section>
    <View style={st.form}>
      <TextField label="Инструкция" value={draft.content} onChangeText={text => update({content: text})} editable={!readonly} multiline autoCapitalize="none" autoCorrect={false} style={st.body} textAlignVertical="top" error={touched && !draft.content.trim() ? 'Добавьте инструкцию' : undefined}/>
    </View>
    {agent && access.canWrite('settings') && !foreign ? <ActionRow danger title="Удалить агента" disabled={!can} onPress={remove}/> : null}
    {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    <ToolsSheet visible={toolsOpen} allow={draft.tools ?? []} deny={draft.disallowed ?? []} readonly={readonly} onClose={() => setToolsOpen(false)} onChange={(allow, deny) => update({tools: allow, disallowed: deny})}/>
    {confirm.sheet}
  </SettingsPage>;
}

/** «Разрешены только» and «Запрещены»: tags typed by hand, with the built-in names and the tools of MCP servers to pick from. An unknown name is flagged, not refused. */
function ToolsSheet({visible, allow, deny, readonly, onClose, onChange}: {visible: boolean; allow: string[]; deny: string[]; readonly: boolean; onClose: () => void; onChange: (allow: string[], deny: string[]) => void}) {
  const mcp = useMcpOverview(visible);
  const known = suggestTools(mcp.servers.filter(server => server.tools?.length).map(server => ({server: server.ref.name, tools: server.tools!.map(tool => tool.name)})));
  return <Sheet visible={visible} onClose={onClose} title="Инструменты">
    <View style={st.sheet}>
      <TagList title="Разрешены только" empty="Пусто: можно всё" tags={allow} known={known} readonly={readonly} onChange={tags => onChange(tags, deny)}/>
      <TagList title="Запрещены" empty="Ничего не запрещено" tags={deny} known={known} readonly={readonly} onChange={tags => onChange(allow, tags)}/>
    </View>
  </Sheet>;
}
function TagList({title, empty, tags, known, readonly, onChange}: {title: string; empty: string; tags: string[]; known: string[]; readonly: boolean; onChange: (tags: string[]) => void}) {
  const [text, setText] = useState('');
  const add = (tag: string) => {onChange(addTag(tags, tag)); setText('');};
  const suggestions = known.filter(name => !tags.includes(name) && (!text.trim() || name.toLowerCase().includes(text.trim().toLowerCase()))).slice(0, 8);
  return <View style={st.block}>
    <Text style={st.label}>{title}</Text>
    {tags.length ? <View style={st.tags}>{tags.map(tag => <View key={tag} style={st.tagBox}><Chip label={readonly ? tag : `${tag}  ×`} selected onPress={readonly ? undefined : () => onChange(tags.filter(item => item !== tag))}/>{unknownTool(tag, known) && known.length ? <Text style={st.warn}>Такого инструмента не нашли</Text> : null}</View>)}</View> : <Text style={st.hint}>{empty}</Text>}
    {readonly ? null : <>
      <TextField value={text} onChangeText={setText} placeholder="Имя инструмента" autoCapitalize="none" autoCorrect={false} accessibilityLabel={`${title}: имя инструмента`} onSubmitEditing={() => add(text)}/>
      <LinkButton title="Добавить" onPress={() => add(text)}/>
      {suggestions.length ? <View style={st.tags}>{suggestions.map(name => <Chip key={name} label={name} onPress={() => add(name)}/>)}</View> : null}
    </>}
  </View>;
}
const st = StyleSheet.create({
  seg: {paddingHorizontal: 16, paddingVertical: 8}, form: {paddingHorizontal: 16, paddingTop: 12, gap: 16}, block: {gap: 8}, label: {fontSize: 14, lineHeight: 19, fontWeight: '600', color: palette.text},
  body: {minHeight: 240, maxHeight: 520, fontSize: 15, lineHeight: 21}, sheet: {gap: 20, paddingBottom: 8}, hint: {fontSize: 13, lineHeight: 18, color: palette.muted}, warn: {fontSize: 12, color: palette.warning},
  tags: {flexDirection: 'row', flexWrap: 'wrap', gap: 8}, tagBox: {gap: 2},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
