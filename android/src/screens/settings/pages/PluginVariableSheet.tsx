import React, {useEffect, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {errorText} from '../../../native';
import {procedureMissing} from '../../../gora/capabilities';
import {useSecureScreen} from '../../../gora/secure-screen';
import {rpc} from '../../../gora/settings/rpc';
import {variableLine, variablesNote} from '../../../gora/plugins';
import {palette} from '../../../theme';
import {Button, Sheet, TextField, useToast} from '../../../ui';
import {NEEDS_LINK, Note} from '../kit';

export type PluginVariable = {name: string; set: boolean};
export const VARIABLE_OLD_SERVER = 'Обновите Gora на сервере: он ещё не принимает значения плагинов';

/**
 * One value of a plugin (a key its MCP server needs). The same write-only field as «Секреты»: masked, kept off screenshots, dropped when the app
 * leaves the screen, sent to the server and nowhere else. The page never shows a value, only «Задано» or «Не задано».
 */
export function PluginVariableSheet({visible, onClose, source, variable, offline, onClear}: {visible: boolean; onClose: () => void; source: string; variable: PluginVariable | null; offline: boolean; onClear: (variable: PluginVariable) => void}) {
  const toast = useToast();
  const [last, setLast] = useState<PluginVariable | null>(null), [value, setValue] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  useEffect(() => {if (variable) setLast(variable);}, [variable]);
  useSecureScreen(visible);
  useEffect(() => {if (!visible) {setValue(''); setBusy(false); setError(null);}}, [visible]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') setValue('');});
    return () => sub.remove();
  }, []);
  const shown = variable ?? last;
  const save = async () => {
    if (!shown) return;
    setBusy(true); setError(null);
    try {
      await rpc('plugins.setVariable', {source, name: shown.name, value: value.trim()});
      invalidate('plugins'); toast.show('Значение сохранено', 'success'); setValue(''); onClose();
    } catch (failure) {setError(procedureMissing(failure) ? VARIABLE_OLD_SERVER : errorText(failure));}
    setBusy(false);
  };
  return <Sheet visible={visible} onClose={onClose} title={shown?.name ?? ''} subtitle={shown ? variableLine(shown) : undefined}
    footer={<View style={st.stack}>
      <Button title={shown?.set ? 'Заменить значение' : 'Сохранить'} size="lg" loading={busy} disabled={!value.trim() || busy || offline} onPress={() => void save()}/>
      {shown?.set ? <Button title="Очистить значение" variant="secondary" size="lg" disabled={offline || busy} onPress={() => onClear(shown)}/> : null}
      {offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    </View>}>
    <View style={st.body}>
      <TextField label={shown?.set ? 'Новое значение' : 'Значение'} value={value} onChangeText={setValue} secureTextEntry autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={20000} placeholder="Вставьте ключ"/>
      {error ? <Text style={st.error}>{error}</Text> : null}
      <Note text={variablesNote}/>
    </View>
  </Sheet>;
}
const st = StyleSheet.create({
  body: {paddingBottom: 8, paddingHorizontal: 16, gap: 12}, stack: {gap: 8},
  footNote: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'}, error: {fontSize: 14, lineHeight: 19, color: palette.danger},
});
