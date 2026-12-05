import React, {useMemo, useState} from 'react';
import {PixelRatio, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {useUndo} from '../../../components/Manage';
import {SectionLabel} from '../../../components/Rows';
import {ListSkeleton} from '../../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../../components/ServiceGate';
import {count} from '../../../format';
import {limitWord} from '../../../gora/finance-ui';
import {
  cardEntries, counterpartyOf, dayLabel, daysLeftLabel, daysUntil, directionLabel, formatMoney, KIND_LABEL, liabilityTitle, paidShare, paths, paymentVerb,
  type LiabilityDetail, type Payment, type ScheduleRow,
} from '../../../gora/liabilities';
import {OFFLINE_CODES} from '../../../gora/contracts';
import {call, errorCode, errorText} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {ActionSheet, Button, HairRow, IconButton, ProgressBar, ResourceView, Roll, ScreenHeader, ui, useConfirm, useToast} from '../../../ui';
import {openPerson} from '../../people';
import {openLiabilityEditor, PaymentSheet} from './LiabilitySheets';
import {liabilityIcon} from './LiabilityViews';

export function openLiability(nav: {push: (element: React.ReactNode) => void}, id: string) {nav.push(<LiabilityScreen id={id}/>);}

/** A label and its value: side by side, one under the other at a large font or 320 dp. */
function Fact({label, value, onPress}: {label: string; value: string; onPress?: () => void}) {
  const stacked = PixelRatio.getFontScale() >= 1.3;
  return <HairRow title={label} line={stacked ? value : undefined} lineLines={3} value={stacked ? undefined : value} label={`${label}: ${value}`} onPress={onPress} chevron={!!onPress}/>;
}

/**
 * D20 «Долг, кредитка, кредит»: the header says the kind in words, «⋯» holds «Изменить», «Открыть досье», «Закрыть запись» and «Удалить». The status
 * is «Осталось 120 000 ₽» with an ink line and the words «Закрыто» / «Просрочено»; the main button is the verb («Внести платёж» / «Мне вернули»).
 * «Сведения», the schedule of a loan and the history follow. Paying offline says «Нет связи. Платёж не записан».
 */
function LiabilityBody({id}: {id: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), canWrite = useCanWrite('hub'), confirm = useConfirm();
  const res = useResource<LiabilityDetail>(paths.get(id), {active, topics: ['finance'], cache: false});
  const [sheet, setSheet] = useState<'' | 'pay' | 'menu'>(''), [fullSchedule, setFullSchedule] = useState(false), [hiddenPayments, setHiddenPayments] = useState<string[]>([]), [hiddenPurchases, setHiddenPurchases] = useState<string[]>([]);
  const item = res.data;
  const schedule = useMemo(() => {
    const rows = item?.schedule || []; if (fullSchedule || rows.length <= 9) return rows;
    const at = Math.max(0, rows.findIndex(row => row.state === 'next')), start = Math.max(0, at - 2);
    return rows.slice(start, start + 9);
  }, [item?.schedule, fullSchedule]);
  const setDetail = (detail: LiabilityDetail) => res.setData(() => detail);
  const kindWord = !item ? '' : item.kind === 'debt' ? directionLabel(item.direction) : item.kind === 'credit_card' ? 'Кредитная карта' : 'Кредит';

  async function toggleClosed() {
    if (!item) return;
    const was = item.closed;
    try {
      const detail = await call<LiabilityDetail>('finance.liabilities.update', {id: item.id, closed: !was}, true); if (detail) setDetail(detail); invalidate('finance');
      undo.changed(was ? 'Запись снова открыта' : 'Закрыто', () => call('finance.liabilities.update', {id: item.id, closed: was}, true).then(() => invalidate('finance')));
    } catch (failure) {toast.show(OFFLINE_CODES.includes(errorCode(failure)) ? 'Нет связи. Не сохранено' : errorText(failure), 'error');}
  }
  /** The server keeps no copy of a deleted record: one question with a verb, then it is gone. */
  function askDelete() {
    if (!item) return;
    const victim = item;
    confirm.ask({title: `Удалить запись «${liabilityTitle(victim)}» и историю платежей?`, confirm: 'Удалить запись', danger: true, onConfirm: () => {
      call('finance.liabilities.delete', {id: victim.id}, true).then(() => {invalidate('finance'); nav.pop(); toast.show('Запись удалена');}).catch(failure => toast.show(errorText(failure), 'error'));
    }});
  }
  /** `paymentDelete` has no restore: hide now, send only when «Отменить» is not tapped. */
  function removePayment(payment: Payment) {
    setHiddenPayments(list => [...list, payment.id]);
    undo.deferred(`платёж ${formatMoney(payment.amount, item?.currency)}`, () => call('finance.liabilities.paymentDelete', {id: payment.id}, true),
      () => setHiddenPayments(list => list.filter(entry => entry !== payment.id)), () => {setHiddenPayments(list => list.filter(entry => entry !== payment.id)); invalidate('finance');});
  }
  /** A card purchase is an expense paid with the card: deleting it deletes that operation and lowers the debt. */
  function removePurchase(entry: {id: string; amount: number}) {
    setHiddenPurchases(list => [...list, entry.id]);
    undo.deferred(`покупка ${formatMoney(entry.amount, item?.currency)}`, () => call('finance.transactionsDelete', {id: entry.id}, true),
      () => setHiddenPurchases(list => list.filter(value => value !== entry.id)), () => {setHiddenPurchases(list => list.filter(value => value !== entry.id)); invalidate('finance');});
  }

  const st = item?.status, cur = item?.currency ?? 'RUB', next = st?.nextPayment, owedToMe = item?.kind === 'debt' && item.direction === 'owed_to_me';
  const payments = (item?.payments || []).filter(payment => !hiddenPayments.includes(payment.id));
  const entries = item?.kind === 'credit_card' ? cardEntries((item.purchases || []).filter(purchase => !hiddenPurchases.includes(purchase.transactionId)), payments) : [];
  const total = item ? (item.kind === 'credit_card' ? item.creditLimit : item.amount) : null;
  const person = item?.kind === 'debt' ? counterpartyOf(item) : '';
  const menuActions = item ? [
    {label: 'Изменить', icon: 'edit' as const, onPress: () => setTimeout(() => openLiabilityEditor(nav, item.kind, item, setDetail), 260)},
    ...(item.personId ? [{label: 'Открыть досье', icon: 'user' as const, onPress: () => openPerson(nav, item.personId!)}] : []),
    {label: item.closed ? 'Открыть снова' : 'Закрыть запись', icon: item.closed ? 'refresh' as const : 'archive' as const, onPress: () => void toggleClosed()},
    {label: 'Удалить', icon: 'trash' as const, danger: true, onPress: askDelete},
  ] : [];
  return <View style={ui.screen}>
    <ScreenHeader title={item ? liabilityTitle(item) : 'Запись'} subtitle={kindWord || undefined} back={nav.pop} action={item && canWrite ? <IconButton name="more" label="Действия" onPress={() => setSheet('menu')}/> : undefined}/>
    <ResourceView fill res={res} what="запись" section="Финансы" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={5} rowHeight={64}/></View>}
      empty={{icon: 'wallet', title: 'Не удалось открыть', hint: 'Запись не найдена.', actionLabel: 'Назад', onAction: nav.pop}} isEmpty={data => !data}>
      {() => item && st ? <ScrollView contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]} tintColor={palette.accent}/>}>
        <View style={s.status}>
          <View style={s.statusHead}>
            <Text style={s.statusLabel}>{item.kind === 'credit_card' ? 'Долг по карте' : owedToMe ? 'Осталось вернуть' : 'Осталось'}</Text>
            {item.closed ? <Text style={s.word}>Закрыто</Text> : st.overdue ? <Text style={s.word}>Просрочено</Text> : null}
          </View>
          <Roll value={formatMoney(st.remaining, cur)} style={s.sum}/>
          {total ? <Text style={s.meta}>{item.kind === 'credit_card' ? `Лимит ${formatMoney(total, cur)}` : `из ${formatMoney(total, cur)} · возвращено ${formatMoney(st.paid, cur)}`}</Text> : null}
          {item.kind === 'credit_card' && st.card ? <View style={{gap: 6, marginTop: 8}}>
            <ProgressBar value={st.card.utilization * 100} color={palette.ink} height={6}/>
            <Text style={s.meta}>Использовано {Math.round(st.card.utilization * 100)}% · доступно {formatMoney(st.card.available, cur)}{limitWord(st.card.utilization) ? ` · ${limitWord(st.card.utilization)}` : ''}</Text>
          </View> : total ? <View style={{marginTop: 8}}><ProgressBar value={paidShare(item) * 100} color={palette.ink} height={6}/></View> : null}
        </View>
        {!item.closed && st.remaining > 0 && canWrite ? <View style={s.pay}><Button title={paymentVerb(item)} onPress={() => setSheet('pay')}/></View> : null}
        {!item.closed ? <HairRow first icon="calendar" title={next ? `${owedToMe ? 'Вернуть' : 'Следующий платёж'} ${dayLabel(next.date, undefined, true)}` : item.kind === 'debt' ? 'Срок возврата не указан' : 'Ближайшего платежа нет'}
          line={next ? daysLeftLabel(daysUntil(next.date), st.overdue) : undefined} value={next ? formatMoney(next.amount, cur) : undefined} titleStrong={st.overdue} lines={2}/> : null}

        <SectionLabel title="Сведения"/>
        {item.kind === 'debt' ? <>
          <Fact label="Кто" value={person || '—'} onPress={person && item.personId ? () => openPerson(nav, item.personId!) : undefined}/>
          <Fact label="Направление" value={directionLabel(item.direction)}/>
          {item.dueDate ? <Fact label="Вернуть до" value={dayLabel(item.dueDate, undefined, true)}/> : null}
          {item.amount ? <Fact label="Сумма долга" value={formatMoney(item.amount, cur)}/> : null}
        </> : null}
        {item.kind === 'credit_card' ? <>
          {item.creditLimit ? <Fact label="Лимит" value={formatMoney(item.creditLimit, cur)}/> : null}
          {st.card ? <Fact label="Использовано" value={formatMoney(item.creditLimit ? item.creditLimit - st.card.available : st.remaining, cur)}/> : null}
          {st.card?.graceEnd ? <Fact label="Льготный до" value={`${dayLabel(st.card.graceEnd)}${(st.card.graceDaysLeft ?? 99) <= 3 ? ` · ${daysLeftLabel(st.card.graceDaysLeft, (st.card.graceDaysLeft ?? 0) < 0).toLowerCase()}` : ''}`}/> : null}
          {st.card ? <Fact label="Минимум" value={formatMoney(st.card.minPayment, cur)}/> : null}
          {st.card?.lastStatement ? <Fact label="Выписка" value={dayLabel(st.card.lastStatement)}/> : null}
          {item.statementDay ? <Fact label="День выписки" value={`${item.statementDay}-е число`}/> : null}
          {item.paymentDueDay ? <Fact label="Платить до" value={`${item.paymentDueDay}-го числа`}/> : null}
          {item.graceDays ? <Fact label="Без процентов" value={count(item.graceDays, 'день', 'дня', 'дней')}/> : null}
          {item.minPaymentPercent !== null && item.minPaymentPercent !== undefined ? <Fact label="Мин. платёж" value={`${String(item.minPaymentPercent).replace('.', ',')}% от долга`}/> : null}
          {item.annualRate ? <Fact label="Ставка" value={`${String(item.annualRate).replace('.', ',')}% годовых`}/> : null}
        </> : null}
        {item.kind === 'loan' ? <>
          {item.annualRate !== null ? <Fact label="Ставка" value={`${String(item.annualRate).replace('.', ',')}% годовых`}/> : null}
          {st.loan ? <Fact label="Платёж в месяц" value={formatMoney(st.loan.monthlyPayment, cur)}/> : null}
          {st.loan?.endDate ? <Fact label="Окончание" value={dayLabel(st.loan.endDate, undefined, true)}/> : null}
          {st.loan ? <Fact label="Осталось платежей" value={String(st.loan.paymentsLeft)}/> : null}
          {item.termMonths ? <Fact label="Срок" value={`${item.termMonths} мес. · ${item.paymentType === 'differentiated' ? 'дифференц.' : 'аннуитет'}`}/> : null}
          {st.loan ? <Fact label="Проценты выплачено из" value={`${formatMoney(st.interestPaid, cur)} из ${formatMoney(st.loan.totalInterest, cur)}`}/> : null}
        </> : null}
        {item.note ? <HairRow title={item.note} lines={6} icon="notebook-pen"/> : null}

        {item.kind === 'loan' && (item.schedule || []).length > 0 ? <>
          <SectionLabel title="График платежей" count={(item.schedule || []).length}/>
          {schedule.map((row, index) => <ScheduleItem key={row.n} row={row} currency={cur} first={index === 0}/>)}
          {(item.schedule || []).length > 9 ? <HairRow title={fullSchedule ? 'Свернуть график' : 'Весь график'} titleStrong chevron onPress={() => setFullSchedule(value => !value)}/> : null}
        </> : null}

        <SectionLabel title={item.kind === 'credit_card' ? 'Покупки и платежи' : owedToMe ? 'Возвраты' : 'Платежи'} count={(item.kind === 'credit_card' ? entries.length : payments.length) || undefined}/>
        {item.kind === 'credit_card' ? (entries.length ? entries.map((entry, index) => <HairRow key={`${entry.kind}-${entry.id}`} first={index === 0} icon={entry.kind === 'purchase' ? 'arrow-up-right' : 'check-circle'}
            title={`${entry.kind === 'purchase' ? '+' : '−'}${formatMoney(entry.amount, cur)}`} line={[entry.title, dayLabel(entry.date, undefined, true), entry.note].filter(Boolean).join(' · ')} lineLines={3}
            actions={canWrite ? [{name: 'delete', label: entry.kind === 'purchase' ? 'Удалить покупку' : 'Удалить платёж'}] : undefined} onAction={() => entry.kind === 'purchase' ? removePurchase(entry) : removePayment(entry.payment)}
            onLongPress={canWrite ? () => entry.kind === 'purchase' ? removePurchase(entry) : removePayment(entry.payment) : undefined}/>)
          : <Text style={s.none}>Покупок и платежей пока не было.</Text>)
        : payments.length ? payments.map((payment, index) => <HairRow key={payment.id} first={index === 0} icon="check-circle" title={formatMoney(payment.amount, cur)} line={[dayLabel(payment.date, undefined, true), payment.transactionId ? 'записано в счёт' : '', payment.note].filter(Boolean).join(' · ')} lineLines={3}
            actions={canWrite ? [{name: 'delete', label: 'Удалить платёж'}] : undefined} onAction={() => removePayment(payment)} onLongPress={canWrite ? () => removePayment(payment) : undefined}/>) : <Text style={s.none}>{owedToMe ? 'Пока ничего не вернули.' : 'Платежей пока не было.'}</Text>}
      </ScrollView> : null}
    </ResourceView>
    <PaymentSheet visible={sheet === 'pay'} liability={item ?? null} onClose={() => setSheet('')} onDone={setDetail}/>
    <ActionSheet visible={sheet === 'menu'} onClose={() => setSheet('')} title={item ? liabilityTitle(item) : undefined} actions={menuActions}/>
    {confirm.sheet}
  </View>;
}
export function LiabilityScreen({id}: {id: string}) {return <ServiceGate area="hub" section="Финансы"><LiabilityBody id={id}/></ServiceGate>;}

