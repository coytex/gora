import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Linking} from 'react-native';
import {calendarSync, type CalendarSyncStatus, type PhoneCalendar} from '../../../gora/calendar-sync';
import {CALENDAR, agoText, calendarLine, pendingLine} from '../../../gora/settings/notify-page';
import {useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {ActionSheet, Icon, StateView, useToast} from '../../../ui';
import {ActionRow, InfoRow, NavRow, Note, Section, SettingsPage, SwitchRow, useLink} from '../kit';
import {Spinner} from '../spinner';
import {ProblemLine} from '../voice/parts';

const CREATE = -1;

/** C47 «Календарь телефона»: Gora's reminders as events of one calendar of the phone, in both directions. The one place to switch it. */
export function CalendarScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink();
  const [status, setStatus] = useState<CalendarSyncStatus | null>(null), [failed, setFailed] = useState(false), [busy, setBusy] = useState<string | null>(null);
  const [choices, setChoices] = useState<PhoneCalendar[] | null>(null), [off, setOff] = useState(false), [done, setDone] = useState(false);
  const read = useCallback(async () => {try {setStatus(await calendarSync.status()); setFailed(false);} catch {setFailed(true);}}, []);
  useEffect(() => {if (active) void read();}, [active, read]);
  useEffect(() => {if (!done) return; const timer = setTimeout(() => setDone(false), 2500); return () => clearTimeout(timer);}, [done]);
  if (!calendarSync.available()) return <SettingsPage title="Календарь телефона"><StateView icon="calendar" title="Календарь недоступен" detail="Эта сборка приложения не умеет работать с календарём телефона."/></SettingsPage>;
  const enabled = !!status?.enabled;

  async function pick() {
    const permission = await calendarSync.requestPermission();
    if (permission !== 'granted') {
      if (permission === 'blocked') Alert.alert(CALENDAR.blockedTitle, CALENDAR.blockedText, [{text: 'Отмена', style: 'cancel'}, {text: 'Открыть настройки', onPress: () => void Linking.openSettings()}]);
      else toast.show('Без доступа к календарю синхронизация не работает', 'error');
      return;
    }
    setChoices(await calendarSync.calendars());
  }
  async function choose(id: number) {
    setBusy('Синхронизируем…');
    try {
      const calendarId = id === CREATE ? await calendarSync.createCalendar() : id;
      const next = await calendarSync.enable(calendarId);
      setStatus(next);
      if (!next.enabled) toast.show(next.lastError ?? 'Не удалось включить синхронизацию', 'error');
    } catch {toast.show('Не удалось создать календарь на телефоне', 'error');}
    finally {setBusy(null);}
  }
  async function turnOff(remove: boolean) {
    setBusy(remove ? 'Удаляем события…' : 'Выключаем…');
    try {setStatus(await calendarSync.disable(remove));} catch {toast.show('Не удалось выключить синхронизацию', 'error');} finally {setBusy(null);}
  }
  async function syncNow() {
    setBusy('Синхронизируем…');
    try {const next = await calendarSync.runNow(); setStatus(next); if (!next.lastError) setDone(true);} catch {toast.show('Не удалось синхронизировать', 'error');} finally {setBusy(null);}
  }
  const toggle = () => {if (busy) return; if (enabled) setOff(true); else void pick();};
  const list = choices ?? [], selected = enabled ? status?.calendarId : list.find(item => item.default)?.id;
  const line = failed ? {text: 'Не удалось прочитать', tone: 'muted' as const} : calendarLine(status, busy, agoText);
  const noAccess = enabled && status && !status.permission;
  return <SettingsPage title="Календарь телефона">
    <Section note={CALENDAR.note}>
      <SwitchRow first icon="calendar" title={CALENDAR.title} line={line.text} value={enabled} disabled={!status || !!busy} onChange={toggle}/>
      {noAccess ? <ActionRow title={CALENDAR.noAccessAction} onPress={() => void Linking.openSettings()}/> : null}
    </Section>
    {enabled && !noAccess ? <Section>
      <NavRow first icon="list" title="Календарь" value={status?.calendarName ?? '–'} disabled={!!busy} onPress={() => void pick()}/>
      <ActionRow title="Синхронизировать сейчас" disabled={!!busy} onPress={() => void syncNow()}
        trailing={busy === 'Синхронизируем…' ? <Spinner/> : done ? <Icon name="check" size={20} color={palette.success} strokeWidth={2.2}/> : undefined}/>
      {status && status.pendingToServer > 0 ? <InfoRow title={pendingLine(status.pendingToServer)} line={link.offline ? 'Отправятся, когда появится связь' : undefined}/> : null}
      {status?.lastError ? <><ProblemLine text={status.lastError}/><ActionRow title="Повторить" disabled={!!busy} onPress={() => void syncNow()}/></> : null}
    </Section> : null}
    {link.offline && enabled ? <Note text="Нет связи: изменения дойдут до Gora, когда она появится."/> : null}

    <ActionSheet visible={choices !== null} onClose={() => setChoices(null)} title={CALENDAR.picker} actions={[
      ...list.map(item => ({label: item.account && item.account !== item.name ? `${item.name} · ${item.account}` : item.name, icon: 'calendar' as const, selected: item.id === selected, onPress: () => void choose(item.id)})),
      ...(list.some(item => item.own) ? [] : [{label: CALENDAR.create, icon: 'plus' as const, onPress: () => void choose(CREATE)}]),
    ]}/>
    <ActionSheet visible={off} onClose={() => setOff(false)} title={CALENDAR.offTitle} subtitle={CALENDAR.offDetail} actions={[
      {label: CALENDAR.keep, icon: 'check', onPress: () => void turnOff(false)},
      {label: CALENDAR.remove, icon: 'trash', danger: true, onPress: () => void turnOff(true)},
    ]}/>
  </SettingsPage>;
}
