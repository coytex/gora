import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon, type IconName} from '../icons';
import {FadeIn, ListSkeleton} from './Skeleton';
import {palette, space, type} from '../theme';
import {Button} from '../ui-base';
import {NoAccess} from './NoAccess';
import {recheckAccess, type RoleForbidden} from '../gora/device-access';
import {OFFLINE_CODES} from '../gora/contracts/errors';
import {OFFLINE_TEXT} from '../gora/errors-ru';

/**
 * The one vocabulary of states every page shares (plan «Gora Mobile 2.0», area spec §0.2): Загрузка, Пусто, Ошибка, Нет связи,
 * Нет доступа. A state is a monochrome glyph, one fact as the title, one line of help and, when there is something to do, ONE button
 * with a word. No coloured tile, no illustration, no raw error: the detail is the Russian text of the error code.
 */
/** The codes of a server that has no such procedure yet (a newer phone, an older server): a calm sentence instead of «Повторить». */
const SERVER_LACKS = ['PROCEDURE_MISSING', 'METHOD_NOT_SUPPORTED', 'NOT_IMPLEMENTED'];
export const STATE_TEXT = {
  loading: 'Загрузка…',
  errorTitle: (what: string) => `Не удалось загрузить ${what}`,
  retry: 'Повторить',
  serverLacks: 'Сервер ещё не умеет это',
  serverLacksHint: 'Обновите Gora на сервере, и этот раздел заработает.',
  offlineTitle: 'Нет связи',
  offlineDetail: 'Данные появятся, когда связь вернётся.',
  /** the thin line over data that is still on screen */
  refreshFailed: 'Не удалось обновить',
} as const;

/** The base block: a glyph, a title, a detail, an action. `loading` swaps the glyph for a skeleton-calm spinner-free placeholder. */
export function StateView({icon = 'inbox', title, detail, action, loading = false}: {icon?: IconName; title: string; detail?: string; action?: React.ReactNode; loading?: boolean}) {
  return <View accessibilityLiveRegion="polite" style={st.state}>
    <View style={st.glyph}>{loading ? <View style={st.dots}>{[0, 1, 2].map(index => <View key={index} style={[st.dot, {opacity: .35 + index * .25}]}/>)}</View> : <Icon name={icon} color={palette.muted} size={28} strokeWidth={1.7}/>}</View>
    <Text style={st.title}>{title}</Text>{!!detail && <Text style={st.detail}>{detail}</Text>}{!!action && <View style={st.action}>{action}</View>}
  </View>;
}

/** Загрузка: skeleton rows of the final shape, never a spinner in the middle of the page. */
export function LoadingState({rows = 5, rowHeight = 60}: {rows?: number; rowHeight?: number}) {
  return <ListSkeleton count={rows} rowHeight={rowHeight}/>;
}
/** Пусто: one fact, one line of help, one button with a word when there is something to create. */
export function EmptyState({icon = 'inbox', title, hint, actionLabel, onAction}: {icon?: IconName; title: string; hint?: string; actionLabel?: string; onAction?: () => void}) {
  return <StateView icon={icon} title={title} detail={hint} action={actionLabel && onAction ? <Button title={actionLabel} variant="secondary" onPress={onAction}/> : undefined}/>;
}
/** Ошибка: «Не удалось загрузить {what}», the reason in words, «Повторить». */
export function ErrorState({what, title, detail, onRetry, retrying = false}: {what: string; /** the whole title when «Не удалось загрузить …» does not fit the noun («Корзина недоступна») */ title?: string; detail?: string; onRetry?: () => void; retrying?: boolean}) {
  return <StateView icon="alert" title={title ?? STATE_TEXT.errorTitle(what)} detail={detail} action={onRetry ? <Button title={STATE_TEXT.retry} variant="secondary" loading={retrying} onPress={onRetry}/> : undefined}/>;
}
/** Нет связи: only for a page that has nothing cached; with data the global bar (A30) says it and the data stays. */
export function OfflineState({onRetry, detail = STATE_TEXT.offlineDetail}: {onRetry?: () => void; detail?: string}) {
  return <StateView icon="wifi" title={STATE_TEXT.offlineTitle} detail={detail} action={onRetry ? <Button title={STATE_TEXT.retry} variant="secondary" onPress={onRetry}/> : undefined}/>;
}
/** The thin line over data that is still on screen: «Не удалось обновить · Повторить». */
export function RefreshFailed({text = STATE_TEXT.refreshFailed, onRetry}: {text?: string; onRetry?: () => void}) {
  return <View accessibilityRole="alert" style={st.thin}>
    <Text style={st.thinText}>{text}</Text>
    {onRetry ? <Pressable accessibilityRole="button" accessibilityLabel={STATE_TEXT.retry} hitSlop={8} onPress={onRetry} style={st.thinAction}><Text style={st.thinLink}>{STATE_TEXT.retry}</Text></Pressable> : null}
  </View>;
}

