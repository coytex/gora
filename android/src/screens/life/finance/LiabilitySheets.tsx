import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {DateField} from '../../../components/DatePicker';
import {useLeaveGuard} from '../../../components/LeaveGuard';
import {OFFLINE_CODES} from '../../../gora/contracts';
import {paths as peoplePaths, type PersonRow} from '../../../gora/people';
import {
  buildLiabilityInput, currencySymbol, CURRENCIES, dayToIso, deviceTimeZone, editableMoney, emptyForm, formatMoney, formFromLiability, isoToDay,
  KIND_LABEL, parseMoney, paymentVerb, REMINDERS, todayDay, type Liability, type LiabilityDetail, type LiabilityForm, type LiabilityKind,
} from '../../../gora/liabilities';
import {call, errorCode, errorText, rpcPath} from '../../../native';
import {useNav} from '../../../nav';
import {palette} from '../../../theme';
import {Button, Chip, ChipRow, Notice, ScreenHeader, Segmented, Sheet, TextField, ui, useToast} from '../../../ui';

type Account = {id: string; name: string; currency: string; balance: number};
const EDIT_TITLE: Record<LiabilityKind, string> = {debt: 'Изменить долг', credit_card: 'Изменить карту', loan: 'Изменить кредит'};
const NEW_TITLE: Record<LiabilityKind, string> = {debt: 'Новый долг', credit_card: 'Новая карта', loan: 'Новый кредит'};

/** The large amount field with the currency sign (tabular, a hairline box instead of a coloured tile). */
export function AmountInput({value, onChange, currency, label, autoFocus, error}: {value: string; onChange: (value: string) => void; currency: string; label: string; autoFocus?: boolean; error?: string}) {
  return <View style={{gap: 6}}>
    <Text style={ui.label}>{label}</Text>
    <View style={[s.amountBox, !!error && {borderColor: palette.danger}]}>
      <View style={ui.grow}><TextField value={value} onChangeText={onChange} placeholder="0" keyboardType="decimal-pad" style={s.amountInput} autoFocus={autoFocus} accessibilityLabel={label}/></View>
      <Text style={s.currency}>{currencySymbol(currency)}</Text>
    </View>
    {error ? <Text style={s.error}>{error}</Text> : null}
  </View>;
}

