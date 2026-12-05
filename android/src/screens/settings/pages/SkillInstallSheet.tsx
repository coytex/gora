import React, {useEffect, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {invalidate} from '../../../api';
import {errorText} from '../../../native';
import {roleForbidden} from '../../../gora/device-access';
import {installOutcome, normalizeUrl, urlOk, type InstallOutcome} from '../../../gora/settings/extensions';
import {rpc} from '../../../gora/settings/rpc';
import {Button, HairRow, Sheet, TextField, useToast} from '../../../ui';
import {Muted, RedLine} from '../parts';
import {NEEDS_LINK, useLink} from '../kit';

/** C31 «Установить навык по ссылке»: a link to a repository or a SKILL.md; a name that is taken asks to «Заменить», a repository with several skills asks which. */
export function SkillInstallSheet({visible, onClose, onInstalled}: {visible: boolean; onClose: () => void; onInstalled: (name: string) => void}) {
  const toast = useToast(), link = useLink();
  const [url, setUrl] = useState(''), [name, setName] = useState(''), [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  useEffect(() => {if (!visible) {setUrl(''); setName(''); setProblem(''); setOutcome(null); setBusy(false);}}, [visible]);
  const run = async (replace: boolean, picked?: string) => {
    setBusy(true); setProblem('');
    try {
      const result = installOutcome(await rpc('skills.installFromUrl', {url: normalizeUrl(url), ...((picked ?? name.trim()) ? {name: picked ?? name.trim()} : {}), ...(replace ? {replace: true} : {})}));
      if (result.kind === 'installed') {invalidate('skills'); toast.show(`Навык «${result.name}» установлен`, 'success'); onInstalled(result.name); return;}
      setOutcome(result);
      if (result.kind === 'exists') setProblem('Навык с таким именем уже есть');
    } catch (error) {setProblem(roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error));}
    finally {setBusy(false);}
  };
  const valid = urlOk(url);
  return <Sheet visible={visible} onClose={onClose} title="Установить навык">
    <View style={st.stack}>
      <TextField label="Ссылка" value={url} onChangeText={text => {setUrl(text); setOutcome(null); setProblem('');}} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="github.com/…/SKILL.md" hint="Удерживайте поле и выберите «Вставить»"/>
      <TextField label="Название" value={name} onChangeText={text => {setName(text); setOutcome(null); setProblem('');}} autoCapitalize="none" autoCorrect={false} hint="Необязательно: возьмём из навыка"/>
      {problem ? <RedLine text={problem}/> : null}
      {link.offline ? <Muted text={NEEDS_LINK}/> : null}
      {outcome?.kind === 'choose' ? <View>
        <Muted text="В ссылке несколько навыков. Выберите один"/>
        {outcome.candidates.map((candidate, index) => <HairRow key={candidate.name} first={index === 0} title={candidate.name} line={candidate.description} lines={2} lineLines={3} chevron onPress={() => {setName(candidate.name); void run(false, candidate.name);}}/>)}
      </View> : null}
      {outcome?.kind === 'exists' ? <Button title="Заменить" size="lg" loading={busy} disabled={link.offline} onPress={() => void run(true)}/>
        : <Button title="Установить" size="lg" loading={busy} disabled={!valid || link.offline} onPress={() => void run(false)}/>}
    </View>
  </Sheet>;
}
const st = StyleSheet.create({stack: {gap: 14, paddingBottom: 8}});
