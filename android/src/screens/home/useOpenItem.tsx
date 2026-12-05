import React, {useCallback} from 'react';
import {useNav} from '../../nav';
import {BoardsScreen} from '../life/BoardsScreens';
import {CalendarScreen} from '../life/CalendarScreen';
import {RemindersScreen} from '../life/RemindersScreen';
import type {TodayItem} from '../../gora/home-today';

/** Opens the screen an item belongs to; a habit is ticked in the row itself, so it never gets here. */
export function useOpenItem() {
  const nav = useNav();
  return useCallback((item: TodayItem) => {
    if (item.kind === 'event') nav.push(<CalendarScreen/>);
    else if (item.kind === 'card') nav.push(<BoardsScreen/>);
    else if (item.kind === 'reminder') nav.push(<RemindersScreen/>);
  }, [nav]);
}
