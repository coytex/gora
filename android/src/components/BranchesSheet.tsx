import React, {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {BRANCHES_TITLE} from '../gora/conversation';
import {branchLine, createBranch, deleteBranch, loadBranchMeta, orderBranches, renameBranch, type Branch, type BranchMeta} from '../gora/conversation-actions';
import {palette} from '../theme';
import {Icon, Sheet, Skeleton, useConfirm, useToast, HairRow, LockedNote} from '../ui';

/**
 * «Ответвления чата» (A16): switch between the second variants of one chat, add one, rename, delete. A long press opens a row in place
 * with «Переименовать» and «Удалить» (no second sheet); the last branch cannot be deleted. `onOpen` switches the conversation.
 */
export function BranchesSheet({visible, onClose, chatId, current, items, running, canWrite, mode = 'agent', onOpen, onChanged}: {
  visible: boolean; onClose: () => void; chatId: string | null; current: string | null; items: Array<{id: string; name: string | null}>; running?: boolean;
  canWrite: boolean; mode?: 'plan' | 'agent'; onOpen: (subChatId: string) => void; onChanged?: () => void;
}) {
  const toast = useToast(), confirm = useConfirm();
  const [open, setOpen] = useState<string | null>(null), [rename, setRename] = useState<string | null>(null), [name, setName] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {if (!visible) {setOpen(null); setRename(null);}}, [visible]);
  // The mode and the freshness come with a light call (no transcripts); until it answers the rows are a skeleton, a server without it shows the names alone.
  const [meta, setMeta] = useState<BranchMeta | null>(null), [loadingMeta, setLoadingMeta] = useState(false);
  useEffect(() => {
    if (!visible || !chatId) return;
    let alive = true; setLoadingMeta(true);
    void loadBranchMeta(chatId).then(found => {if (alive) {setMeta(found); setLoadingMeta(false);}});
    return () => {alive = false;};
  }, [visible, chatId, items.length]);
  const list = orderBranches(items.map(item => ({...item, ...(meta?.[item.id] ?? {})})), current);
  const fail = (text: string) => toast.show(text, 'error');
  const add = async () => {
    if (!chatId || busy) return;
    setBusy(true);
    const made = await createBranch(chatId, mode);
    setBusy(false);
    if (!made.ok) {fail(made.text); return;}
    onClose(); onChanged?.(); onOpen(made.value.id);
  };
  const save = async (branch: Branch) => {
    const next = name.trim();
    if (!next || next === branch.name) {setRename(null); return;}
    setBusy(true); const done = await renameBranch(branch.id, next); setBusy(false);
    if (!done.ok) {fail(done.text); return;}
    setRename(null); setOpen(null); onChanged?.();
  };
  const remove = (branch: Branch) => confirm.ask({title: 'Удалить ответвление?', text: 'Сообщения этого ответвления не вернуть.', confirm: 'Удалить ответвление', danger: true, onConfirm: () => {
    void deleteBranch(branch.id).then(done => {
      if (!done.ok) {fail(done.text); return;}
      setOpen(null); onChanged?.();
      if (branch.id === current) {const other = list.find(item => item.id !== branch.id); onClose(); if (other) onOpen(other.id);}
    });
  }});
  return <>
    <Sheet visible={visible} onClose={onClose} title={BRANCHES_TITLE} header={<View style={s.headRow}>
      {canWrite ? <Pressable accessibilityRole="button" accessibilityLabel="Новое ответвление" disabled={busy || !chatId} onPress={() => void add()} style={({pressed}) => [s.newButton, (pressed || busy) && {opacity: .6}]}><Text style={s.newText}>Новое ответвление</Text></Pressable> : <LockedNote/>}
    </View>}>
      {loadingMeta && !meta ? <View accessibilityLabel="Загружаем ответвления"><Skeleton height={56} count={3}/></View> : <View style={s.list}>
        {list.map((branch, index) => {
          const isCurrent = branch.id === current, expanded = open === branch.id && canWrite, only = list.length < 2;
          return <View key={branch.id}>
            <HairRow first={index === 0} icon={branch.mode === 'plan' ? 'list' : 'branch'} title={branch.name} line={branchLine(branch) || undefined} titleStrong={isCurrent} label={isCurrent ? `${branch.name}, текущее` : branch.name}
              trailing={<View style={s.trailing}>{isCurrent && running ? <View style={s.live} accessibilityLabel="Идёт ответ"/> : null}{isCurrent ? <Icon name="check" size={18} color={palette.accent}/> : null}</View>}
              onPress={() => {if (isCurrent) onClose(); else {onClose(); onOpen(branch.id);}}} onLongPress={canWrite ? () => {setOpen(value => value === branch.id ? null : branch.id); setRename(null);} : undefined}/>
            {expanded ? <View style={s.expanded}>
              {rename === branch.id ? <View style={s.renameRow}>
                <TextInput autoFocus value={name} onChangeText={setName} onSubmitEditing={() => void save(branch)} returnKeyType="done" style={s.input} accessibilityLabel="Название ответвления" selectTextOnFocus/>
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => void save(branch)} style={s.action}><Text style={s.actionText}>Готово</Text></Pressable>
              </View> : <View style={s.actions}>
                <Pressable accessibilityRole="button" onPress={() => {setRename(branch.id); setName(branch.name);}} style={s.action}><Text style={s.actionText}>Переименовать</Text></Pressable>
                <Pressable accessibilityRole="button" disabled={only} accessibilityState={{disabled: only}} onPress={() => remove(branch)} style={[s.action, only && {opacity: .5}]}>
                  <Text style={[s.actionText, {color: only ? palette.muted : palette.danger}]}>{only ? 'Единственное' : 'Удалить'}</Text></Pressable>
              </View>}
            </View> : null}
          </View>;
        })}
      </View>}
    </Sheet>
    {confirm.sheet}
  </>;
}

const s = StyleSheet.create({
  headRow: {flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', minHeight: 44},
  newButton: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 4},
  newText: {fontSize: 15, fontWeight: '600', color: palette.accent},
  list: {marginHorizontal: -16},
  trailing: {flexDirection: 'row', alignItems: 'center', gap: 8},
  live: {width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent},
  expanded: {paddingHorizontal: 16, paddingBottom: 8},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  renameRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  input: {flex: 1, minHeight: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: palette.surfaceAlt, color: palette.ink, fontSize: 16},
  action: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 10},
  actionText: {fontSize: 15, fontWeight: '600', color: palette.accent},
});
