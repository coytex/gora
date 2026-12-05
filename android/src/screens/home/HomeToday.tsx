import React, {useState} from 'react';
import {useNav} from '../../nav';
import {AnalyticsScreen} from '../life/AnalyticsScreen';
import {ReminderSheet} from '../life/RemindersScreen';
import {DaySummary} from './DaySummary';
import {DayListScreen} from './DayListScreen';
import {TodayList} from './TodayList';
import {useOpenItem} from './useOpenItem';
import type {HomeToday as HomeTodayState} from './useHomeToday';

/** «Сводка» and «На сегодня» of Главная, between the greeting and «Ждёт вас». */
export function HomeToday({today}: {today: HomeTodayState}) {
  const nav = useNav(), open = useOpenItem(), [sheet, setSheet] = useState(false);
  return <>
    <DaySummary summary={today.summary} yesterday={today.yesterday} onYesterday={() => nav.push(<AnalyticsScreen date={today.yesterdayDate}/>)}/>
    <TodayList today={today} onOpen={open} onAll={() => nav.push(<DayListScreen/>)} onRemind={() => setSheet(true)}/>
    <ReminderSheet visible={sheet} onClose={() => setSheet(false)} onSaved={today.reloadReminders}/>
  </>;
}
