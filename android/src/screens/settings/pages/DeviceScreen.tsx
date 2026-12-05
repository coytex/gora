import React, {useCallback, useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {errorText} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {roleForbidden, type DeviceArea} from '../../../gora/device-access';
import {isOwner, read} from '../../../gora/settings/access';
import {disconnectThisPhone, SERVER_NOT_TOLD} from '../../../gora/settings/disconnect';
import {AREA_ROWS, FILE_SCOPES, LEVEL_OPTIONS, LEVEL_WORDS, REVOKE_TEXT, ROLE_HELP, ROLE_ORDER, SELF_CHANGE_NOTE, deviceHeaderLine, fileScopeLabel, normalizePermissions, permissionsEqual, revokeTitle, roleBody, roleChange, roleLabel, setArea, type DeviceRow, type Permissions} from '../../../gora/settings/devices';
import {rpc} from '../../../gora/settings/rpc';
import {useDevices} from '../../../gora/settings/use-devices';
import {PRESET_AREAS} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {ActionSheet, Button, Segmented, Sheet, TextField, useConfirm, useToast, ResourceView} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {ActionRow, InfoRow, NavRow, Note, NEEDS_LINK, Rule, Section, SettingsPage, useLink, useSettingsAccess} from '../kit';
import {AccessLogScreen} from './AccessLogScreen';

const DEFAULT_CUSTOM: Permissions = normalizePermissions(PRESET_AREAS.projects, 'files-and-projects');
const writeFailure = (failure: unknown) => roleForbidden(failure) ? 'Недостаточно прав: нужно «Устройства» — полный доступ' : errorText(failure);

/**
 * C07 «Устройство»: the name, the role and its rights, «Закрыть сеансы», the log of the device and the dangerous action at the bottom:
 * «Отозвать устройство» for another device, «Отключить этот телефон» for this one (the only place of the app for it). A role without
 * «Устройства» opens only this phone, reduced to that one action, so the server can be forgotten under any role.
 */
export function DeviceScreen({deviceId, self = false}: {deviceId?: string; self?: boolean} = {}) {
  const nav = useNav(), toast = useToast(), link = useLink(), active = useScreenActive(), confirm = useConfirm(), {can} = useSettingsAccess();
  const readable = can(read('devices'));
  const {devices, source} = useDevices(readable, active);
  const row = devices?.active.find(item => deviceId ? item.id === deviceId : item.current) ?? null;
  const isSelf = self || !!row?.current;
  const owner = isOwner() && !link.offline && !!row && !!devices?.detailed;
  const [menu, setMenu] = useState<'role' | 'scope' | null>(null), [renaming, setRenaming] = useState(false), [name, setName] = useState('');
  const [warn, setWarn] = useState<string | null>(null), [open, setOpen] = useState(false), [leaving, setLeaving] = useState(false);
  const [draft, setDraft] = useState<Permissions>(DEFAULT_CUSTOM), [saving, setSaving] = useState<'idle' | 'busy' | 'done'>('idle');
  const key = row?.permissions ? JSON.stringify(row.permissions) : '';
  useEffect(() => {if (row?.permissions) setDraft(row.permissions);}, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {if (doneTimer.current) clearTimeout(doneTimer.current);}, []);
  const dirty = !!row && row.preset === 'custom' && !permissionsEqual(draft, row.permissions);

  const write = useCallback(async <T,>(run: () => Promise<T>): Promise<{ok: true; value: T} | {ok: false}> => {
    try {const value = await run(); invalidate('devices', 'summary'); return {ok: true, value};}
    catch (failure) {toast.show(writeFailure(failure), 'error'); return {ok: false};}
  }, [toast]);

  const saveRights = useCallback(async () => {
    if (!row) return;
    setSaving('busy');
    const result = await write(() => rpc('runtime.access.setRole', {deviceId: row.id, role: roleBody('custom', draft)}));
    setSaving(result.ok ? 'done' : 'idle');
    if (result.ok) {if (doneTimer.current) clearTimeout(doneTimer.current); doneTimer.current = setTimeout(() => setSaving('idle'), 1200);}
  }, [row, draft, write]);
  // Back with unsaved rights leaves them unapplied and says so, with the way to apply them (§0.2).
  const pending = useRef({dirty, save: saveRights}); pending.current = {dirty, save: saveRights};
  useEffect(() => () => {if (pending.current.dirty) toast.show('Изменения не сохранены', 'info', {label: 'Сохранить', onPress: () => void pending.current.save(), duration: 5000});}, []); // eslint-disable-line react-hooks/exhaustive-deps

  const applyRole = async (preset: string) => {
    if (!row) return;
    setWarn(null);
    await write(() => rpc('runtime.access.setRole', {deviceId: row.id, role: roleBody(preset, preset === 'custom' ? (row.preset === 'owner' ? null : row.permissions) : null)}));
  };
  const pickRole = (preset: string) => {
    if (!row) return;
    const change = roleChange({row, next: preset, ownerCount: devices?.ownerCount ?? null});
    if (change.kind === 'none') return;
    if (change.kind === 'blocked') {setWarn(change.reason); return;}
    if (change.kind === 'confirm') {confirm.ask({title: change.title, text: change.text, confirm: change.confirm, danger: row.current, onConfirm: () => void applyRole(preset)}); return;}
    void applyRole(preset);
  };
  const saveName = async () => {
    if (!row) return;
    const result = await write(() => rpc('runtime.access.rename', {deviceId: row.id, label: name.trim()}));
    if (result.ok) setRenaming(false);
  };
  const closeSessions = async () => {if (row && (await write(() => rpc('runtime.access.disconnect', {deviceId: row.id}))).ok) toast.show('Сеансы закрыты', 'success');};
  const revoke = () => row && confirm.ask({title: revokeTitle(row), text: REVOKE_TEXT, confirm: 'Отозвать устройство', danger: true, onConfirm: () => void (async () => {
    if ((await write(() => rpc('runtime.access.revokeDevice', {deviceId: row.id}))).ok) {toast.show('Устройство отозвано', 'success'); nav.pop();}
  })()});

  const title = isSelf ? (row ? `${row.label}` : 'Этот телефон') : row?.label ?? 'Устройство';
  const subtitle = row ? deviceHeaderLine(row) : isSelf ? 'Это устройство' : undefined;
  const body = (device: DeviceRow | null) => <>
    {device ? <>
      <Section>
        {owner ? <NavRow first icon="edit" title="Название" line={device.label} onPress={() => {setName(device.label); setRenaming(true);}}/> : <InfoRow first icon="edit" title="Название" line={device.label}/>}
        {owner ? <NavRow icon="user" title="Роль" line={roleLabel(device.preset)} tone={warn ? 'warning' : 'muted'} onPress={() => setMenu('role')}/> : <InfoRow icon="user" title="Роль" line={device.preset ? roleLabel(device.preset) : undefined} value={device.preset ? undefined : '–'}/>}
        {warn ? <Note text={warn}/> : null}
        {!owner && link.offline ? <Note text={NEEDS_LINK}/> : null}
      </Section>
      {device.preset && devices?.detailed ? <Rights device={device} draft={draft} editable={owner && device.preset === 'custom' && !device.current} onChange={(area, level) => setDraft(value => setArea(value, area, level))} onScope={() => setMenu('scope')} open={open} onOpen={() => setOpen(value => !value)} self={device.current}/> : null}
      <Section>
        {owner ? <ActionRow first title="Закрыть сеансы" onPress={() => void closeSessions()}/> : null}
        {readable ? <NavRow first={!owner} icon="list" title="Журнал этого устройства" onPress={() => nav.push(<AccessLogScreen deviceId={device.id} deviceName={device.label}/>)}/> : null}
      </Section>
      {!owner && !link.offline && devices?.detailed ? <Note text="Только просмотр: менять может владелец"/> : null}
    </> : null}
    <Rule/>
    <Section>
      {isSelf ? <ActionRow first danger title="Отключить этот телефон" onPress={() => setLeaving(true)}/> : owner ? <ActionRow first danger title="Отозвать устройство" onPress={revoke}/> : null}
    </Section>
  </>;
  const noRead = !readable || !!source.forbidden;
  return <SettingsPage title={title} subtitle={subtitle} footer={dirty || saving !== 'idle' ? <View style={st.footer}><Button title={saving === 'done' ? 'Сохранено' : 'Сохранить права'} icon={saving === 'done' ? 'check' : undefined} size="lg" loading={saving === 'busy'} onPress={() => void saveRights()}/></View> : undefined} onRefresh={() => void source.reload()}>
    {noRead && isSelf ? <ReducedPhone/> : null}
    {noRead && isSelf ? body(null) : noRead ? <Note text="Нет доступа к устройствам"/> : <ResourceView res={source} what="устройство" section="Устройство" skeleton={<ListSkeleton count={4} rowHeight={56}/>} isEmpty={() => false}>
      {() => row || isSelf ? body(row) : <Note text="Этого устройства больше нет в списке"/>}
    </ResourceView>}
    <ActionSheet visible={menu === 'role'} onClose={() => setMenu(null)} title="Роль устройства" wrap actions={ROLE_ORDER.map(preset => ({label: roleLabel(preset), detail: ROLE_HELP[preset], selected: row?.preset === preset, onPress: () => {setMenu(null); pickRole(preset);}}))}/>
    <ActionSheet visible={menu === 'scope'} onClose={() => setMenu(null)} title="Файлы доступны" actions={FILE_SCOPES.map(scope => ({label: scope.label, selected: draft.fileScope === scope.value, onPress: () => {setMenu(null); setDraft(value => ({...value, fileScope: scope.value}));}}))}/>
    <Sheet visible={renaming} onClose={() => setRenaming(false)} title="Название" footer={<Button title="Сохранить" size="lg" disabled={!name.trim() || name.trim() === row?.label} onPress={() => void saveName()}/>}>
      <View style={st.sheetBody}><TextField label="Название устройства" value={name} onChangeText={setName} maxLength={120} autoFocus/></View>
    </Sheet>
    <DisconnectSheet visible={leaving} onClose={() => setLeaving(false)} single={isSelf && devices?.ownerCount === 1 && (row?.preset === 'owner' || !row)} offline={link.offline}/>
    {confirm.sheet}
  </SettingsPage>;
}

/** The part of C07 that stays when the role has no «Устройства»: the role by its name and the one action. */
function ReducedPhone() {
  const {access} = useSettingsAccess();
  return <Section><InfoRow first icon="user" title="Роль" line={access.role ? roleLabel(access.role.preset) : undefined}/></Section>;
}

/** «Права»: the nine areas as segments for an owner editing a custom role, otherwise one folded row that says them in words. */
function Rights({device, draft, editable, onChange, onScope, open, onOpen, self}: {device: DeviceRow; draft: Permissions; editable: boolean; onChange: (area: DeviceArea, level: 'none' | 'read' | 'full') => void; onScope: () => void; open: boolean; onOpen: () => void; self: boolean}) {
  const shown = editable ? draft : device.permissions;
  if (!shown) return null;
  if (!editable) return <Section>
    <NavRow first icon="sliders" title="Что разрешено" line={`Файлы: ${fileScopeLabel(shown.fileScope)}`} onPress={onOpen}/>
    {open ? AREA_ROWS.map(item => <InfoRow key={item.area} title={item.title} value={LEVEL_WORDS[shown.areas[item.area]]}/>) : null}
    {open && self && device.preset === 'custom' ? <Note text={SELF_CHANGE_NOTE}/> : null}
  </Section>;
  return <Section title="Права">
    {AREA_ROWS.map((item, index) => {
      const options = item.area === 'devices' ? LEVEL_OPTIONS.filter(option => option.value !== 'full') : LEVEL_OPTIONS;
      return <View key={item.area} style={[st.area, index > 0 && st.areaLine]}>
        <Text style={st.areaTitle}>{item.title}</Text>
        <Segmented options={options.map(option => ({value: option.value, label: option.label}))} value={shown.areas[item.area]} onChange={level => onChange(item.area, level)}/>
        {item.area === 'devices' ? <Text style={st.areaNote}>Полный доступ только у владельца</Text> : item.area === 'vault' ? <Text style={st.areaNote}>Управляется на компьютере</Text> : item.area === 'projects' && shown.areas.projects === 'read' && shown.areas.terminal !== 'full' ? <Text style={st.areaNote}>Запись в проекты включается вместе с терминалом</Text> : null}
      </View>;
    })}
    <NavRow icon="folder" title="Файлы доступны" line={fileScopeLabel(shown.fileScope)} onPress={onScope}/>
  </Section>;
}

/** The sheet of «Отключить этот телефон»: a dialog (this is irreversible), the warning for the only owner, the word on the button. */
function DisconnectSheet({visible, onClose, single, offline}: {visible: boolean; onClose: () => void; single: boolean; offline: boolean}) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const result = await disconnectThisPhone();
    setBusy(false);
    if (!result.ok) {toast.show(errorText(result.code), 'error'); return;}
    onClose();
    if (!result.serverKnows) toast.show(SERVER_NOT_TOLD, 'info');
  };
  return <Sheet visible={visible} onClose={onClose} title="Отключить этот телефон?" subtitle="Сервер забудет это устройство, ключи на телефоне будут стёрты. Подключить снова можно только новым ключом с другого устройства."
    footer={<View style={st.confirm}><View style={st.grow}><Button title="Отмена" variant="secondary" size="lg" onPress={onClose}/></View><View style={st.grow}><Button title="Отключить телефон" variant="danger" size="lg" loading={busy} disabled={single || busy} onPress={() => void go()}/></View></View>}>
    <View style={st.sheetBody}>
      {single ? <Text style={st.warning}>Вы единственный владелец. Без владельца роли и устройства менять будет нельзя. Сначала назначьте второго владельца.</Text> : null}
      {offline ? <Text style={st.muted}>Без связи сервер узнает об этом позже.</Text> : null}
    </View>
  </Sheet>;
}

const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  footer: {paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  sheetBody: {paddingHorizontal: 16, paddingBottom: 8, gap: 8},
  confirm: {flexDirection: 'row', gap: 12},
  warning: {fontSize: 14, lineHeight: 19, color: palette.warning},
  muted: {fontSize: 13.5, lineHeight: 18, color: palette.muted},
  area: {paddingHorizontal: 16, paddingVertical: 10, gap: 8},
  areaLine: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  areaTitle: {fontSize: 16, lineHeight: 21, color: palette.ink},
  areaNote: {fontSize: 12.5, lineHeight: 17, color: palette.muted},
});
