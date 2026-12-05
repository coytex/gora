// The primitives (buttons, rows, chips, avatars, the `ui` styles). Components import from here, never from ui.tsx, so that ui.tsx can re-export them without a cycle.
import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Animated, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle} from 'react-native';
import Svg, {Circle} from 'react-native-svg';
import {Icon, type IconName} from './icons';
import {isDark, palette, radius, shadow, space, type} from './theme';
import {amount, metrics, spring, usePress} from './motion';
import {bridge} from './native';
import {useKeyboardVisible} from './keyboard';
import {Shimmer} from './components/Skeleton';
import {Roll} from './components/Roll';

export {Icon};
export type {IconName};
export const colors = palette;
/** Sizes, hit targets and the dock inset every screen shares (the motion numbers are in motion-tokens.ts). */
export const tokens = {palette, space, radius, type, shadow, ...metrics, pressScale: amount.pressScale, tapScale: amount.tapScale};

/* ───────────── Buttons ───────────── */
type ButtonVariant = 'primary' | 'secondary' | 'tonal' | 'ghost' | 'danger' | 'outline';
export function Button({title, onPress, variant = 'primary', size = 'md', disabled = false, loading = false, icon, accessibilityLabel, style}: {title: string; onPress: () => void; variant?: ButtonVariant; size?: 'sm' | 'md' | 'lg'; disabled?: boolean; loading?: boolean; icon?: IconName; accessibilityLabel?: string; style?: StyleProp<ViewStyle>}) {
  const ink = variant === 'primary' ? '#FFFFFF' : variant === 'danger' ? '#FFFFFF' : variant === 'ghost' ? palette.text : palette.ink;
  const press = usePress(amount.pressScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel || title} accessibilityState={{disabled: disabled || loading, busy: loading}} disabled={disabled || loading} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={style}>
    {({pressed}) => <Animated.View style={[ui.button, size === 'sm' ? ui.buttonSm : size === 'lg' ? ui.buttonLg : null, buttonTone[variant], (disabled || loading) && ui.disabled, pressed && (variant === 'primary' ? {backgroundColor: palette.inkPressed} : ui.pressed), {transform: [{scale: press.scale}]}]}>
      {loading ? <ActivityIndicator color={ink} size="small"/> : icon ? <Icon name={icon} color={ink} size={size === 'sm' ? 16 : 19}/> : null}
      <Text numberOfLines={1} style={[ui.buttonText, size === 'sm' && {fontSize: 13}, {color: ink}]}>{title}</Text>
    </Animated.View>}
  </Pressable>;
}
const buttonTone = StyleSheet.create({
  primary: {backgroundColor: palette.accent}, danger: {backgroundColor: palette.danger}, secondary: {backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.lineStrong},
  tonal: {backgroundColor: palette.tinted}, ghost: {backgroundColor: 'transparent'}, outline: {backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.lineStrong},
});
export function IconButton({name, label, onPress, disabled = false, variant = 'plain', color, size = 40, hitSlop = 4}: {name: IconName; label: string; onPress: () => void; disabled?: boolean; variant?: 'plain' | 'tonal' | 'filled' | 'surface'; color?: string; size?: number; /** dp added around the glyph button; 36 dp buttons use 4 to keep the 44 dp touch target */ hitSlop?: number}) {
  const fg = color || (variant === 'filled' ? '#FFFFFF' : palette.ink), press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} hitSlop={hitSlop} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    {({pressed}) => <Animated.View style={[ui.iconButton, {width: size, height: size, borderRadius: size / 2}, variant === 'tonal' && {backgroundColor: palette.tinted}, variant === 'filled' && {backgroundColor: palette.accent}, variant === 'surface' && {backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.line}, disabled && ui.disabled, pressed && {backgroundColor: variant === 'filled' ? palette.accentPressed : palette.tinted}, {transform: [{scale: press.scale}]}]}>
      <Icon name={name} color={fg} size={Math.round(size * 0.5)}/>
    </Animated.View>}
  </Pressable>;
}
export function Fab({icon = 'plus', label, onPress, extended}: {icon?: IconName; label: string; onPress: () => void; extended?: boolean}) {
  const press = usePress(amount.fabScale), appear = useRef(new Animated.Value(0)).current, typing = useKeyboardVisible();
  useEffect(() => {spring(appear, 1, 'pop', {delay: 120}).start();}, [appear]);
  if (typing) return null;
  return <Animated.View style={[ui.fabWrap, {transform: [{scale: Animated.multiply(press.scale, appear)}], opacity: appear}]}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={({pressed}) => [ui.fab, extended && ui.fabExtended, pressed && {backgroundColor: palette.accentPressed}]}>
      <Icon name={icon} color="#FFFFFF" size={24}/>{extended && <Text style={ui.fabText}>{label}</Text>}
    </Pressable>
  </Animated.View>;
}

