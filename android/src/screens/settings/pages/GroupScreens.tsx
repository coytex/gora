import React, {useCallback, useEffect, useState} from 'react';
import {useResource} from '../../../api';
import {MAC_STATUS, type MacStatus} from '../../../gora/mac';
import {lockedAssistant, type LockedStatus} from '../../../gora/locked';
import {wake} from '../../../gora/voice';
import {LOCKED_ROW, lockedState, macRowLine} from '../../../gora/settings/security';
import {bridge, errorText} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {read} from '../../../gora/settings/access';
import {useToast} from '../../../ui';
import {MacScreen} from '../MacScreen';
import {InfoRow, NavRow, SettingsPage, SwitchRow, useLink, useSettingsAccess} from '../kit';
import {DeviceScreen} from './DeviceScreen';
import {SecretsScreen} from './SecretsScreen';

/** The state of «Ассистент без разблокировки»: the one native setting (the wake-word `onlyUnlocked`, inverted) and what the native layer holds. */
function useLockedAssistant(active: boolean, offline: boolean) {
  const [setting, setSetting] = useState<boolean | null>(null), [status, setStatus] = useState<LockedStatus | null>(null);
  const refresh = useCallback(async () => {
    if (!wake.available()) return;
    const [wakeStatus, locked] = await Promise.all([wake.status().catch(() => null), lockedAssistant.status().catch(() => null)]);
    if (wakeStatus) setSetting(wakeStatus.onlyUnlocked);
    setStatus(locked);
  }, []);
  useEffect(() => {if (active) void refresh();}, [active, refresh]);
  const view = lockedState({status, onlyUnlocked: setting, offline});
  const change = async (on: boolean) => {
    const before = setting;
    setSetting(!on);
    try {await wake.setSettings({onlyUnlocked: !on}); await refresh();} catch (failure) {setSetting(before); throw failure;}
  };
  return {view, change};
}

// «Голос и ассистент», «Уведомления и напоминания», «Календарь телефона» and «Внешний вид» have pages of their own (voice/, notify/, AppearanceScreen).
export {VoiceGroupScreen} from '../voice/VoiceGroupScreen';
export {NotificationsScreen} from '../notify/NotificationsScreen';
export {CalendarScreen as CalendarSyncScreen} from '../notify/CalendarScreen';
export {AppearanceScreen} from '../AppearanceScreen';

/** C49 «Безопасность и доступ ИИ»: lock now, the AI's access to the Mac, the assistant without unlocking, this phone. */
export function SecurityScreen() {
  const nav = useNav(), toast = useToast(), active = useScreenActive(), {can} = useSettingsAccess(), link = useLink();
  const macVisible = can(read('mac'));
  const mac = useResource<MacStatus>(macVisible ? MAC_STATUS : null, {active, poll: 30_000, topics: ['mac'], cache: false});
  const locked = useLockedAssistant(active, link.offline);
  const lockedVisible = can(read('chats')) && locked.view.known;
  const macLine = macRowLine({status: mac.data, failed: !!mac.error, offline: link.offline});
  const toggle = (on: boolean) => void locked.change(on).catch(failure => toast.show(errorText(failure), 'error'));
  return <SettingsPage title="Безопасность и доступ ИИ" group>
    <InfoRow first icon="lock" title="Заблокировать сейчас" onPress={() => void bridge.lock().catch(failure => toast.show(errorText(failure), 'error'))}/>
    {macVisible ? <NavRow icon="laptop" title="Доступ ИИ к Mac" line={macLine} onPress={() => nav.push(<MacScreen/>)}/> : null}
    {lockedVisible ? <SwitchRow icon="unlock" title={LOCKED_ROW.title} line={locked.view.state ? `${LOCKED_ROW.line}\n${locked.view.state}` : LOCKED_ROW.line} value={locked.view.on} onChange={toggle}/> : null}
    {can(read('settings')) ? <NavRow icon="key" title="Секреты" line="Ключи для агентов, значения скрыты" onPress={() => nav.push(<SecretsScreen/>)}/> : null}
    <NavRow icon="smartphone" title="Этот телефон" onPress={() => nav.push(<DeviceScreen self/>)}/>
  </SettingsPage>;
}
