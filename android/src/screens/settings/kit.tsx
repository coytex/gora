import React from 'react';
import {PixelRatio, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View, type StyleProp, type ViewStyle} from 'react-native';
import {useNav} from '../../nav';
import {palette} from '../../theme';
import {HairRow, Icon, IconButton, ScreenHeader, ui, type IconName} from '../../ui';
import {SectionLabel} from '../../components/Rows';
import {useSession} from '../../gora/session';
import {connectionBanner} from '../../gora/shell-state';
import {useDeviceAccess, type DeviceAccess, type DeviceArea} from '../../gora/device-access';
import {allowed, readOnly, READ_ONLY_NOTE, type Need} from '../../gora/settings/access';
import {NoAccess} from '../../components/NoAccess';
import type {Line} from '../../gora/settings/summary';
import {UNREADABLE} from '../../gora/settings/summary';

/**
 * The shared pieces of every page of Настройки (area spec C §0.1): a page = header + hairline rows; a group page has the big serif
 * title (and no caption), any other page the small one; sections are quiet labels with one muted sentence under the rows.
 */
export function SettingsPage({title, group = false, subtitle, action, children, onRefresh, refreshing = false, footer, style, back}: {title: string; /** the arrow's own action instead of leaving the page (a recording that Back stops first) */ back?: () => void; /** a text button in the header (the form's «Изменить») */ action?: React.ReactNode; /** a page-group: the big serif title */ group?: boolean; subtitle?: string; children: React.ReactNode; onRefresh?: () => void; refreshing?: boolean; footer?: React.ReactNode; style?: StyleProp<ViewStyle>}) {
  const nav = useNav();
  return <View style={ui.screen}>
    {group ? <View style={st.groupHeader}><IconButton name="arrow-left" label="Назад" onPress={back ?? nav.pop}/><Text accessibilityRole="header" numberOfLines={2} style={[ui.title, st.groupTitle]}>{title}</Text></View> : <ScreenHeader back={back ?? nav.pop} title={title} subtitle={subtitle} action={action}/>}
    <LinkLine/>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[st.content, style]} refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[palette.accent]}/> : undefined}>{children}</ScrollView>
    {footer}
  </View>;
}

/** The thin line of §0.4 over a pushed page when there is no link: writes are off, the data shown is the last one read. */
export function useLink() {
  const banner = connectionBanner(useSession());
  return {banner, offline: !!banner && banner.kind !== 'connecting', connecting: banner?.kind === 'connecting'};
}
export const OFFLINE_LINE = 'Нет связи. Показаны сохранённые данные';
export const NEEDS_LINK = 'Нужна связь с сервером';
function LinkLine() {
  const link = useLink();
  if (!link.banner) return null;
  return <View accessibilityRole="text" accessibilityLiveRegion="polite" style={st.link}><View style={[st.dot, link.connecting && st.dotHollow]}/><Text style={st.linkText}>{link.connecting ? 'Подключаемся…' : OFFLINE_LINE}</Text></View>;
}

export function Section({title, children, note}: {title?: string; children: React.ReactNode; note?: string}) {
  return <View>{title ? <SectionLabel title={title}/> : null}{children}{note ? <Note text={note}/> : null}</View>;
}
/** One muted paragraph under rows (two sentences at most). */
export function Note({text}: {text: string}) {return <Text style={st.note}>{text}</Text>;}
export const SECTION_GAP = 8;

/** The row of a page that opens another page: its own glyph, a title, a live line and a chevron. */
export function NavRow({icon, title, line, tone = 'muted', onPress, first, disabled, value, extra, leading}: {icon?: IconName; title: string; line?: string; tone?: 'muted' | 'warning' | 'danger' | 'accent'; onPress: () => void; first?: boolean; disabled?: boolean; value?: string; /** a small control before the chevron («Сбросить») */ extra?: React.ReactNode; leading?: React.ReactNode}) {
  return <HairRow first={first} icon={icon} leading={leading} title={title} line={line} lineTone={tone} lineLines={lineLines()} lines={2} chevron={!extra} value={value} onPress={onPress} disabled={disabled}
    trailing={extra ? <View style={st.extra}>{extra}<Icon name="chevron-right" size={18} color={palette.subtle}/></View> : undefined}/>;
}
/** The subtitle of a group row: up to two lines, three under a large font. */
export const lineLines = () => PixelRatio.getFontScale() >= 1.3 ? 3 : 2;
/** A live line by its state: «…» while it loads, «Не удалось прочитать» when it could not be read. */
export function summaryText(state: 'loading' | 'ready' | 'error', line: Line | null): {text: string | undefined; tone: 'muted' | 'warning' | 'danger'} {
  if (state === 'loading') return {text: '…', tone: 'muted'};
  if (state === 'error') return {text: UNREADABLE, tone: 'muted'};
  return {text: line?.text, tone: line?.tone ?? 'muted'};
}

