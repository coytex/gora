import React, {useEffect, useState} from 'react';
import {invalidate} from '../../api';
import {call, errorText} from '../../native';
import {Button, Sheet, TextField, useToast} from '../../ui';
import {ColorRow} from '../../components/Manage';
import {isRemoteBoard} from '../../gora/boards';
import type {Board} from './boards-shared';

/** «Новая доска»: Название*, Описание, «Создать»; the board opens at once. */
export function NewBoardSheet({visible, onClose, onSubmit}: {visible: boolean; onClose: () => void; onSubmit: (title: string, description: string) => Promise<void>}) {
  const toast = useToast(), [title, setTitle] = useState(''), [description, setDescription] = useState(''), [busy, setBusy] = useState(false), [touched, setTouched] = useState(false);
  useEffect(() => {if (visible) {setTitle(''); setDescription(''); setBusy(false); setTouched(false);}}, [visible]);
  async function submit() {
    setTouched(true); if (!title.trim() || busy) return;
    setBusy(true);
    try {await onSubmit(title.trim(), description.trim()); onClose();} catch (failure) {toast.show(errorText(failure), 'error');} finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Новая доска" footer={<Button title="Создать" loading={busy} onPress={() => void submit()}/>}>
    <TextField label="Название" value={title} onChangeText={setTitle} autoFocus maxLength={120} error={touched && !title.trim() ? 'Напишите название' : undefined}/>
    <TextField label="Описание" value={description} onChangeText={setDescription} placeholder="Для чего эта доска" multiline maxLength={1000}/>
  </Sheet>;
}

/** Edit a board: title and description (a CRM board's title is set in the CRM) and the colour. */
export function BoardEditSheet({visible, board, onClose}: {visible: boolean; board: Board | null; onClose: () => void}) {
  const toast = useToast();
  const [title, setTitle] = useState(''), [description, setDescription] = useState(''), [color, setColor] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {if (visible && board) {setTitle(board.title); setDescription(board.description || ''); setColor(board.color || null);}}, [visible, board]);
  const remote = isRemoteBoard(board);
  async function save() {
    if (!board) return; setBusy(true);
    const patch: Record<string, unknown> = {id: board.id};
    if (!remote && title.trim() && title.trim() !== board.title) patch.title = title.trim();
    if (!remote && description.trim() !== (board.description || '')) patch.description = description.trim() || null;
    if ((color || null) !== (board.color || null)) patch.color = color;
    try {if (Object.keys(patch).length > 1) {await call('boards.update', patch, true); toast.show('Сохранено'); invalidate('boards');} onClose();}
    catch (failure) {toast.show(errorText(failure), 'error');}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Изменить доску" footer={<Button title="Сохранить" loading={busy} disabled={!remote && !title.trim()} onPress={() => void save()}/>}>
    <TextField label="Название" value={title} onChangeText={setTitle} editable={!remote} maxLength={120} hint={remote ? 'Название общей доски задаётся в CRM' : undefined}/>
    {!remote ? <TextField label="Описание" value={description} onChangeText={setDescription} placeholder="Для чего эта доска" multiline maxLength={1000}/> : null}
    <ColorRow value={color} onChange={setColor} allowNone/>
  </Sheet>;
}
