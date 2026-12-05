import React from 'react';
import {View} from 'react-native';
import {useNav} from '../nav';
import {useDeviceAccess, type DeviceArea} from '../gora/device-access';
import {NoAccess} from './NoAccess';
import {ScreenHeader, ui} from '../ui-base';

/**
 * The first thing every page of Сервисы renders: when the phone's role does not open the area (known from `runtime.whoami`, or learnt
 * from a refused call, see device-access.ts) the page is replaced by NoAccess with «Назад», never an empty screen or a raw error.
 * A role that only reads (`viewer`) keeps the page; `useCanWrite` tells it to hide «+», «⋯» and the switches.
 */
export function ServiceGate({area, section, header, children}: {area: DeviceArea; section: string; /** a tab root passes its own serif header (with the avatar) instead of a back arrow */ header?: React.ReactNode; children: React.ReactNode}) {
  const access = useDeviceAccess(), nav = useNav();
  if (access.canRead(area)) return <>{children}</>;
  return <View style={ui.screen}>{header ?? <ScreenHeader title={section} back={nav.pop}/>}<NoAccess area={area} section={section} onBack={header ? undefined : nav.pop} onRecheck={access.recheck}/></View>;
}

/** False when the role may only look at the area: the page hides what changes data. */
export function useCanWrite(area: DeviceArea): boolean {
  return useDeviceAccess().canWrite(area);
}
