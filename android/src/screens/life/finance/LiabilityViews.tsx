import React, {useMemo, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {useResource} from '../../../api';
import {ListSkeleton} from '../../../components/Skeleton';
import {count} from '../../../format';
import {limitWord} from '../../../gora/finance-ui';
import {
  counterpartyOf, dayLabel, daysLeftLabel, daysUntil, directionLabel, formatMoney, liabilityTitle, paidShare, paths,
  type Liability, type LiabilityKind, type UpcomingPayment,
} from '../../../gora/liabilities';
import {palette} from '../../../theme';
import {Button, EnterRow, ErrorState, HairRow, ProgressBar, StateView, type IconName} from '../../../ui';

/** The glyph of an item: a debt by its direction (I owe goes out, owed to me comes in), a card, a loan. Each its own. */
export const liabilityIcon = (item: Pick<Liability, 'kind' | 'direction'>): IconName => item.kind === 'credit_card' ? 'dollar' : item.kind === 'loan' ? 'layers' : item.direction === 'owed_to_me' ? 'arrow-down' : 'arrow-up-right';
export const KIND_ICON: Record<LiabilityKind, IconName> = {debt: 'arrow-up-right', credit_card: 'dollar', loan: 'layers'};
const EMPTY: Record<LiabilityKind, {title: string; hint: string; add: string}> = {
  debt: {title: 'Долгов нет', hint: 'Записывайте, кто кому должен.', add: 'Новый долг'},
  credit_card: {title: 'Карт нет', hint: 'Добавьте кредитную карту, чтобы видеть лимит и платежи.', add: 'Новая карта'},
  loan: {title: 'Кредитов нет', hint: 'Добавьте кредит, чтобы видеть график платежей.', add: 'Новый кредит'},
};

/** The muted lines of a row: who or how much is left, then the next payment in words. «просрочено» is a word, not a coloured pill. */
export function liabilityLines(item: Liability): {line: string; overdue: boolean; limit: string | null} {
  const st = item.status, next = st.nextPayment, title = liabilityTitle(item), overdue = st.overdue && !item.closed;
  const days = next ? daysUntil(next.date) : null;
  const who = item.kind === 'debt' ? [directionLabel(item.direction), counterpartyOf(item) !== title ? counterpartyOf(item) : ''].filter(Boolean).join(' · ')
    : item.kind === 'loan' && st.loan ? `Осталось ${count(st.loan.paymentsLeft, 'платёж', 'платежа', 'платежей')}` : item.kind === 'credit_card' && st.card ? `Доступно ${formatMoney(st.card.available, item.currency)}` : '';
  const when = item.closed ? 'закрыто' : next ? `следующий платёж ${dayLabel(next.date)} · ${formatMoney(next.amount, item.currency)}${days !== null && !overdue ? ` · ${daysLeftLabel(days).toLowerCase()}` : ''}` : item.kind === 'debt' ? 'без срока' : '';
  return {line: [who, when, overdue ? 'просрочено' : ''].filter(Boolean).join('\n'), overdue, limit: item.kind === 'credit_card' && !item.closed ? limitWord(st.card?.utilization) : null};
}

/** One debt, card or loan in a list: its glyph, the title, the amount left on the right, two muted lines, a thin ink line for the share paid or the limit used. */
export function LiabilityRow({item, first, onPress}: {item: Liability; first: boolean; onPress: () => void}) {
  const {line, overdue, limit} = liabilityLines(item), st = item.status, title = liabilityTitle(item);
  const share = item.kind === 'credit_card' ? (st.card && !item.closed ? st.card.utilization * 100 : null) : !item.closed && st.paid > 0 ? paidShare(item) * 100 : null;
  const text = [line, limit].filter(Boolean).join('\n');
  return <View style={item.closed ? {opacity: .6} : undefined}>
    <HairRow first={first} icon={liabilityIcon(item)} title={title} titleStrong lines={2} line={text || undefined} lineLines={4} value={formatMoney(st.remaining, item.currency)}
      label={`${title}, осталось ${formatMoney(st.remaining, item.currency)}${overdue ? ', просрочено' : ''}${limit ? `, ${limit}` : ''}`} onPress={onPress}/>
    {share !== null ? <View style={s.bar}><ProgressBar value={share} color={palette.ink} height={3}/></View> : null}
  </View>;
}

/** Долги / Кредитки / Кредиты: open items first, then the word «Показать закрытые». */
export function LiabilityList({kind, active, writable, onOpen, onAdd}: {kind: LiabilityKind; active: boolean; writable: boolean; onOpen: (item: Liability) => void; onAdd: () => void}) {
  const [showClosed, setShowClosed] = useState(false);
  const list = useResource<Liability[]>(paths.list(kind, showClosed), {active, topics: ['finance'], cache: false});
  const items = useMemo(() => [...(list.data || [])].sort((a, b) => Number(a.closed) - Number(b.closed)), [list.data]);
  const empty = EMPTY[kind];
  if (list.forbidden) return <StateView icon="lock" title="Нет доступа для этого телефона" detail="Роль телефона не открывает раздел «Личные данные»."/>;
  if (list.loading && !list.data) return <ListSkeleton count={4} rowHeight={72}/>;
  if (list.error && !list.data) return <ErrorState what={kind === 'debt' ? 'долги' : kind === 'credit_card' ? 'карты' : 'кредиты'} detail={list.error} onRetry={() => void list.reload()}/>;
  return <View>
    {items.length ? items.map((item, index) => <EnterRow key={item.id} index={index} scope={`fin-${kind}`} itemKey={item.id}><LiabilityRow item={item} first={index === 0} onPress={() => onOpen(item)}/></EnterRow>)
      : <StateView icon={KIND_ICON[kind]} title={showClosed ? 'Здесь пусто' : empty.title} detail={empty.hint} action={writable && !showClosed ? <Button title={empty.add} variant="secondary" onPress={onAdd}/> : undefined}/>}
    <HairRow first={!items.length} title={showClosed ? 'Скрыть закрытые' : 'Показать закрытые'} titleStrong chevron onPress={() => setShowClosed(value => !value)}/>
  </View>;
}

/** «Ближайшие платежи»: the payee, the date in words and the amount; the overdue ones say «просрочено». */
export function UpcomingRows({items, onOpen}: {items: readonly (UpcomingPayment & {title: string; when: string})[]; onOpen: (id: string) => void}) {
  return <>{items.map((item, index) => <HairRow key={`${item.id}:${item.date}`} first={index === 0} icon={liabilityIcon(item)} title={item.title} titleStrong={item.overdue} lines={2} lineLines={2} line={item.overdue ? `${item.when} · просрочено` : item.when}
    value={formatMoney(item.amount, item.currency, item.direction === 'owed_to_me')} label={`${item.title}, ${item.when}${item.overdue ? ', просрочено' : ''}, ${formatMoney(item.amount, item.currency)}`} onPress={() => onOpen(item.id)}/>)}</>;
}
const s = StyleSheet.create({bar: {marginLeft: 68, marginRight: 16, marginTop: -6, marginBottom: 8}});