/* ───────────── Inputs ───────────── */
export function TextField({label, hint, error, style, multiline, ...props}: TextInputProps & {label?: string; hint?: string; error?: string}) {
  const [focused, setFocused] = useState(false);
  return <View style={ui.field}>
    {!!label && <Text style={ui.label}>{label}</Text>}
    <TextInput accessibilityLabel={props.accessibilityLabel || label} placeholderTextColor={palette.subtle} selectionColor={palette.accent} multiline={multiline}
      onFocus={event => {setFocused(true); props.onFocus?.(event);}} onBlur={event => {setFocused(false); props.onBlur?.(event);}}
      style={[ui.input, multiline && ui.inputMultiline, focused && ui.inputFocused, !!error && ui.inputError, style]} {...props}/>
    {(!!error || !!hint) && <Text style={[ui.hint, !!error && {color: palette.danger}]}>{error || hint}</Text>}
  </View>;
}
export function SearchField({value, onChangeText, placeholder = 'Поиск'}: {value: string; onChangeText: (value: string) => void; placeholder?: string}) {
  return <View style={ui.search}>
    <Icon name="search" size={19} color={palette.muted}/>
    <TextInput accessibilityLabel={placeholder} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={palette.muted} style={ui.searchInput} autoCorrect={false}/>
    {value.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Очистить поиск" hitSlop={8} onPress={() => onChangeText('')} style={ui.searchClear}><Icon name="close" size={14} color="#FFFFFF" strokeWidth={2.6}/></Pressable>}
  </View>;
}

/* ───────────── Headers ───────────── */
export function ScreenHeader({title, subtitle, back, action}: {title: string; subtitle?: string; back?: () => void; action?: React.ReactNode}) {
  if (!back) return <LargeHeader title={title} subtitle={subtitle} action={action}/>;
  return <View style={ui.topBar}>
    <IconButton name="arrow-left" label="Назад" onPress={back}/>
    <View style={ui.grow}><Text numberOfLines={1} style={ui.topBarTitle}>{title}</Text>{!!subtitle && <Text numberOfLines={1} style={ui.topBarSubtitle}>{subtitle}</Text>}</View>
    {action}
  </View>;
}
export function LargeHeader({title, subtitle, action, leading}: {title: string; subtitle?: string; action?: React.ReactNode; leading?: React.ReactNode}) {
  return <View style={ui.header}>
    {leading}
    <View style={ui.grow}>{!!subtitle && <Text numberOfLines={1} style={ui.headerEyebrow}>{subtitle}</Text>}<Text numberOfLines={1} style={ui.title}>{title}</Text></View>
    {!!action && <View style={ui.headerActions}>{action}</View>}
  </View>;
}
export function SectionTitle({title, action, count}: {title: string; action?: React.ReactNode; count?: number}) {
  return <View style={ui.sectionTitle}><Text style={ui.sectionText}>{title}{count !== undefined && <Text style={ui.sectionCount}>  {count}</Text>}</Text>{action}</View>;
}
export function LinkButton({title, onPress}: {title: string; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} hitSlop={8} onPress={onPress}>{({pressed}) => <Text style={[ui.link, pressed && {opacity: .6}]}>{title}</Text>}</Pressable>;
}

/* ───────────── Feedback ───────────── */
export function Notice({text, tone = 'info', action}: {text: string; tone?: 'info' | 'error' | 'success' | 'warning'; action?: React.ReactNode}) {
  const map = {error: [palette.danger, palette.dangerSoft, 'alert'], success: [palette.success, palette.successSoft, 'check-circle'], warning: [palette.warning, palette.warningSoft, 'alert'], info: [palette.info, palette.infoSoft, 'info']} as const;
  const [fg, , icon] = map[tone];
  return <View accessibilityRole={tone === 'error' ? 'alert' : 'text'} style={[ui.notice, {backgroundColor: palette.surfaceAlt}]}><Icon name={icon} size={18} color={fg}/><Text style={[ui.noticeText, {color: palette.ink}]}>{text}</Text>{action}</View>;
}
export function Skeleton({height = 72, count = 3}: {height?: number; count?: number}) {
  return <Shimmer style={{gap: space.md}}>{Array.from({length: count}, (_, index) => <View key={index} style={[ui.skeleton, {height}]}/>)}</Shimmer>;
}

/* ───────────── Identity ───────────── */
const avatarPalette = isDark
  ? [['#2D2A5C', '#B9B5FF'], ['#173552', '#8CC4F5'], ['#4A1F32', '#F49AC0'], ['#163D2B', '#7EDCA9'], ['#46331A', '#F2C27E'], ['#33224F', '#C9A8FA'], ['#123C40', '#7FD3DB']]
  : [['#E8E7FF', '#4F46E5'], ['#E2F0FD', '#1D6FC2'], ['#FCE7EF', '#BE3A6B'], ['#E2F5EA', '#16834A'], ['#FFF0DC', '#B26A09'], ['#EEE5FB', '#7C3AED'], ['#E1F4F6', '#0E7C86']];
function hash(text: string) {let value = 0; for (let index = 0; index < text.length; index++) value = (value * 31 + text.charCodeAt(index)) | 0; return Math.abs(value);}
/** First letters of the first two words that start with a letter or digit: «Друг (азерболс)» → «Д», «Кошa Б.» → «КБ». */
export function initials(name: string) {return name.trim().split(/\s+/).map(part => part.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase() || '•';}
/** Decoded avatar photos by asset id (memory only, small LRU; a new photo has a new asset id). */
const avatarPhotos = new Map<string, string>(), avatarLoading = new Map<string, Promise<string>>();
function loadAvatarPhoto(id: string): Promise<string> {
  const hit = avatarPhotos.get(id); if (hit) return Promise.resolve(hit);
  const running = avatarLoading.get(id); if (running) return running;
  const task = bridge.fetchAssetImage(id, 8 * 1024 * 1024).then(value => {
    avatarPhotos.set(id, value.dataUri); if (avatarPhotos.size > 64) avatarPhotos.delete(avatarPhotos.keys().next().value!);
    return value.dataUri;
  }).finally(() => avatarLoading.delete(id));
  avatarLoading.set(id, task); return task;
}
export function forgetAvatarPhotos() {avatarPhotos.clear();}
export function Avatar({name, size = 44, ring, photoId}: {name: string; size?: number; ring?: boolean; photoId?: string | null}) {
  const [bg, fg] = avatarPalette[hash(name || '?') % avatarPalette.length];
  const [uri, setUri] = useState<string | null>(photoId ? avatarPhotos.get(photoId) ?? null : null), [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!photoId) {setUri(null); return;}
    let alive = true; setUri(avatarPhotos.get(photoId) ?? null);
    if (!avatarPhotos.has(photoId)) loadAvatarPhoto(photoId).then(value => {if (alive) setUri(value);}).catch(() => {if (alive) setFailed(photoId);});
    return () => {alive = false;};
  }, [photoId]);
  const shape = {width: size, height: size, borderRadius: size / 2};
  return <View style={[shape, {backgroundColor: bg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden'}, ring && {borderWidth: 2, borderColor: palette.surface}]}>
    {uri && photoId && failed !== photoId ? <Image source={{uri}} style={shape} resizeMode="cover" resizeMethod="resize" onError={() => setFailed(photoId)}/>
      : <Text style={{fontSize: size * .36, fontWeight: '700', color: fg}}>{initials(name)}</Text>}
  </View>;
}
export function AvatarStack({names, size = 26, max = 4}: {names: string[]; size?: number; max?: number}) {
  const shown = names.slice(0, max), extra = names.length - shown.length;
  return <View style={ui.row}>{shown.map((name, index) => <View key={name + index} style={{marginLeft: index ? -size * .3 : 0}}><Avatar name={name} size={size} ring/></View>)}{extra > 0 && <View style={[ui.avatarExtra, {width: size, height: size, borderRadius: size / 2, marginLeft: -size * .3}]}><Text style={ui.avatarExtraText}>+{extra}</Text></View>}</View>;
}
/** A row's glyph: monochrome, no coloured tile (area D ОП-2). The icon sits in a `size` x `size` square so rows keep their alignment. */
export function Glyph({icon, size = 44}: {icon: IconName; size?: number}) {
  return <View style={{width: size, height: size, alignItems: 'center', justifyContent: 'center'}}><Icon name={icon} color={palette.muted} size={Math.min(24, Math.round(size * .5))} strokeWidth={1.7}/></View>;
}

/* ───────────── Surfaces & lists ───────────── */
export function Card({children, onPress, style, accessibilityLabel}: {children: React.ReactNode; onPress?: () => void; style?: StyleProp<ViewStyle>; accessibilityLabel?: string}) {
  const press = usePress(amount.pressScale);
  if (!onPress) return <View style={[ui.card, style]}>{children}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    {({pressed}) => <Animated.View style={[ui.card, style, pressed && ui.cardPressed, {transform: [{scale: press.scale}]}]}>{children}</Animated.View>}
  </Pressable>;
}
export function Row({title, detail, icon, onPress, trailing, leading}: {title: string; detail?: string; icon?: IconName; onPress?: () => void; trailing?: React.ReactNode; leading?: React.ReactNode}) {
  const content = <>{leading || <Glyph icon={icon || 'folder'} size={36}/>}<View style={ui.grow}><Text numberOfLines={1} style={ui.rowTitle}>{title}</Text>{detail ? <Text numberOfLines={2} style={ui.rowDetail}>{detail}</Text> : null}</View>{trailing || (onPress && <Icon name="chevron-right" size={18} color={palette.subtle}/>)}</>;
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({pressed}) => [ui.listRow, pressed && ui.cardPressed]}>{content}</Pressable> : <View style={ui.listRow}>{content}</View>;
}
export function ListGroup({children, title, footer}: {children: React.ReactNode; title?: string; footer?: string}) {
  const items = React.Children.toArray(children).filter(Boolean);
  return <View style={{gap: space.sm}}>
    {!!title && <Text style={ui.groupTitle}>{title}</Text>}
    <View style={ui.group}>{items.map((child, index) => <View key={index}>{index > 0 && <View style={ui.groupDivider}/>}{child}</View>)}</View>
    {!!footer && <Text style={ui.groupFooter}>{footer}</Text>}
  </View>;
}
export function ListItem({title, detail, icon, onPress, trailing, value, danger, leading, lines = 2}: {lines?: number; title: string; detail?: string; icon?: IconName; onPress?: () => void; trailing?: React.ReactNode; value?: string; danger?: boolean; leading?: React.ReactNode}) {
  const content = <>
    {leading || (icon && <Icon name={icon} size={22} color={danger ? palette.danger : palette.muted}/>)}
    <View style={ui.grow}><Text numberOfLines={lines} style={[ui.itemTitle, danger && {color: palette.danger}]}>{title}</Text>{detail ? <Text numberOfLines={3} style={ui.itemDetail}>{detail}</Text> : null}</View>
    {value ? <Text numberOfLines={1} style={ui.itemValue}>{value}</Text> : null}
    {trailing || (onPress && <Icon name="chevron-right" size={18} color={palette.subtle}/>)}
  </>;
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({pressed}) => [ui.item, pressed && {backgroundColor: palette.surfaceAlt}]}>{content}</Pressable> : <View style={ui.item}>{content}</View>;
}
export function KeyValue({label, value, icon}: {label: string; value: React.ReactNode; icon?: IconName}) {
  return <View style={ui.kv}>{!!icon && <Icon name={icon} size={18} color={palette.muted}/>}<Text style={ui.kvLabel}>{label}</Text><View style={ui.kvValue}>{typeof value === 'string' || typeof value === 'number' ? <Text numberOfLines={2} style={ui.kvValueText}>{value}</Text> : value}</View></View>;
}
export function Divider() {return <View style={ui.divider}/>;}

/* ───────────── Chips, badges, progress ───────────── */
export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
/** Status colours colour the word only, never a filled shape (the pill keeps its name for the callers). */
const toneColors: Record<Tone, [string, string]> = {neutral: [palette.muted, 'transparent'], accent: [palette.accent, 'transparent'], success: [palette.success, 'transparent'], warning: [palette.warning, 'transparent'], danger: [palette.danger, 'transparent'], info: [palette.muted, 'transparent']};
export function Pill({label, tone = 'neutral', icon}: {label: string; tone?: Tone; icon?: IconName}) {
  const [fg, bg] = toneColors[tone];
  return <View style={[ui.pill, {backgroundColor: bg}]}>{!!icon && <Icon name={icon} size={12} color={fg} strokeWidth={2.2}/>}<Text numberOfLines={1} style={[ui.pillText, {color: fg}]}>{label}</Text></View>;
}
export function Badge({count, tone = 'accent'}: {count: number | string; tone?: 'accent' | 'danger' | 'muted'}) {
  const pop = useRef(new Animated.Value(0)).current, shown = !(count === 0 || count === '');
  useEffect(() => {if (shown) spring(pop, 1, 'pop').start(); else pop.setValue(0);}, [shown, pop]);
  if (!shown) return null;
  const text = typeof count === 'number' && count > 99 ? '99+' : count;
  return <Animated.View style={[ui.badge, {backgroundColor: tone === 'danger' ? palette.danger : tone === 'muted' ? palette.subtle : palette.accent, transform: [{scale: pop.interpolate({inputRange: [0, 1], outputRange: [.6, 1]})}]}]}>{typeof text === 'number' ? <Roll value={text} style={ui.badgeText}/> : <Text style={ui.badgeText}>{text}</Text>}</Animated.View>;
}
export function Chip({label, selected, onPress, icon, count}: {label: string; selected?: boolean; onPress?: () => void; icon?: IconName; count?: number}) {
  const press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityState={{selected: !!selected}} accessibilityLabel={label} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    <Animated.View style={[ui.chip, selected && ui.chipSelected, {transform: [{scale: press.scale}]}]}>
      {!!icon && <Icon name={icon} size={15} color={selected ? palette.inverse : palette.text}/>}
      <Text numberOfLines={1} style={[ui.chipText, selected && {color: palette.inverse}]}>{label}</Text>
      {count !== undefined && <Roll value={count} style={[ui.chipCount, selected && {color: 'rgba(255,255,255,.8)'}]}/>}
    </Animated.View>
  </Pressable>;
}
export function ChipRow({children}: {children: React.ReactNode}) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ui.chipRow} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}
export function ProgressBar({value, color = palette.accent, height = 6, track = palette.sunken}: {value: number; color?: string; height?: number; track?: string}) {
  const width = `${Math.max(0, Math.min(100, value))}%` as const;
  return <View accessibilityRole="progressbar" accessibilityValue={{min: 0, max: 100, now: Math.round(value)}} style={{height, borderRadius: height, backgroundColor: track, overflow: 'hidden'}}><View style={{height, width, borderRadius: height, backgroundColor: color}}/></View>;
}
export function ProgressRing({value, size = 52, stroke = 5, color = palette.accent, label}: {value: number; size?: number; stroke?: number; color?: string; label?: string}) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, clamped = Math.max(0, Math.min(100, value));
  return <View style={{width: size, height: size, alignItems: 'center', justifyContent: 'center'}}>
    <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={palette.sunken} strokeWidth={stroke} fill="none"/>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${c} ${c}`} strokeDashoffset={c * (1 - clamped / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`}/>
    </Svg>
    <Text style={{fontSize: size * .26, fontWeight: '700', color: palette.ink}}>{label ?? `${Math.round(clamped)}%`}</Text>
  </View>;
}