function ScheduleItem({row, currency, first}: {row: ScheduleRow; currency: string; first: boolean}) {
  const next = row.state === 'next';
  return <View style={row.state === 'past' ? {opacity: .55} : undefined}><HairRow first={first} icon={liabilityIcon({kind: 'loan', direction: null})} title={`${dayLabel(row.date)}${next ? ' · ближайший' : ''}`} titleStrong={next} lines={2}
    line={`долг ${formatMoney(row.principal, currency)} · проценты ${formatMoney(row.interest, currency)}\nостаток ${formatMoney(row.balance, currency)}`} lineLines={3} value={formatMoney(row.payment, currency)}/></View>;
}
const s = StyleSheet.create({
  content: {paddingBottom: 120}, status: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12},
  statusHead: {flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap'}, statusLabel: {fontSize: 13, color: palette.muted}, word: {fontSize: 14, fontWeight: '600', color: palette.ink},
  sum: {fontSize: 32, lineHeight: 40, fontWeight: '700', color: palette.ink, letterSpacing: -.5, fontVariant: ['tabular-nums']}, meta: {fontSize: 13, color: palette.muted, marginTop: 2, fontVariant: ['tabular-nums']},
  pay: {paddingHorizontal: 16, paddingBottom: 12}, none: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8},
});
