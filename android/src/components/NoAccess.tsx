import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {Icon} from '../icons';
import {AREA_NAMES, ROLE_NAMES, recheckAccess, type DeviceArea, type RoleForbidden} from '../gora/device-access';
import {palette, space, type} from '../theme';
import {Button} from '../ui-base';

/**
 * C55 «Нет доступа для этого телефона»: one state and one lock glyph for every area. The role is the owner's decision, not a
 * fault, so there is no retry of the failed call: the only button re-reads the role («Проверить снова»). Never «владелец отозвал
 * этот телефон» (that text is for a revoked phone, native N1 keeps the two apart).
 */
export const NO_ACCESS_TITLE = 'Нет доступа для этого телефона';
export const NO_ACCESS_OWNER = 'Роль меняет владелец: в Настройках → Устройства на телефоне-владельце или в Gora на компьютере.';
/** The one formula for a write that is not allowed (a disabled button's caption, the toast): no other wording anywhere. */
export const ROLE_WRITE_DENIED = 'Для этого телефона отключено владельцем';

/** The sentence under the title, from what the refusal said (`area`, `reason`, `role`) and the page it hit. */
export function noAccessReason(info: RoleForbidden | null | undefined, section?: string): string {
  const area = info?.area ? AREA_NAMES[info.area] : null, role = info?.role ? ROLE_NAMES[info.role] ?? null : null;
  switch (info?.reason) {
    case 'path': return 'Эта папка недоступна роли: открыть можно только проекты и общую папку.';
    case 'read-only': return area ? `Нужен полный доступ к «${area}», сейчас только просмотр.` : 'Для этого нужен полный доступ, сейчас только просмотр.';
    case 'owner-only': return 'Это доступно только телефону владельца.';
    case 'area': if (area) return role ? `Роль «${role}» не включает «${area}».` : `Роль телефона не включает «${area}».`; break;
    default: break;
  }
  return section ? `Роль телефона не открывает раздел «${section}».` : area ? `Роль телефона не открывает «${area}».` : 'Роль телефона не открывает этот раздел.';
}

export function NoAccess({info, section, area, onBack, onRecheck, offline = false}: {info?: RoleForbidden | null; section?: string; /** known without a refusal (the role says no) */ area?: DeviceArea; onBack?: () => void; /** default: read the role again */ onRecheck?: () => Promise<unknown> | void; offline?: boolean}) {
  const [busy, setBusy] = useState(false);
  const shown = info ?? (area ? {area, reason: 'area', role: null} : null);
  const check = async () => {setBusy(true); try {await (onRecheck ?? recheckAccess)();} finally {setBusy(false);}};
  return <View accessible accessibilityLabel={`${NO_ACCESS_TITLE}. ${noAccessReason(shown, section)}`} style={st.wrap}>
    <Icon name="lock" size={40} color={palette.muted} strokeWidth={1.7}/>
    <Text style={st.title}>{NO_ACCESS_TITLE}</Text>
    <Text style={st.reason}>{noAccessReason(shown, section)}</Text>
    <Text style={st.owner}>{NO_ACCESS_OWNER}</Text>
    <View style={st.actions}>
      {offline ? <Text style={st.reason}>Нужна связь с сервером</Text> : <Button title="Проверить снова" variant="secondary" loading={busy} onPress={() => void check()}/>}
      {onBack ? <Button title="Назад" variant="ghost" onPress={onBack}/> : null}
    </View>
  </View>;
}

/** One muted line with the same lock for a panel of buttons that is replaced: «Решения принимает владелец». */
export function LockedNote({text = ROLE_WRITE_DENIED}: {text?: string}) {
  return <View accessibilityRole="text" style={st.note}><Icon name="lock" size={14} color={palette.muted}/><Text style={st.noteText}>{text}</Text></View>;
}

const st = StyleSheet.create({
  wrap: {alignItems: 'center', justifyContent: 'center', paddingVertical: 40, paddingHorizontal: space.xl, gap: 8},
  title: {...type.headline, color: palette.ink, textAlign: 'center', marginTop: 8},
  reason: {...type.body, fontSize: 14, color: palette.text, textAlign: 'center', maxWidth: 320},
  owner: {...type.body, fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center', maxWidth: 320},
  actions: {alignSelf: 'stretch', alignItems: 'center', gap: 8, marginTop: space.md},
  note: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32},
  noteText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted},
});
