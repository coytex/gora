import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {DateField} from '../../../components/DatePicker';
import {call, errorText} from '../../../native';
import {palette} from '../../../theme';
import {Button, Chip, ChipRow, Segmented, Sheet, TextField, ui, useToast} from '../../../ui';
import {TRANSFER_CATEGORY, accountUpdateInput, kindOf, transferInputs, type Account, type Tx} from '../../../gora/finance-ui';
import {CURRENCIES, SYMBOL, editableMoney, liabilityTitle, parseMoney, parseSignedMoney, type Liability} from '../../../gora/liabilities';
import {toIso, toMs} from '../shared';
import {AmountInput} from './LiabilitySheets';

type Kind = 'expense' | 'income' | 'transfer';
const Refusal = ({text}: {text: string}) => text ? <Text accessibilityLiveRegion="polite" style={s.error}>{text}</Text> : null;

/**
 * D21-T «Операция» (a form sheet, six fields): Расход · Доход · Перевод, Сумма (large, tabular, the currency sign), Счёт (chips; an expense may be
 * paid by an open card), Категория (chips of earlier ones and an input), Дата, Заметка. «Перевод» replaces Счёт and Категория with «Откуда» and «Куда».
 * «Добавить» / «Сохранить», in an edit «Удалить» as a ghost word. A refusal is a red line at the top; the amount is never rolled.
 */
export function TxSheet({visible, tx, onClose, accounts, cards, defaultAccountId, categories, onDelete}: {visible: boolean; tx: Tx | null; onClose: () => void; accounts: Account[]; cards: Liability[]; defaultAccountId: string | null; categories: string[]; onDelete?: (tx: Tx) => void}) {
  const toast = useToast();
  const [kind, setKind] = useState<Kind>('expense'), [amount, setAmount] = useState(''), [category, setCategory] = useState(''), [note, setNote] = useState(''), [date, setDate] = useState<string | null>(null);
  const [account, setAccount] = useState<string | null>(null), [card, setCard] = useState<string | null>(null), [from, setFrom] = useState<string | null>(null), [to, setTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!visible) return;
    setKind(tx ? kindOf(tx.type) : 'expense'); setAmount(tx ? editableMoney(tx.amount) : ''); setCategory(tx?.category || ''); setNote(tx?.note || '');
    setDate(tx ? toIso(tx.date) : new Date().toISOString()); setAccount(tx ? tx.accountId : defaultAccountId || accounts[0]?.id || null); setCard(tx?.liabilityId ?? null);
    setFrom(defaultAccountId || accounts[0]?.id || null); setTo(accounts.find(item => item.id !== (defaultAccountId || accounts[0]?.id))?.id ?? null); setError(''); setTouched(false);
  }, [visible, tx]); // eslint-disable-line react-hooks/exhaustive-deps
  const cents = parseMoney(amount), dateMs = toMs(date), paying = kind === 'expense' ? card : null, transfer = kind === 'transfer' && !tx;
  const currency = (paying && cards.find(item => item.id === paying)?.currency) || accounts.find(item => item.id === (transfer ? from : account))?.currency || accounts[0]?.currency || 'RUB';
  const amountError = touched && (cents === null || cents <= 0) ? 'Введите сумму, например 1 250,50' : undefined;
  const transferError = transfer && touched && (!from || !to || from === to) ? 'Выберите два разных счёта' : undefined;
  async function save() {
    setTouched(true);
    if (cents === null || cents <= 0 || dateMs === null || busy || (transfer && (!from || !to || from === to))) return;
    setBusy(true); setError('');
    try {
      if (transfer) {
        const [out, into] = transferInputs({from: from!, to: to!, cents, date: dateMs, note: note.trim() || null});
        const first = await call<{id: string}>('finance.transactionsCreate', out, true);
        try {await call('finance.transactionsCreate', into, true);}
        catch (failure) {if (first?.id) await call('finance.transactionsDelete', {id: first.id}, true).catch(() => undefined); throw failure;}
        toast.show('Перевод записан');
      } else {
        const type = tx && kindOf(tx.type) === 'transfer' ? tx.type : kind, source = paying ? {liabilityId: paying} : {accountId: account};
        if (tx) await call('finance.transactionsUpdate', {id: tx.id, ...source, ...(paying ? {} : {liabilityId: null}), type, amount: cents, category: category.trim() || null, note: note.trim() || null, date: dateMs}, true);
        else await call('finance.transactionsCreate', {...(paying ? {liabilityId: paying} : account ? {accountId: account} : {}), type, amount: cents, ...(category.trim() ? {category: category.trim()} : {}), ...(note.trim() ? {note: note.trim()} : {}), date: dateMs}, true);
        toast.show(tx ? 'Сохранено' : 'Операция добавлена');
      }
      invalidate('finance'); onClose();
    } catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  const kinds = tx && kindOf(tx.type) === 'transfer' ? null : [{value: 'expense' as Kind, label: 'Расход'}, {value: 'income' as Kind, label: 'Доход'}, ...(tx ? [] : [{value: 'transfer' as Kind, label: 'Перевод'}])];
  return <Sheet visible={visible} onClose={onClose} title={tx ? 'Операция' : 'Новая операция'} footer={<>
    <Button title={tx ? 'Сохранить' : 'Добавить'} loading={busy} onPress={() => void save()}/>
    {tx && onDelete ? <Button title="Удалить" variant="ghost" onPress={() => {onClose(); onDelete(tx);}}/> : null}
  </>}>
    <Refusal text={error}/>
    {kinds ? <Segmented value={kind} onChange={setKind} options={kinds}/> : null}
    <AmountInput label="Сумма" value={amount} onChange={setAmount} currency={currency} autoFocus={!tx} error={amountError}/>
    {transfer ? <>
      <View style={s.group}><Text style={ui.label}>Откуда</Text><ChipRow>{accounts.map(item => <Chip key={item.id} label={item.name} selected={from === item.id} onPress={() => {setFrom(item.id); if (to === item.id) setTo(accounts.find(other => other.id !== item.id)?.id ?? null);}}/>)}</ChipRow></View>
      <View style={s.group}><Text style={ui.label}>Куда</Text><ChipRow>{accounts.filter(item => item.id !== from).map(item => <Chip key={item.id} label={item.name} selected={to === item.id} onPress={() => setTo(item.id)}/>)}</ChipRow>{accounts.length < 2 ? <Text style={s.hint}>Для перевода нужно два счёта.</Text> : null}{transferError ? <Text style={s.error}>{transferError}</Text> : null}</View>
    </> : <>
      {accounts.length > 0 || (kind === 'expense' && cards.length > 0) ? <View style={s.group}>
        <Text style={ui.label}>{kind === 'expense' ? 'Списать с' : 'Счёт'}</Text>
        <ChipRow>
          <Chip label="Без счёта" selected={!account && !paying} onPress={() => {setAccount(null); setCard(null);}}/>
          {accounts.map(item => <Chip key={item.id} label={item.name} selected={!paying && account === item.id} onPress={() => {setAccount(item.id); setCard(null);}}/>)}
          {kind === 'expense' ? cards.map(item => <Chip key={item.id} icon="dollar" label={liabilityTitle(item)} selected={paying === item.id} onPress={() => setCard(item.id)}/>) : null}
        </ChipRow>
        {paying ? <Text style={s.hint}>Покупка с кредитной карты увеличит долг по ней.</Text> : null}
      </View> : null}
      <TextField label="Категория" value={category} onChangeText={setCategory} placeholder="Например, продукты" maxLength={80}/>
      {categories.length > 0 ? <ChipRow>{categories.filter(item => item !== TRANSFER_CATEGORY).map(item => <Chip key={item} label={item} selected={category === item} onPress={() => setCategory(item)}/>)}</ChipRow> : null}
    </>}
    <DateField label="Дата" value={date} onChange={value => setDate(value || new Date().toISOString())}/>
    <TextField label="Заметка" value={note} onChangeText={setNote} multiline maxLength={500}/>
  </Sheet>;
}

