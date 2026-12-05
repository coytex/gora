import React from 'react';
import {ScrollView, View} from 'react-native';
import {useNav} from '../nav';
import {useDockInset} from '../tabs';
import {useScrollTop} from '../gora/scroll-top';
import {useDeviceAccess} from '../gora/device-access';
import {modulePredicate, useModules} from '../gora/modules';
import {serviceRowCount, servicesFor, type ServiceRow} from '../gora/services';
import {EnterRow, HairRow, NoAccess, ui} from '../ui';
import {SectionLabel} from '../components/Rows';
import {RootHeader} from '../components/RootHeader';
import {PeopleScreen} from './people';
import {RemindersScreen} from './life/RemindersScreen';
import {CalendarScreen} from './life/CalendarScreen';
import {BoardsScreen} from './life/BoardsScreens';
import {GrowthScreen} from './life/GrowthScreen';
import {AnalyticsScreen} from './life/AnalyticsScreen';
import {FinanceScreen} from './life/FinanceScreen';
import {FilesScreen} from './files/FilesScreens';
import {MemoryScreen} from './memory/MemoryScreen';
import {AutomationsScreen} from './automations/AutomationsScreen';
import {useAutomationsAvailable} from '../gora/automations';
import {ExtensionsScreen} from './settings/pages/ExtensionsScreen';

/**
 * D01 «Сервисы»: a static list in three sections (Люди и время · Дела и данные · Расширения), nothing is requested from the server
 * (the role is the only data: a row whose area the role closes disappears with its label, no row at all gives NoAccess). Every row has
 * its own glyph and one short static line; the order never changes. Настройки, Модели, Mac and the assistant live in Настройки.
 */
export function MoreScreen() {
  const automationsOn = useAutomationsAvailable(), nav = useNav(), inset = useDockInset(), top = useScrollTop('more'), access = useDeviceAccess(), modules = useModules();
  const sections = servicesFor(access.level, modulePredicate(modules), path => path !== 'automations.list' || automationsOn), none = serviceRowCount(sections) === 0;
  const pages: Record<string, () => React.ReactNode> = {
    people: () => <PeopleScreen/>, reminders: () => <RemindersScreen/>, calendar: () => <CalendarScreen/>,
    boards: () => <BoardsScreen/>, growth: () => <GrowthScreen/>, analytics: () => <AnalyticsScreen/>, finance: () => <FinanceScreen/>,
    automations: () => <AutomationsScreen/>, files: () => <FilesScreen/>, memory: () => <MemoryScreen/>, extensions: () => <ExtensionsScreen/>,
  };
  const open = (row: ServiceRow) => {const page = pages[row.id] ?? row.page; if (page) nav.push(page() as React.ReactNode);};
  let index = 0;
  return <View style={ui.screen}>
    <RootHeader title="Сервисы"/>
    {none ? <NoAccess section="Сервисы" area="hub" onRecheck={access.recheck}/> : <ScrollView ref={top.ref as never} {...top.props} contentContainerStyle={{paddingBottom: 24 + inset}} keyboardShouldPersistTaps="handled">
      {sections.map(section => <View key={section.id}>
        <SectionLabel title={section.title}/>
        {section.rows.map((row, at) => <EnterRow key={row.id} index={index++} scope="services" itemKey={row.id}>
          <HairRow first={at === 0} lines={2} lineLines={2} title={row.title} line={row.text} icon={row.icon} chevron onPress={() => open(row)}/>
        </EnterRow>)}
      </View>)}
    </ScrollView>}
  </View>;
}