/* ───────────── Styles ───────────── */
export const ui = StyleSheet.create({
  fill: {flex: 1}, grow: {flex: 1, minWidth: 0}, row: {flexDirection: 'row', alignItems: 'center', gap: space.md},
  screen: {flex: 1, backgroundColor: palette.bg},
  content: {paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: 128, gap: space.md}, // the last row clears the floating button and the home dock
  card: {backgroundColor: palette.tinted, borderRadius: radius.lg, padding: 14, gap: 10},
  cardPressed: {backgroundColor: palette.sunken},
  title: {...type.largeTitle, color: palette.ink}, subtitle: {...type.subhead, color: palette.muted, marginTop: 2},
  body: {...type.body, color: palette.text}, label: {...type.subhead, fontWeight: '600', color: palette.text},
  header: {flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingTop: 12, paddingBottom: 8},
  headerEyebrow: {...type.caption, fontWeight: '500', color: palette.muted, marginBottom: 1}, headerActions: {flexDirection: 'row', alignItems: 'center', gap: 4},
  topBar: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: space.xs, paddingRight: space.sm, minHeight: 60, backgroundColor: palette.bg},
  topBarTitle: {...type.headline, color: palette.ink}, topBarSubtitle: {...type.caption, color: palette.muted, marginTop: 1},
  sectionTitle: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, marginTop: space.xs},
  sectionText: {fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.ink}, sectionCount: {color: palette.subtle, fontWeight: '600'},
  link: {...type.subhead, fontWeight: '700', color: palette.accent},
  button: {minHeight: 48, borderRadius: radius.lg, paddingHorizontal: space.lg, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm},
  buttonSm: {minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 5}, buttonLg: {minHeight: 52, borderRadius: radius.lg},
  primary: {backgroundColor: palette.ink}, danger: {backgroundColor: palette.danger}, secondary: {backgroundColor: palette.tinted}, ghost: {backgroundColor: 'transparent'},
  buttonText: {fontSize: 15, fontWeight: '600', letterSpacing: -.1}, disabled: {opacity: .4}, pressed: {opacity: .7},
  iconButton: {height: 44, width: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center'},
  fabWrap: {position: 'absolute', right: space.lg, bottom: space.lg},
  fab: {height: 56, minWidth: 56, borderRadius: radius.lg, backgroundColor: palette.accent, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: space.sm, ...shadow.fab},
  fabExtended: {paddingHorizontal: space.lg}, fabText: {color: '#FFFFFF', fontSize: 14, fontWeight: '600'},
  field: {gap: 6}, input: {minHeight: 48, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 11, borderWidth: 1, borderColor: palette.lineStrong, backgroundColor: palette.surface, fontSize: 16, color: palette.ink},
  inputMultiline: {minHeight: 88, textAlignVertical: 'top'}, inputFocused: {borderColor: palette.ink, borderWidth: 1.5}, inputError: {borderColor: palette.danger},
  hint: {...type.caption, color: palette.muted},
  search: {flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.lg, backgroundColor: palette.tinted, paddingHorizontal: 14, minHeight: 44},
  searchInput: {flex: 1, minHeight: 44, color: palette.ink, fontSize: 16, paddingVertical: 8}, searchClear: {width: 20, height: 20, borderRadius: 10, backgroundColor: palette.subtle, alignItems: 'center', justifyContent: 'center'},
  notice: {flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 9}, noticeText: {flex: 1, fontSize: 13, lineHeight: 19},
  skeleton: {borderRadius: radius.xl, backgroundColor: palette.sunken},
  avatarExtra: {backgroundColor: palette.sunken, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: palette.surface}, avatarExtraText: {fontSize: 10, fontWeight: '700', color: palette.text},
  listRow: {flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, minHeight: 64, backgroundColor: palette.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  rowIcon: {width: 42, height: 42, backgroundColor: palette.surfaceAlt, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center'},
  rowTitle: {...type.bodyStrong, color: palette.ink}, rowDetail: {...type.subhead, color: palette.muted, marginTop: 1},
  group: {backgroundColor: palette.surface, marginHorizontal: -space.lg},
  groupTitle: {fontSize: 13, lineHeight: 18, fontWeight: '500', color: palette.muted, marginTop: 8}, groupFooter: {...type.caption, fontWeight: '400', color: palette.muted, paddingHorizontal: 4},
  groupDivider: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginLeft: 56},
  item: {flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: space.lg, paddingVertical: 12, minHeight: 56},
  itemTitle: {...type.body, color: palette.ink}, itemDetail: {fontSize: 14, lineHeight: 19, color: palette.muted, marginTop: 1}, itemValue: {fontSize: 14, color: palette.muted, maxWidth: 160},
  kv: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40}, kvLabel: {...type.body, color: palette.muted, width: 110}, kvValue: {flex: 1, alignItems: 'flex-end'}, kvValueText: {...type.body, fontWeight: '600', color: palette.ink, textAlign: 'right'},
  divider: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line},
  pill: {flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', paddingVertical: 2}, pillText: {fontSize: 12.5, fontWeight: '500'},
  badge: {minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: 'center', justifyContent: 'center'}, badgeText: {color: '#FFFFFF', fontSize: 11, fontWeight: '800'},
  chipRow: {gap: space.sm, paddingRight: space.lg},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.lineStrong},
  chipSelected: {backgroundColor: palette.ink, borderColor: palette.ink}, chipText: {fontSize: 14, fontWeight: '500', color: palette.ink}, chipCount: {fontSize: 12, fontWeight: '700', color: palette.subtle},
});
export const uistyles = ui;
