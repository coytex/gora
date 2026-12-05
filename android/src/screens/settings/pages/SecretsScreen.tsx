import React, {useEffect, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import {useScreenActive} from '../../../nav';
import {errorText} from '../../../native';
import {relative} from '../../../format';
import type {SecretMeta} from '../../../gora/contracts';
import {isOwner} from '../../../gora/settings/access';
import {deleteSecret, normalizeSecretName, saveSecret, secretNameProblem, useSecretList} from '../../../gora/secrets';
import {useSecureScreen} from '../../../gora/secure-screen';
import {palette} from '../../../theme';
import {Button, HairRow, Sheet, TextField, useConfirm, useToast} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {ResourceView} from '../../../components/StateView';
import {Note, NEEDS_LINK, ReadOnlyLine, Section, SettingsPage, useGuard, useLink} from '../kit';
import {read} from '../../../gora/settings/access';

export const SECRETS_NOTE = 'Ключи для агентов. Агент видит только имена и подставляет значения через систему; значения нигде не показываются. Полная изоляция от сервера не гарантируется.';
const usedWhen = (value: string | number): string => {const word = relative(value); return /^\d{1,2}:\d{2}$/u.test(word) ? `сегодня в ${word}` : word;};
export const secretLine = (item: SecretMeta): string =>
  `${item.scope === 'global' ? 'Все проекты' : 'Проект'} · ${item.lastUsedAt ? `использован ${usedWhen(item.lastUsedAt)}` : 'не использовался'}`;

/**
 * «Секреты»: the names of the keys the owner gave to agents, with their last four characters, scope and last use. Delete, replace (a
 * write-only paste field) and add. A value is never read back from the server, so there is nothing to reveal.
 */
export function SecretsScreen() {
  const active = useScreenActive(), link = useLink(), toast = useToast(), confirm = useConfirm();
  const list = useSecretList(null, active, true);
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<SecretMeta | null>(null);
  const guard = useGuard(read('settings'), 'Секреты', 'settings');
  if (guard) return guard;
  const owner = isOwner(), canWrite = owner && !link.offline;
  const remove = (item: SecretMeta) => confirm.ask({title: `Удалить секрет ${item.name}?`, text: 'Агенты потеряют этот ключ. Вернуть значение нельзя, его придётся добавить заново.', confirm: 'Удалить', danger: true, onConfirm: () => void (async () => {
    try {await deleteSecret(item.id); setOpen(null); toast.show('Секрет удалён', 'success');} catch (failure) {toast.show(errorText(failure), 'error');}
  })()});
  return <SettingsPage title="Секреты" onRefresh={() => void list.reload()} refreshing={list.refreshing}
    footer={owner ? <View style={st.footer}><Button title="Добавить секрет" icon="plus" size="lg" disabled={!canWrite} onPress={() => setAdding(true)}/>{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}</View> : undefined}>
    <Text style={st.note}>{SECRETS_NOTE}</Text>
    <ResourceView res={list} what="секреты" section="Секреты" skeleton={<ListSkeleton count={3} rowHeight={60}/>}
      empty={{icon: 'key', title: 'Секретов нет', hint: 'Вставьте ключ в поле ввода чата и выберите «Сохранить как секрет», или добавьте его здесь.'}}>
      {items => <Section>{items.map((item, index) => <HairRow key={item.id} first={index === 0} icon="key" title={item.name} line={`••••${item.last4} · ${secretLine(item)}`} lineLines={1} chevron onPress={() => setOpen(item)} label={`${item.name}. ${secretLine(item)}`}/>)}</Section>}
    </ResourceView>
    {!owner ? <ReadOnlyLine/> : null}
    <ValueSheet visible={adding} onClose={() => setAdding(false)} target={null}/>
    <ValueSheet visible={!!open && !adding} onClose={() => setOpen(null)} target={open} onDelete={owner ? remove : undefined} offline={link.offline} canWrite={canWrite}/>
    {confirm.sheet}
  </SettingsPage>;
}

/** Add (`target` null: a name and a value) or replace (`target`: only a value). The field is secure, the screen is protected while it is open. */
function ValueSheet({visible, onClose, target, onDelete, offline = false, canWrite = true}: {visible: boolean; onClose: () => void; target: SecretMeta | null; onDelete?: (item: SecretMeta) => void; offline?: boolean; canWrite?: boolean}) {
  const toast = useToast();
  const [last, setLast] = useState<SecretMeta | null>(null);
  useEffect(() => {if (target) setLast(target);}, [target]);
  const shown = target ?? last;
  const [name, setName] = useState(''), [value, setValue] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  useSecureScreen(visible);
  useEffect(() => {if (!visible) {setName(''); setValue(''); setBusy(false); setError(null);}}, [visible]);
  // A value leaves the screen with the app.
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') setValue('');});
    return () => sub.remove();
  }, []);
  const replacing = !!target;
  const finalName = replacing ? target!.name : name, problem = replacing ? null : name ? secretNameProblem(name) : null;
  const save = async () => {
    if (!replacing && secretNameProblem(finalName)) {setError(secretNameProblem(finalName)); return;}
    setBusy(true); setError(null);
    try {
      await saveSecret({name: finalName, value: value.trim(), scope: replacing ? target!.scope : 'global', projectId: replacing ? target!.projectId : null});
      toast.show(replacing ? 'Значение заменено' : 'Секрет сохранён', 'success'); onClose();
    } catch (failure) {setError(errorText(failure));}
    setBusy(false);
  };
  const ready = value.trim().length >= 8 && (replacing || !!finalName) && !problem;
  return <Sheet visible={visible} onClose={onClose} title={replacing ? shown?.name ?? '' : 'Новый секрет'} subtitle={replacing && shown ? `••••${shown.last4} · ${secretLine(shown)}` : 'Для всех проектов'}
    footer={<View style={st.stack}>
      <Button title={replacing ? 'Заменить значение' : 'Сохранить'} size="lg" loading={busy} disabled={!ready || busy || !canWrite} onPress={() => void save()}/>
      {replacing && shown && onDelete ? <Button title="Удалить секрет" variant="danger" size="lg" disabled={offline} onPress={() => onDelete(shown)}/> : null}
      {offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    </View>}>
    <View style={st.sheetBody}>
      {replacing ? null : <TextField label="Имя" value={name} onChangeText={raw => setName(normalizeSecretName(raw))} autoCapitalize="characters" autoCorrect={false} maxLength={64} placeholder="OPENROUTER_API_KEY" error={problem ?? undefined}/>}
      <TextField label={replacing ? 'Новое значение' : 'Значение'} value={value} onChangeText={setValue} secureTextEntry autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={20000} placeholder="Вставьте ключ" hint="Значение отправляется на сервер и больше не показывается"/>
      {error ? <Text style={st.error}>{error}</Text> : null}
      {replacing ? <Note text="Старое значение исчезнет. Агенты продолжат пользоваться секретом по имени."/> : null}
    </View>
  </Sheet>;
}

const st = StyleSheet.create({
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8},
  footer: {paddingHorizontal: 16, paddingVertical: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  footNote: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
  sheetBody: {paddingBottom: 8, paddingHorizontal: 16, gap: 12},
  stack: {gap: 8},
  error: {fontSize: 14, lineHeight: 19, color: palette.danger},
});