/** The part of a `useResource` result a page needs to pick its state. */
export interface StateSource<T> {data: T | null; error: string; code?: string; status?: number; forbidden?: RoleForbidden | null; loading: boolean; stale?: boolean; reload: () => Promise<void> | void}
export type PageState = 'content' | 'loading' | 'noaccess' | 'offline' | 'error' | 'empty';
/**
 * Which of the five states a page is in. The order is the rule: a role refusal beats everything (and has no retry), loading with
 * nothing cached shows the skeleton, no data and a failure is offline or an error, data that is empty is empty, otherwise content.
 */
export function pageState<T>(source: StateSource<T>, isEmpty: (data: T) => boolean = data => Array.isArray(data) && data.length === 0): PageState {
  if (source.forbidden) return 'noaccess';
  if (source.data === null || source.data === undefined) {
    if (source.loading && !source.error) return 'loading';
    if (source.error) return source.code && OFFLINE_CODES.includes(source.code) ? 'offline' : 'error';
    return source.loading ? 'loading' : 'empty';
  }
  return isEmpty(source.data) ? 'empty' : 'content';
}
/**
 * `<ResourceView res={…} what="чаты" empty={{title: 'Чатов пока нет'}} skeleton={<ListSkeleton/>}>{data => …}</ResourceView>`: the five states
 * in one place. Data on screen stays on screen when a refresh fails (one thin line above it), and a role refusal replaces the page
 * with NoAccess without a retry.
 */
export function ResourceView<T>({res, what, errorTitle, section, empty, isEmpty, skeleton, onBack, fill = false, children}: {res: StateSource<T>; /** the content is a ScrollView of its own that must take the rest of the screen (a page); false inside a ScrollView */ fill?: boolean; what: string; /** the failure title in the spec's words («Память недоступна») */ errorTitle?: string; /** the page name for NoAccess */ section?: string; empty?: {icon?: IconName; title: string; hint?: string; actionLabel?: string; onAction?: () => void}; isEmpty?: (data: T) => boolean; skeleton?: React.ReactNode; onBack?: () => void; children: (data: T) => React.ReactNode}) {
  const state = pageState(res, isEmpty);
  const retry = () => void res.reload();
  if (state === 'noaccess') return <NoAccess info={res.forbidden ?? null} section={section ?? what} onBack={onBack} onRecheck={async () => {await recheckAccess(); await res.reload();}}/>;
  if (state === 'loading') return <>{skeleton ?? <LoadingState/>}</>;
  if (state === 'offline') return <OfflineState onRetry={retry} detail={res.error && res.error !== OFFLINE_TEXT ? res.error : undefined}/>;
  if (state === 'error' && res.code && SERVER_LACKS.includes(res.code)) return <EmptyState icon="cloud" title={STATE_TEXT.serverLacks} hint={STATE_TEXT.serverLacksHint}/>;
  if (state === 'error') return <ErrorState what={what} title={errorTitle} detail={res.error} onRetry={retry}/>;
  if (state === 'empty') return <EmptyState icon={empty?.icon} title={empty?.title ?? 'Здесь пока пусто'} hint={empty?.hint} actionLabel={empty?.actionLabel} onAction={empty?.onAction}/>;
  return <FadeIn style={fill ? st.fill : st.flat}>{res.error ? <RefreshFailed onRetry={retry}/> : null}{children(res.data as T)}</FadeIn>;
}

const st = StyleSheet.create({
  state: {alignItems: 'center', justifyContent: 'center', paddingVertical: 40, paddingHorizontal: space.xl, gap: 6},
  glyph: {width: 56, height: 48, alignItems: 'center', justifyContent: 'center', marginBottom: 4},
  dots: {flexDirection: 'row', gap: 6}, dot: {width: 8, height: 8, borderRadius: 4, backgroundColor: palette.muted},
  title: {...type.headline, color: palette.ink, textAlign: 'center'},
  detail: {...type.body, fontSize: 14, color: palette.muted, textAlign: 'center', maxWidth: 300},
  action: {alignSelf: 'center', marginTop: space.sm},
  thin: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 36, paddingHorizontal: space.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  thinText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted}, thinAction: {minHeight: 44, justifyContent: 'center'}, thinLink: {fontSize: 13, fontWeight: '600', color: palette.accent},
  flat: {flex: 0}, fill: {flex: 1},
});