/** A switch row: the whole row toggles, the state is the switch itself; a failed write rolls back in the caller. */
export function SwitchRow({icon, title, line, value, onChange, disabled, first}: {icon?: IconName; title: string; line?: string; value: boolean; onChange: (next: boolean) => void; disabled?: boolean; first?: boolean}) {
  return <HairRow first={first} icon={icon} title={title} line={line} lines={3} lineLines={3} disabled={disabled} onPress={() => onChange(!value)}
    trailing={<Switch accessibilityLabel={title} value={value} disabled={disabled} onValueChange={onChange} trackColor={{true: palette.accent, false: palette.lineStrong}} thumbColor={palette.surface}/>}/>;
}
/** A value that is shown, not changed (a read-only role sees a switch as «Вкл»/«Выкл»). */
export function InfoRow({icon, title, line, value, onPress, first, lines = 2, tone, trailing}: {icon?: IconName; title: string; line?: string; value?: string; onPress?: () => void; first?: boolean; lines?: number; tone?: 'muted' | 'warning' | 'danger' | 'accent'; trailing?: React.ReactNode}) {
  return <HairRow first={first} icon={icon} title={title} line={line} lineTone={tone} lines={lines} lineLines={3} value={value} onPress={onPress} trailing={trailing}/>;
}
/** An action in words: accent text, no glyph on the right; danger for a destructive one. */
export function ActionRow({title, onPress, danger, disabled, first, line, trailing}: {title: string; onPress: () => void; danger?: boolean; disabled?: boolean; first?: boolean; line?: string; /** a spinner or a check beside the word while the action runs */ trailing?: React.ReactNode}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{disabled: !!disabled}} disabled={disabled} onPress={onPress} style={({pressed}) => [st.action, first && st.actionFirst, pressed && {backgroundColor: palette.surfaceAlt}, disabled && {opacity: .45}]}>
    <View style={st.actionBody}><View style={{flex: 1, minWidth: 0}}><Text style={[st.actionText, danger && {color: palette.danger}]}>{title}</Text>{line ? <Text style={st.actionLine}>{line}</Text> : null}</View>{trailing}</View>
  </Pressable>;
}
export const ReadOnlyLine = () => <Note text={READ_ONLY_NOTE}/>;
/** A hairline that separates a block of the page. */
export const Rule = () => <View style={st.rule}/>;
/** `useDeviceAccess` plus the two questions a settings page asks: may I open this, may I change it. */
export function useSettingsAccess() {
  const access: DeviceAccess = useDeviceAccess(); // subscribes: the page redraws when the role changes; `allowed` reads the same store
  return {access, can: (need: Need) => allowed(need), readOnly: (area: Parameters<typeof readOnly>[0]) => access.level(area) === 'read'};
}

/**
 * A page opened without the right it needs (a deep link, a role changed while it was open): «Нет доступа для этого телефона» instead of
 * the page, with «Проверить снова». Call it after the hooks of the page and return it when it is not null.
 */
export function useGuard(need: Need, title: string, area: DeviceArea): React.ReactElement | null {
  const {can} = useSettingsAccess();
  return can(need) ? null : <SettingsPage title={title}><NoAccess area={area} section={title}/></SettingsPage>;
}
const st = StyleSheet.create({
  content: {paddingBottom: 48},
  /** the big serif title of a group page may take two lines: «Безопасность и доступ ИИ» does not fit one at 28 */
  groupHeader: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8},
  groupTitle: {flex: 1, minWidth: 0},
  extra: {flexDirection: 'row', alignItems: 'center', gap: 4},
  link: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  linkText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted},
  dot: {width: 8, height: 8, borderRadius: 4, backgroundColor: palette.warning}, dotHollow: {backgroundColor: 'transparent', borderWidth: 1.5, borderColor: palette.muted},
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4},
  action: {minHeight: 52, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  actionFirst: {borderTopWidth: 0},
  actionBody: {flexDirection: 'row', alignItems: 'center', gap: 12},
  actionText: {fontSize: 16, lineHeight: 21, color: palette.accent, fontWeight: '500'},
  actionLine: {fontSize: 13, lineHeight: 18, color: palette.muted, marginTop: 1},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginVertical: 8},
});