/** «Внести платёж» / «Мне вернули»: prefilled with the next payment, today, optional account and note. */
export function PaymentSheet({visible, liability, onClose, onDone}: {visible: boolean; liability: Liability | null; onClose: () => void; onDone: (detail: LiabilityDetail) => void}) {
  const toast = useToast();
  const accounts = useResource<Account[]>(visible ? rpcPath('finance.accountsList', {}) : null, {topics: ['finance'], cache: false});
  const [amount, setAmount] = useState(''), [date, setDate] = useState<string | null>(null), [note, setNote] = useState(''), [accountId, setAccountId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    if (!visible || !liability) return;
    setAmount(editableMoney(liability.status.nextPayment?.amount ?? null)); setDate(dayToIso(todayDay())); setNote(''); setAccountId(null); setError('');
  }, [visible, liability?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!liability) return null;
  const currency = liability.currency, minor = amount.trim() ? parseMoney(amount) : null;
  const usable = (accounts.data || []).filter(account => account.currency === currency);
  const valid = minor !== null && minor > 0, verb = paymentVerb(liability);
  async function save() {
    if (!liability || !valid) return; setBusy(true); setError('');
    try {
      const day = isoToDay(date) || todayDay();
      const result = await call<{payment: unknown; liability: LiabilityDetail}>('finance.liabilities.paymentCreate', {
        liabilityId: liability.id, amount: minor, date: day, ...(note.trim() ? {note: note.trim()} : {}), ...(accountId ? {accountId} : {}),
      }, true);
      toast.show(result?.liability?.closed ? 'Готово — полностью погашено' : 'Платёж записан');
      if (result?.liability) onDone(result.liability);
      invalidate('finance'); onClose();
    } catch (failure) {setError(OFFLINE_CODES.includes(errorCode(failure)) ? 'Нет связи. Платёж не записан' : errorText(failure));}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={verb} subtitle={`Осталось ${formatMoney(liability.status.remaining, currency)}`} footer={
    <Button title={verb} loading={busy} disabled={!valid} onPress={() => void save()}/>
  }>
    {error ? <Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text> : null}
    <AmountInput label="Сумма" value={amount} onChange={setAmount} currency={currency} autoFocus={!liability.status.nextPayment}
      error={amount.trim() && minor === null ? 'Введите сумму, например 5000 или 99,90' : undefined}/>
    {liability.status.remaining > 0 && <ChipRow>
      {liability.status.nextPayment && liability.status.nextPayment.amount !== liability.status.remaining && <Chip label={`Платёж ${formatMoney(liability.status.nextPayment.amount, currency)}`} selected={minor === liability.status.nextPayment.amount} onPress={() => setAmount(editableMoney(liability.status.nextPayment?.amount))}/>}
      {liability.kind === 'credit_card' && liability.status.card?.minPayment ? <Chip label={`Минимум ${formatMoney(liability.status.card.minPayment, currency)}`} selected={minor === liability.status.card.minPayment} onPress={() => setAmount(editableMoney(liability.status.card?.minPayment))}/> : null}
      <Chip label={`Всё ${formatMoney(liability.status.remaining, currency)}`} selected={minor === liability.status.remaining} onPress={() => setAmount(editableMoney(liability.status.remaining))}/>
    </ChipRow>}
    <DateField label="Дата" value={date} onChange={value => setDate(value || dayToIso(todayDay()))}/>
    {usable.length > 0 && <View style={{gap: 8}}>
      <Text style={ui.label}>{liability.direction === 'owed_to_me' ? 'Зачислить на счёт' : 'Списать со счёта'}</Text>
      <ChipRow><Chip label="Не записывать" selected={!accountId} onPress={() => setAccountId(null)}/>{usable.map(account => <Chip key={account.id} label={account.name} selected={accountId === account.id} onPress={() => setAccountId(account.id)}/>)}</ChipRow>
      {accountId ? <Text style={ui.hint}>{liability.direction === 'owed_to_me' ? 'Появится доход в этом счёте.' : 'Появится расход в этом счёте.'}</Text> : null}
    </View>}
    <TextField label="Заметка" value={note} onChangeText={setNote} placeholder="Необязательно" maxLength={300}/>
  </Sheet>;
}

/** Opens the page of a new debt, card or loan, or of an existing one («Изменить»). */
export function openLiabilityEditor(nav: {push: (element: React.ReactNode) => void}, kind: LiabilityKind, liability: Liability | null, onSaved?: (detail: LiabilityDetail) => void) {
  nav.push(<LiabilityEditorPage kind={kind} liability={liability} onSaved={onSaved}/>);
}

/**
 * D21-L «Новый или изменить долг, карту, кредит» (a page: a card or a loan has far more than six fields). «Сохранить» is a word in the header, an edit
 * sends only the changed fields, going back with changes asks once «Сохранить изменения?».
 */
export function LiabilityEditorPage({kind, liability, onSaved}: {kind: LiabilityKind; liability?: Liability | null; onSaved?: (detail: LiabilityDetail) => void}) {
  const nav = useNav(), toast = useToast(), editing = !!liability;
  const start = useMemo(() => liability ? formFromLiability(liability) : emptyForm(kind), [liability, kind]);
  const [form, setForm] = useState<LiabilityForm>(start), [busy, setBusy] = useState(false), [error, setError] = useState(''), [fieldError, setFieldError] = useState<{field: keyof LiabilityForm; text: string} | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  const people = useResource<PersonRow[]>(form.kind === 'debt' ? peoplePaths.list : null, {topics: ['people'], cache: false});
  const suggestions = useMemo(() => {
    const query = form.personName.trim().toLowerCase(); if (!query || form.personId) return [];
    return (people.data || []).filter(person => person.name.toLowerCase().split(/\s+/).some(part => part.startsWith(query)) || person.name.toLowerCase().startsWith(query)).slice(0, 6);
  }, [people.data, form.personName, form.personId]);
  const set = <K extends keyof LiabilityForm>(key: K, value: LiabilityForm[K]) => {setForm(previous => ({...previous, [key]: value})); if (fieldError?.field === key) setFieldError(null);};
  const err = (key: keyof LiabilityForm) => fieldError?.field === key ? fieldError.text : undefined;
  const labels = KIND_LABEL[form.kind];

  async function save() {
    if (busy) return;
    const built = buildLiabilityInput(form, liability ? start : null, editing ? undefined : deviceTimeZone());
    if (!built.ok) {setFieldError({field: built.field, text: built.error}); return;}
    if (editing && !Object.keys(built.input).length) {nav.pop(); return;}
    setBusy(true); setError('');
    try {
      const detail = editing
        ? await call<LiabilityDetail>('finance.liabilities.update', {id: liability!.id, ...built.input}, true)
        : await call<LiabilityDetail>('finance.liabilities.create', built.input, true);
      toast.show(editing ? 'Сохранено' : `${labels.one} добавлен${form.kind === 'credit_card' ? 'а' : ''}`);
      invalidate('finance'); nav.pop();
      if (detail) setTimeout(() => onSaved?.(detail), 0);
    } catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  const guard = useLeaveGuard({dirty, pop: nav.pop, save: () => void save()});
  const title = editing ? EDIT_TITLE[form.kind] : NEW_TITLE[form.kind];
  return <View style={ui.screen}>
    <ScreenHeader title={title} back={guard.leave} action={<Button title="Сохранить" size="sm" variant="ghost" loading={busy} disabled={editing && !dirty} onPress={() => void save()}/>}/>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[ui.content, {gap: 14, paddingBottom: 48}]}>
      {error ? <Notice text={error} tone="error"/> : null}
      {form.kind === 'debt' && <>
        <Segmented value={form.direction} onChange={value => set('direction', value)} options={[{value: 'i_owe', label: 'Я должен'}, {value: 'owed_to_me', label: 'Мне должны'}]}/>
        <View style={{gap: 8}}>
          <TextField label="Кто" value={form.personName} placeholder="Имя, например Саша" maxLength={120} autoFocus={!editing}
            onChangeText={value => setForm(previous => ({...previous, personName: value, personId: null}))} error={err('personName')} hint={form.personId ? 'Связано с досье' : undefined}/>
          {suggestions.length > 0 && <ChipRow>{suggestions.map(person => <Chip key={person.id} icon="user" label={person.name} onPress={() => setForm(previous => ({...previous, personId: person.id, personName: person.name}))}/>)}</ChipRow>}
        </View>
        <AmountInput label="Сколько" value={form.amount} onChange={value => set('amount', value)} currency={form.currency} error={err('amount')}/>
        {editing && <TextField label="Осталось вернуть" value={form.balance} onChangeText={value => set('balance', value)} keyboardType="decimal-pad" placeholder="0" error={err('balance')} hint="Остаток пересчитается на сегодня"/>}
        <DateField label="Вернуть до" value={dayToIso(form.dueDate)} onChange={value => set('dueDate', isoToDay(value))} placeholder="Без срока"/>
        <TextField label="Название" value={form.name} onChangeText={value => set('name', value)} placeholder="Необязательно" maxLength={120}/>
      </>}
      {form.kind === 'credit_card' && <>
        <TextField label="Название" value={form.name} onChangeText={value => set('name', value)} placeholder="Например, Т-Банк" maxLength={120} autoFocus={!editing} error={err('name')}/>
        <AmountInput label="Кредитный лимит" value={form.creditLimit} onChange={value => set('creditLimit', value)} currency={form.currency} error={err('creditLimit')}/>
        <TextField label="Текущий долг по карте" value={form.balance} onChangeText={value => set('balance', value)} keyboardType="decimal-pad" placeholder="0" error={err('balance')}/>
        <View style={s.pair}>
          <View style={s.cell}><TextField label="День выписки" value={form.statementDay} onChangeText={value => set('statementDay', value)} keyboardType="number-pad" placeholder="1–31" maxLength={2} error={err('statementDay')}/></View>
          <View style={s.cell}><TextField label="Платить до" value={form.paymentDueDay} onChangeText={value => set('paymentDueDay', value)} keyboardType="number-pad" placeholder="1–31" maxLength={2} error={err('paymentDueDay')}/></View>
        </View>
        <View style={s.pair}>
          <View style={s.cell}><TextField label="Льготный период, дней" value={form.graceDays} onChangeText={value => set('graceDays', value)} keyboardType="number-pad" placeholder="напр. 55" maxLength={3} error={err('graceDays')}/></View>
          <View style={s.cell}><TextField label="Мин. платёж, %" value={form.minPaymentPercent} onChangeText={value => set('minPaymentPercent', value)} keyboardType="decimal-pad" placeholder="напр. 3" maxLength={6} error={err('minPaymentPercent')}/></View>
        </View>
        <TextField label="Ставка, % годовых" value={form.annualRate} onChangeText={value => set('annualRate', value)} keyboardType="decimal-pad" placeholder="Необязательно" maxLength={7} error={err('annualRate')}/>
      </>}
      {form.kind === 'loan' && <>
        <TextField label="Название" value={form.name} onChangeText={value => set('name', value)} placeholder="Например, ипотека" maxLength={120} autoFocus={!editing} error={err('name')}/>
        <AmountInput label="Сумма кредита" value={form.amount} onChange={value => set('amount', value)} currency={form.currency} error={err('amount')}/>
        <View style={s.pair}>
          <View style={s.cell}><TextField label="Ставка, % годовых" value={form.annualRate} onChangeText={value => set('annualRate', value)} keyboardType="decimal-pad" placeholder="напр. 12,5" maxLength={7} error={err('annualRate')}/></View>
          <View style={s.cell}><TextField label="Срок, мес." value={form.termMonths} onChangeText={value => set('termMonths', value)} keyboardType="number-pad" placeholder="напр. 60" maxLength={3} error={err('termMonths')}/></View>
        </View>
        <DateField label="Дата выдачи" value={dayToIso(form.startDate)} onChange={value => set('startDate', isoToDay(value))} placeholder="Сегодня"/>
        <View style={{gap: 8}}><Text style={ui.label}>Тип платежа</Text><Segmented value={form.paymentType} onChange={value => set('paymentType', value)} options={[{value: 'annuity', label: 'Аннуитет'}, {value: 'differentiated', label: 'Дифференц.'}]}/></View>
        <TextField label="Ежемесячный платёж" value={form.monthlyPayment} onChangeText={value => set('monthlyPayment', value)} keyboardType="decimal-pad" placeholder="Посчитаем сами" error={err('monthlyPayment')}/>
        <TextField label="Осталось выплатить сейчас" value={form.balance} onChangeText={value => set('balance', value)} keyboardType="decimal-pad" placeholder={editing ? '' : 'Если кредит уже гасится'} error={err('balance')}/>
      </>}
      <View style={{gap: 8}}><Text style={ui.label}>Валюта</Text><ChipRow>{CURRENCIES.map(code => <Chip key={code} label={`${currencySymbol(code)} ${code}`} selected={form.currency === code} onPress={() => set('currency', code)}/>)}</ChipRow></View>
      <View style={{gap: 8}}>
        <Text style={ui.label}>Напоминания</Text>
        <ChipRow>{REMINDERS.map(option => <Chip key={option.label} label={option.label} selected={JSON.stringify([...form.remindDays].sort()) === JSON.stringify([...option.days].sort())} onPress={() => set('remindDays', option.days)}/>)}</ChipRow>
        {form.remindDays.length > 0 && <TextField label="Во сколько" value={form.remindTime} onChangeText={value => set('remindTime', value)} keyboardType="numbers-and-punctuation" placeholder="10:00" maxLength={5} error={err('remindTime')}/>}
      </View>
      <TextField label="Заметка" value={form.note} onChangeText={value => set('note', value)} multiline maxLength={1000}/>
    </ScrollView>
    {guard.sheet}
  </View>;
}

const s = StyleSheet.create({
  error: {fontSize: 13, color: palette.danger},
  pair: {flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start'}, cell: {flexGrow: 1, flexBasis: 130, minWidth: 130},
  amountBox: {flexDirection: 'row', alignItems: 'center', borderRadius: 14, borderWidth: 1, borderColor: palette.lineStrong, paddingHorizontal: 16},
  currency: {fontSize: 24, fontWeight: '600', color: palette.muted},
  amountInput: {flex: 1, fontSize: 28, fontWeight: '700', backgroundColor: 'transparent', minHeight: 60, color: palette.ink, borderWidth: 0, fontVariant: ['tabular-nums']},
});
void Pressable; void formatMoney;