/**
 * D21-A «Счёт» (three or four fields): Название, Валюта (₽ $ € and «Другая…» with a code field), «Начальный остаток» when new, «Остаток сейчас» in an
 * edit (a correction: `accountsUpdate` takes the balance). «Создать» / «Сохранить».
 */
export function AccountSheet({visible, account, onClose, onCreated}: {visible: boolean; account: Account | null; onClose: () => void; onCreated?: (id: string) => void}) {
  const toast = useToast();
  const [name, setName] = useState(''), [currency, setCurrency] = useState('RUB'), [other, setOther] = useState(false), [balance, setBalance] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!visible) return;
    setName(account?.name || ''); setCurrency(account?.currency || 'RUB'); setOther(!!account && !CURRENCIES.includes(account.currency)); setBalance(account ? editableMoney(account.balance) : ''); setError(''); setTouched(false);
  }, [visible, account]);
  const cents = balance.trim() ? parseSignedMoney(balance) : 0, code = currency.trim().toUpperCase();
  const codeBad = other && !/^[A-Z]{3}$/.test(code);
  async function save() {
    setTouched(true);
    if (!name.trim() || cents === null || codeBad || busy) return;
    setBusy(true); setError('');
    try {
      if (account) {await call('finance.accountsUpdate', accountUpdateInput(account, {name, currency: other ? code : currency, balanceText: balance}) ?? {id: account.id}, true); toast.show('Сохранено');}
      else {const created = await call<Account>('finance.accountsCreate', {name: name.trim(), currency: other ? code : currency, balance: cents}, true); toast.show('Счёт добавлен'); if (created?.id) onCreated?.(created.id);}
      invalidate('finance'); onClose();
    } catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={account ? 'Счёт' : 'Новый счёт'} footer={<Button title={account ? 'Сохранить' : 'Создать'} loading={busy} onPress={() => void save()}/>}>
    <Refusal text={error}/>
    <TextField label="Название" value={name} onChangeText={setName} placeholder="Карта, наличные, накопления" autoFocus={!account} maxLength={80} error={touched && !name.trim() ? 'Напишите название' : undefined}/>
    <View style={s.group}>
      <Text style={ui.label}>Валюта</Text>
      <ChipRow>
        {CURRENCIES.map(item => <Chip key={item} label={`${SYMBOL[item] ?? item} ${item}`} selected={!other && currency === item} onPress={() => {setCurrency(item); setOther(false);}}/>)}
        <Chip label="Другая…" selected={other} onPress={() => {setOther(true); if (CURRENCIES.includes(currency)) setCurrency('');}}/>
      </ChipRow>
      {other ? <TextField value={currency} onChangeText={value => setCurrency(value.toUpperCase())} placeholder="Код, например GEL" autoCapitalize="characters" maxLength={3} autoFocus error={touched && codeBad ? 'Три латинские буквы' : undefined}/> : null}
    </View>
    <TextField label={account ? 'Остаток сейчас' : 'Начальный остаток'} value={balance} onChangeText={setBalance} placeholder="0" keyboardType="decimal-pad" hint={account ? 'Поправьте, если остаток разошёлся с банком.' : undefined} error={balance.trim() && cents === null ? 'Введите сумму, например 15 000 или 99,90' : undefined}/>
  </Sheet>;
}
const s = StyleSheet.create({group: {gap: 8}, hint: {fontSize: 13, color: palette.muted}, error: {fontSize: 14, color: palette.danger}});
