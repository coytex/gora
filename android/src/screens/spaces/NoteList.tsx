import React, {useCallback, useMemo, useRef, useState} from 'react';
import {Animated, PanResponder, Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../api';
import {call, errorText} from '../../native';
import {useNav} from '../../nav';
import {spring} from '../../motion';
import {palette} from '../../theme';
import {callOptional} from '../../gora/capabilities';
import {Icon, useToast} from '../../ui';
import {HairRow} from '../../components/HairRow';
import {useMenu, useUndo} from '../../components/Manage';
import {groupNotes, isPinned, noteTime, previewText, rowDate, type NoteSummary} from './model';
import {noteWhere, overlayNotes} from './spaces-logic';
import {MoveSheet} from './MoveSheet';
import {NoteScreen} from './NoteScreen';

/**
 * Note rows shared by Пространства, «Все заметки», a space and a folder: hairline rows without cards, grouped by date. Pin and move go
 * out at once with «Отменить»; delete: on a server that has the soft delete (SD2) the note goes to the trash at once and «Отменить» restores
 * it, on an older one the row hides and the server hears only after the toast expires. The swipe stays, and everything it does is also in the
 * long press menu and in the row's accessibility actions (ОП-8).
 */
export function useNoteActions() {
  const toast = useToast(), undo = useUndo();
  const [hidden, setHidden] = useState<string[]>([]), [patched, setPatched] = useState<Record<string, Partial<NoteSummary>>>({});
  const [moving, setMoving] = useState<NoteSummary | null>(null);
  const apply = useCallback((notes: NoteSummary[]) => overlayNotes(notes, hidden, patched), [hidden, patched]);
  const patch = (id: string, value: Partial<NoteSummary> | null) => setPatched(all => {const next = {...all}; if (value) next[id] = {...next[id], ...value}; else delete next[id]; return next;});
  async function setPin(note: NoteSummary, next: boolean, revision: number) {
    patch(note.id, {isPinned: next});
    const row = await call<NoteSummary>('diary.entriesUpdate', {id: note.id, expectedRevision: revision, isPinned: next}, true);
    patch(note.id, {isPinned: next, revision: row?.revision ?? revision + 1}); invalidate('diary');
    return row?.revision ?? revision + 1;
  }
  async function pin(note: NoteSummary) {
    const next = !isPinned(note);
    try {
      const revision = await setPin(note, next, note.revision);
      undo.changed(next ? 'Заметка закреплена' : 'Заметка откреплена', async () => {await setPin(note, !next, revision);});
    } catch (failure) {patch(note.id, null); toast.show(errorText(failure), 'error');}
  }
  async function move(note: NoteSummary, folderId: string | null) {
    const previous = note.folderId; patch(note.id, {folderId});
    try {
      const row = await call<NoteSummary>('diary.entriesUpdate', {id: note.id, expectedRevision: note.revision, folderId}, true); invalidate('diary');
      const revision = row?.revision ?? note.revision + 1;
      patch(note.id, {folderId, revision});
      undo.changed('Заметка перемещена', async () => {
        patch(note.id, {folderId: previous});
        try {const back = await call<NoteSummary>('diary.entriesUpdate', {id: note.id, expectedRevision: revision, folderId: previous}, true); patch(note.id, {folderId: previous, revision: back?.revision ?? revision + 1}); invalidate('diary');}
        catch (failure) {patch(note.id, {folderId, revision}); throw failure;}
      });
    } catch (failure) {patch(note.id, null); toast.show(errorText(failure), 'error');}
  }
  async function remove(note: NoteSummary) {
    const label = `«${note.title || 'Без названия'}»`, unhide = () => setHidden(ids => ids.filter(id => id !== note.id));
    setHidden(ids => [...ids, note.id]);
    // Only a server that has the restore (SD2) is asked for the soft delete: an older one would take `soft` for nothing and delete for good.
    if (await softDeleteKnown()) {
      try {
        await call('diary.entriesDelete', {id: note.id, expectedRevision: note.revision, soft: true}, true); invalidate('diary');
        toast.show(`Удалено: ${label}`, 'success', {label: 'Отменить', onPress: () => {call('diary.entriesRestore', {id: note.id}, true).then(() => {unhide(); invalidate('diary');}).catch(failure => toast.show(errorText(failure), 'error'));}});
      } catch (failure) {unhide(); toast.show(errorText(failure), 'error');}
      return;
    }
    undo.deferred(label, () => call('diary.entriesDelete', {id: note.id, expectedRevision: note.revision}, true), unhide, () => {unhide(); invalidate('diary');});
  }
  return {apply, pin, move, remove, moving, setMoving};
}
/** The soft delete is restorable only when the same server has `diary.entriesRestore` (SD2); asked once per connection. */
async function softDeleteKnown(): Promise<boolean> {
  const probe = await callOptional((path, input, mutation) => call(path, input, mutation), 'diary.entriesRestore', {id: ''});
  return probe.ok || !probe.missing;
}

/* ───────────── Swipe row ───────────── */
const ACTION = 76;
let closeOpenRow: (() => void) | null = null;
/** A row that slides: to the right «Закрепить», to the left «Переместить» and «Удалить». Only one row stays open; a long throw to the left deletes (with «Отменить»). */
export function SwipeRow({children, pinned, onPin, onMove, onDelete}: {children: React.ReactNode; pinned: boolean; onPin: () => void; onMove: () => void; onDelete: () => void}) {
  const x = useRef(new Animated.Value(0)).current, offset = useRef(0), width = useRef(360);
  const settle = useCallback((to: number) => {
    offset.current = to;
    spring(x, to, 'release').start();
    if (to !== 0) {if (closeOpenRow && closeOpenRow !== close) closeOpenRow(); closeOpenRow = close;} else if (closeOpenRow === close) closeOpenRow = null;
  }, [x]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = useCallback(() => settle(0), [settle]);
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => x.setValue(Math.max(-width.current, Math.min(ACTION * 1.4, offset.current + g.dx))),
    onPanResponderRelease: (_, g) => {
      const at = offset.current + g.dx;
      if (at < -width.current * 0.62) {settle(0); onDelete(); return;}
      if (at > ACTION * 0.6) {settle(0); onPin(); return;}
      settle(at < -ACTION * 0.7 || g.vx < -0.6 ? -ACTION * 2 : 0);
    },
    onPanResponderTerminate: () => settle(0),
  }), [x, settle, onDelete, onPin]);
  const act = (run: () => void) => () => {settle(0); run();};
  return <View style={s.swipe} onLayout={event => {width.current = event.nativeEvent.layout.width;}}>
    <View style={[s.under, {justifyContent: 'flex-start', backgroundColor: palette.accentSoft}]}>
      <Animated.View style={[s.underAction, {opacity: x.interpolate({inputRange: [0, ACTION * 0.6], outputRange: [0, 1], extrapolate: 'clamp'})}]}>
        <Icon name="bookmark" size={20} color={palette.accent}/><Text style={[s.underText, {color: palette.accent}]}>{pinned ? 'Открепить' : 'Закрепить'}</Text>
      </Animated.View>
    </View>
    <View style={[s.under, {justifyContent: 'flex-end'}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Переместить" onPress={act(onMove)} style={[s.underButton, {backgroundColor: palette.accent}]}><Icon name="folder" size={20} color={palette.inverse}/><Text style={s.underText}>Переместить</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Удалить" onPress={act(onDelete)} style={[s.underButton, {backgroundColor: palette.danger}]}><Icon name="trash" size={20} color={palette.inverse}/><Text style={s.underText}>Удалить</Text></Pressable>
    </View>
    <Animated.View style={{transform: [{translateX: x}], backgroundColor: palette.bg}} {...pan.panHandlers}>{children}</Animated.View>
  </View>;
}

/** One note: the title (one line), «пространство · вчера» and one line of the text; a pin mark in ink, never a colour. */
export function NoteRow({note, spaceName, first, onOpen, onMenu, actions, onAction}: {note: NoteSummary; spaceName?: string; first?: boolean; onOpen: () => void; onMenu: () => void; actions?: ReadonlyArray<{name: string; label: string}>; onAction?: (name: string) => void}) {
  const preview = previewText(note.snippet, note.title), date = rowDate(noteTime(note));
  return <Pressable accessibilityRole="button" accessibilityLabel={`${note.title || 'Без названия'}, ${noteWhere(spaceName, date)}`} accessibilityActions={actions?.map(({name, label}) => ({name, label}))} onAccessibilityAction={event => onAction?.(event.nativeEvent.actionName)}
    onPress={() => {if (closeOpenRow) {closeOpenRow(); return;} onOpen();}} onLongPress={onMenu} delayLongPress={350} style={({pressed}) => [s.note, pressed && {backgroundColor: palette.surfaceAlt}]}>
    {!first ? <View style={s.rule}/> : null}
    <View style={s.noteHead}>{isPinned(note) ? <Icon name="bookmark" size={13} color={palette.ink}/> : null}<Text numberOfLines={1} style={s.noteTitle}>{note.title || 'Без названия'}</Text></View>
    <Text numberOfLines={2} style={s.noteLine}>{noteWhere(spaceName, date) || date}</Text>
    {preview ? <Text numberOfLines={1} style={s.notePreview}>{preview}</Text> : null}
  </Pressable>;
}

/** The menu and accessibility actions of a note row (the same set the swipe has, plus «Открыть»). */
export function useNoteRows(actions: ReturnType<typeof useNoteActions>, canWrite: boolean) {
  const nav = useNav(), menu = useMenu();
  const open = (note: NoteSummary) => nav.push(<NoteScreen id={note.id} spaceId={note.spaceId} folderId={note.folderId} title={note.title}/>);
  const names = (note: NoteSummary) => [{name: 'open', label: 'Открыть'}, ...(canWrite ? [{name: 'pin', label: isPinned(note) ? 'Открепить' : 'Закрепить'}, {name: 'move', label: 'Переместить'}, {name: 'delete', label: 'Удалить'}] : [])];
  const run = (note: NoteSummary, name: string) => {if (name === 'open') open(note); else if (name === 'pin') void actions.pin(note); else if (name === 'move') actions.setMoving(note); else if (name === 'delete') void actions.remove(note);};
  const openMenu = (note: NoteSummary) => menu.open(note.title || 'Без названия', [
    {label: 'Открыть', icon: 'file', onPress: () => open(note)},
    ...(canWrite ? [
      {label: isPinned(note) ? 'Открепить' : 'Закрепить', icon: 'bookmark' as const, onPress: () => void actions.pin(note)},
      {label: 'Переместить', icon: 'folder' as const, onPress: () => actions.setMoving(note)},
      {label: 'Удалить', icon: 'trash' as const, danger: true, onPress: () => void actions.remove(note)},
    ] : []),
  ]);
  return {open, names, run, openMenu, menuSheet: menu.sheet};
}

/** Date-grouped notes as hairline rows (the group title is a quiet label, no card). `swipe` off for a viewer. */
export function NoteGroups({notes, actions, spaceNames, canWrite = true, group = true}: {notes: NoteSummary[]; actions: ReturnType<typeof useNoteActions>; spaceNames?: Record<string, string>; canWrite?: boolean; group?: boolean}) {
  const rows = useNoteRows(actions, canWrite);
  const groups = useMemo(() => group ? groupNotes(notes) : [{key: 'all', title: '', notes}], [notes, group]);
  const row = (note: NoteSummary, index: number) => {
    const body = <NoteRow note={note} first={index === 0} spaceName={spaceNames?.[note.spaceId]} onOpen={() => rows.open(note)} onMenu={() => rows.openMenu(note)} actions={rows.names(note)} onAction={name => rows.run(note, name)}/>;
    return canWrite ? <SwipeRow key={note.id} pinned={isPinned(note)} onPin={() => void actions.pin(note)} onMove={() => actions.setMoving(note)} onDelete={() => void actions.remove(note)}>{body}</SwipeRow> : <View key={note.id}>{body}</View>;
  };
  return <>
    {groups.map(item => <View key={item.key}>
      {item.title ? <Text style={s.groupTitle} accessibilityRole="header">{item.title}</Text> : null}
      {item.notes.map(row)}
    </View>)}
    {rows.menuSheet}
    <MoveSheet note={actions.moving} onClose={() => actions.setMoving(null)} onMove={(note, target) => void actions.move(note, target)}/>
  </>;
}
/** A plain section label (13 muted) over rows. */
export const SectionLabel = ({title, count}: {title: string; count?: number}) => <Text style={s.groupTitle} accessibilityRole="header">{title}{count !== undefined ? `  ${count}` : ''}</Text>;
export {HairRow};

const s = StyleSheet.create({
  groupTitle: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted, marginTop: 14, marginBottom: 2, paddingHorizontal: 16},
  swipe: {overflow: 'hidden'},
  under: {position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, flexDirection: 'row', alignItems: 'stretch'},
  underAction: {width: ACTION * 1.2, alignItems: 'center', justifyContent: 'center', gap: 4},
  underButton: {width: ACTION, alignItems: 'center', justifyContent: 'center', gap: 4},
  underText: {fontSize: 11, fontWeight: '600', color: palette.inverse},
  note: {paddingHorizontal: 16, paddingVertical: 10, minHeight: 64, justifyContent: 'center', backgroundColor: palette.bg},
  rule: {position: 'absolute', left: 16, right: 0, top: 0, height: StyleSheet.hairlineWidth, backgroundColor: palette.line},
  noteHead: {flexDirection: 'row', alignItems: 'center', gap: 5},
  noteTitle: {flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  noteLine: {fontSize: 13, lineHeight: 18, color: palette.muted, marginTop: 1},
  notePreview: {fontSize: 13.5, lineHeight: 18, color: palette.muted, marginTop: 1},
});
