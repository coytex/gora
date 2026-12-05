import React, {useEffect, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, View} from 'react-native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ScreenHeader, ui} from '../../ui';
import {useDeviceAccess} from '../../gora/device-access';
import {TodayList} from './TodayList';
import {useHomeToday} from './useHomeToday';
import {useOpenItem} from './useOpenItem';

/** «Все» of «На сегодня»: every item of the day in one list, the same rows (a habit ticks on a tap). */
export function DayListScreen() {
  const nav = useNav(), active = useScreenActive(), access = useDeviceAccess(), open = useOpenItem();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {const timer = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(timer);}, []);
  const today = useHomeToday({active, readHub: access.canRead('hub'), now});
  return <View style={ui.screen}>
    <ScreenHeader title="На сегодня" back={nav.pop}/>
    <ScrollView contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={false} onRefresh={today.reload} colors={[palette.accent]} tintColor={palette.muted}/>}>
      <TodayList today={today} shown={Infinity} scope="day-list" heading={false} onOpen={open}/>
    </ScrollView>
  </View>;
}

const s = StyleSheet.create({content: {paddingBottom: 32}});
