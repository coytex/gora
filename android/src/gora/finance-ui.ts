import {dayLabel} from '../format';
import {toMs} from '../screens/life/shared';
import {formatMoney, parseSignedMoney, type OverviewTotal} from './liabilities';

/**
 * D18-D21 pure helpers: operations by day, the words of a row, the sums of the month, the summary of the overview, the pair of operations
 * that makes a transfer. Money is integer minor units. Colour never carries a sign: a minus and a plus do, in ink.
 */
export type Account = {id: string; name: string; currency: string; balance: number; archivedAt?: unknown; sortOrder?: number};
export type Tx = {id: string; accountId: string | null; liabilityId?: string | null; type: string; amount: number; category: string | null; note: string | null; date: unknown};
export type TxKind = 'expense' | 'income' | 'transfer';
export const kindOf = (type: string): TxKind => type === 'income' ? 'income' : type === 'expense' ? 'expense' : 'transfer';
export const signed = (tx: Pick<Tx, 'type' | 'amount'>) => kindOf(tx.type) === 'income' ? tx.amount : kindOf(tx.type) === 'expense' ? -tx.amount : 0;
export const TX_PAGE = 50;
export const TRANSFER_CATEGORY = 'Перевод';

/** Operations grouped by local day, newest first: «Сегодня», «Вчера», «12 ноя». An undated one goes last as «Без даты». */
export function txGroups(list: readonly Tx[]): {key: string; title: string; items: Tx[]}[] {
  const groups = new Map<string, {key: string; title: string; items: Tx[]}>();
  const sorted = [...list].sort((a, b) => (toMs(b.date) ?? -Infinity) - (toMs(a.date) ?? -Infinity));
  for (const tx of sorted) {
    const ms = toMs(tx.date), date = ms === null ? null : new Date(ms), key = date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : 'none';
    const group = groups.get(key) ?? {key, title: ms === null ? 'Без даты' : dayLabel(ms), items: []};
    group.items.push(tx); groups.set(key, group);
  }
  return [...groups.values()];
}
export const txTitle = (tx: Pick<Tx, 'type' | 'category' | 'note'>) => tx.category?.trim() || (kindOf(tx.type) === 'income' ? 'Доход' : kindOf(tx.type) === 'expense' ? 'Расход' : 'Перевод');
/** The muted line: the note, then the account (left out inside one account's page). */
export const txLine = (tx: Pick<Tx, 'note'>, where: string | null) => [tx.note?.trim() || null, where].filter(Boolean).join(' · ');
/** «−1 840,50 ₽» for an expense, «+210 000 ₽» for income, no sign for a transfer. */
export const txAmountText = (tx: Pick<Tx, 'type' | 'amount'>, currency: string) => kindOf(tx.type) === 'expense' ? formatMoney(-tx.amount, currency) : formatMoney(tx.amount, currency, kindOf(tx.type) === 'income');

/** This month's income and expense per currency. */
export function monthSums(list: readonly Tx[], currencyOf: (tx: Tx) => string, now = new Date()): {currency: string; income: number; expense: number}[] {
  const sums = new Map<string, {currency: string; income: number; expense: number}>();
  for (const tx of list) {
    if (tx.category === TRANSFER_CATEGORY) continue;
    const ms = toMs(tx.date); if (ms === null) continue;
    const date = new Date(ms); if (date.getFullYear() !== now.getFullYear() || date.getMonth() !== now.getMonth()) continue;
    const currency = currencyOf(tx), entry = sums.get(currency) ?? {currency, income: 0, expense: 0};
    if (kindOf(tx.type) === 'income') entry.income += tx.amount; else if (kindOf(tx.type) === 'expense') entry.expense += tx.amount;
    sums.set(currency, entry);
  }
  return [...sums.values()];
}
/** «За месяц: расходы 32 000 ₽ · доходы 80 000 ₽» without the empty halves; null when nothing moved. */
export function monthText(sum: {currency: string; income: number; expense: number} | undefined): string | null {
  if (!sum || (!sum.income && !sum.expense)) return null;
  return `За месяц: ${[sum.expense ? `расходы ${formatMoney(sum.expense, sum.currency)}` : null, sum.income ? `доходы ${formatMoney(sum.income, sum.currency)}` : null].filter(Boolean).join(' · ')}`;
}

/** The summary of the overview: only the non-zero rows, one per currency, «Я должен», «Мне должны», «В месяц». */
export function summaryRows(totals: readonly OverviewTotal[]): {key: string; label: string; text: string}[] {
  const rows: {key: string; label: string; text: string}[] = [];
  for (const total of totals) {
    const tag = totals.length > 1 ? ` · ${total.currency}` : '';
    if (total.totalDebt > 0) rows.push({key: `debt-${total.currency}`, label: `Я должен${tag}`, text: formatMoney(total.totalDebt, total.currency)});
    if (total.owedToMe > 0) rows.push({key: `owed-${total.currency}`, label: `Мне должны${tag}`, text: formatMoney(total.owedToMe, total.currency)});
    if (total.monthlyObligations > 0) rows.push({key: `month-${total.currency}`, label: `В месяц${tag}`, text: formatMoney(total.monthlyObligations, total.currency)});
  }
  return rows;
}
/** A card from 90 % of its limit is «лимит почти исчерпан» in words, not in a red bar. */
export const LIMIT_NEAR = .9;
export const limitWord = (utilization: number | null | undefined) => utilization !== null && utilization !== undefined && utilization >= LIMIT_NEAR ? 'лимит почти исчерпан' : null;

/**
 * A transfer between two accounts. The server has no «to» account on a transfer, so the phone writes the two halves it can: an expense on
 * «Откуда» and an income on «Куда», both in the category «Перевод». Balances come out right and each half can be undone by itself.
 */
export function transferInputs(input: {from: string; to: string; cents: number; date: number; note: string | null}) {
  const base = {category: TRANSFER_CATEGORY, amount: input.cents, date: input.date, ...(input.note ? {note: input.note} : {})};
  return [{...base, accountId: input.from, type: 'expense'}, {...base, accountId: input.to, type: 'income'}];
}
/** What a deleted account costs: «Удалить счёт «Карта» вместе с 48 операциями?». Null for an empty account (it just goes, with «Отменить»). */
export function deleteAccountText(name: string, operations: number): string | null {
  if (operations <= 0) return null;
  const word = operations % 10 === 1 && operations % 100 !== 11 ? 'операцией' : 'операциями';
  return `Удалить счёт «${name}» вместе с ${operations} ${word}?`;
}

/**
 * finance.accountsUpdate input from the «Счёт» sheet: only what the user actually changed. `balance` goes out only when the typed
 * amount differs from the account's current one, so renaming an account with a negative balance cannot flip or reset it.
 * Returns null when the balance text is not a valid (signed) amount.
 */
export function accountUpdateInput(account: Pick<Account, 'id' | 'name' | 'currency' | 'balance'>, form: {name: string; currency: string; balanceText: string}): Record<string, unknown> | null {
  const blank = !form.balanceText.trim(), cents = blank ? account.balance : parseSignedMoney(form.balanceText);
  if (cents === null) return null;
  const input: Record<string, unknown> = {id: account.id};
  if (form.name.trim() !== account.name) input.name = form.name.trim();
  if (form.currency !== account.currency) input.currency = form.currency;
  if (cents !== account.balance) input.balance = cents;
  return input;
}
