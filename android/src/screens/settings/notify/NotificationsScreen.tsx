import React, {useCallback, useEffect, useState} from 'react';
import {Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import {calendarSync, type CalendarSyncStatus} from '../../../gora/calendar-sync';
import {notifications} from '../../../gora/device';
import {NO_PUSH, pushNative, type PushState} from '../../../gora/push-native';
import {TEST_LINE, calendarValue, exactValue, notifyLine, notifyValue, pushValue, quietNote, type PhoneNotify} from '../../../gora/settings/notify-page';
import {UNREADABLE} from '../../../gora/settings/summary';
import {DEFAULT_QUIET, clock, waitingNative, type QuietHours} from '../../../gora/waiting-native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {HairRow, Icon, useToast} from '../../../ui';
import {ActionRow, InfoRow, NavRow, Note, Section, SettingsPage, SwitchRow, useLink} from '../kit';
import {Spinner} from '../spinner';
import {CalendarScreen} from './CalendarScreen';
import {PushSheet} from './PushSheet';
import {TimeSheet} from './TimeSheet';

/**
 * C44 «Уведомления и напоминания»: the one page about notifications. Everything is read from the phone, so it works without a link;
 * a failed read says «Не удалось прочитать» instead of a value.
 */
export function NotificationsScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink();
  const [phone, setPhone] = useState<PhoneNotify | null>(null), [quiet, setQuiet] = useState<QuietHours | null>(null), [push, setPush] = useState<PushState | null>(null);
  const [calendar, setCalendar] = useState<CalendarSyncStatus | null>(null), [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState(false), [time, setTime] = useState<'start' | 'end' | null>(null), [test, setTest] = useState<'idle' | 'wait' | 'sent'>('idle');
  const read = useCallback(async () => {
    try {
      const [status, hours, state, cal] = await Promise.all([notifications.status(), waitingNative.quietHours(), pushNative.state().catch(() => NO_PUSH), calendarSync.available() ? calendarSync.status() : Promise.resolve(null)]);
      setPhone({notify: status.notifications, exact: status.exact}); setQuiet(hours); setPush(state); setCalendar(cal); setFailed(false);
    } catch {setFailed(true);}
  }, []);
  useEffect(() => {if (active) void read();}, [active, read]);
  useEffect(() => {if (test === 'idle') return; const timer = setTimeout(() => setTest(test === 'wait' ? 'sent' : 'idle'), test === 'wait' ? 10_000 : 3000); return () => clearTimeout(timer);}, [test]);

  const saveQuiet = async (next: QuietHours) => {
    const before = quiet;
    setQuiet(next);
    try {setQuiet(await waitingNative.setQuietHours(next));} catch {setQuiet(before); toast.show('Не удалось сохранить. Попробуйте ещё раз', 'error');}
  };
  const allow = async () => {
    const granted = await waitingNative.requestNotifications();
    if (!granted) void Linking.openSettings().catch(() => {});
    void read();
  };
  const channels = async () => {if (!(await notifications.openChannelSettings())) void Linking.openSettings().catch(() => toast.show('Не удалось открыть настройки Android', 'error'));};
  const runTest = async () => {setTest('wait'); try {await notifications.test(10);} catch {setTest('idle'); toast.show('Не удалось отправить проверочное уведомление', 'error');}};
  const pushText = failed ? {text: UNREADABLE, tone: 'muted' as const} : pushValue(push);
  const unread = (text: string) => failed ? UNREADABLE : text;

  return <SettingsPage title="Уведомления и напоминания">
    <Section title="Сейчас">
      <HairRow first icon="inbox" title="Уведомления Gora" line={failed ? undefined : notifyLine(phone)} lines={2} lineLines={2} value={unread(notifyValue(phone))}
        trailing={phone && !phone.notify ? <Pressable accessibilityRole="button" accessibilityLabel="Разрешить уведомления" hitSlop={8} onPress={() => void allow()} style={st.allow}><Text style={st.allowText}>Разрешить</Text></Pressable> : undefined}/>
      {phone?.exact === false ? <NavRow icon="clock" title="Точные напоминания" value={unread(exactValue(phone))} onPress={() => void notifications.openExactSettings()}/> : <InfoRow icon="clock" title="Точные напоминания" value={unread(exactValue(phone))}/>}
      <NavRow icon="volume" title="Звук и каналы" onPress={() => void channels()}/>
      <NavRow icon="cloud" title="Когда Gora закрыта" value={pushText.text} tone={pushText.tone === 'warning' ? 'warning' : 'muted'} line={pushText.tone === 'warning' ? 'Откройте, чтобы починить' : undefined} onPress={() => setSheet(true)}/>
    </Section>

    <Section title="Тихие часы" note={quiet ? quietNote(quiet) : undefined}>
      <SwitchRow first icon="moon" title="Не беспокоить ночью" value={!!quiet?.enabled} disabled={!quiet} onChange={enabled => quiet && void saveQuiet({...quiet, enabled})}/>
      {quiet?.enabled ? <>
        <HairRow leading={<View/>} title="С" value={clock(quiet.startMinute)} onPress={() => setTime('start')}/>
        <HairRow leading={<View/>} title="До" value={clock(quiet.endMinute)} onPress={() => setTime('end')}/>
      </> : null}
    </Section>

    {calendarSync.available() ? <Section title="Напоминания">
      <NavRow first icon="calendar" title="Календарь телефона" line={unread(calendarValue(calendar))} onPress={() => nav.push(<CalendarScreen/>)}/>
    </Section> : null}
    <Section>
      <ActionRow first title="Проверить уведомление" line={TEST_LINE} disabled={test !== 'idle'} onPress={() => void runTest()}
        trailing={test === 'wait' ? <Spinner/> : test === 'sent' ? <Icon name="check" size={20} color={palette.success} strokeWidth={2.2}/> : undefined}/>
    </Section>
    {link.offline ? <Note text="Нет связи: уведомления на телефоне работают как обычно."/> : null}

    <PushSheet visible={sheet} onClose={() => {setSheet(false); void read();}} offline={link.offline} onChanged={setPush}/>
    <TimeSheet visible={time !== null} title={time === 'start' ? 'Тихо с' : 'Тихо до'} minute={time === 'end' ? quiet?.endMinute ?? DEFAULT_QUIET.endMinute : quiet?.startMinute ?? DEFAULT_QUIET.startMinute}
      onClose={() => setTime(null)} onPick={minute => quiet && void saveQuiet(time === 'start' ? {...quiet, startMinute: minute} : {...quiet, endMinute: minute})}/>
  </SettingsPage>;
}
const st = StyleSheet.create({
  allow: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 4},
  allowText: {fontSize: 15, fontWeight: '600', color: palette.accent},
});
