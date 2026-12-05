import {plural} from '../format';
import {rpcPath} from '../native';

/**
 * finance.liabilities.* (openspec/changes/add-finance-liabilities/contract.md): debts, credit cards and loans.
 * Money is integer minor units (kopecks/cents); calendar dates are "YYYY-MM-DD" in the owner's zone.
 * Everything here is pure so it can be unit-tested without the native bridge.
 */
export type LiabilityKind = 'debt' | 'credit_card' | 'loan';
export type Direction = 'i_owe' | 'owed_to_me';
export type PaymentType = 'annuity' | 'differentiated';
export type Payment = {id: string; liabilityId: string; date: string; amount: number; note: string | null; transactionId: string | null; createdAt?: unknown};
export type ScheduleRow = {n: number; date: string; payment: number; interest: number; principal: number; balance: number; state: 'past' | 'next' | 'future'};
export type CardStatus = {available: number; utilization: number; lastStatement: string | null; graceEnd: string | null; graceDaysLeft: number | null; nextPaymentDate: string | null; minPayment: number};
export type LoanStatus = {monthlyPayment: number; endDate: string | null; paymentsLeft: number; totalInterest: number};
export type LiabilityStatus = {
  /** card-purchases-20261026-v1: what card purchases since the opening date added to the debt. */
  purchased?: number;
  remaining: number; paid: number; interestPaid: number; nextPayment: {date: string; amount: number} | null;
  monthlyObligation: number; overdue: boolean; card?: CardStatus | null; loan?: LoanStatus | null;
};
export type Liability = {
  id: string; kind: LiabilityKind; name: string | null; currency: string; direction: Direction | null;
  personId: string | null; personName: string | null; counterparty: string | null; counterpartyLabel: string | null; note: string | null;
  amount: number | null; openingBalance: number | null; openingDate: string | null; dueDate: string | null;
  creditLimit: number | null; graceDays: number | null; statementDay: number | null; paymentDueDay: number | null; minPaymentPercent: number | null;
  annualRate: number | null; termMonths: number | null; startDate: string | null; paymentType: PaymentType | null; monthlyPayment: number | null;
  remindDays: number[] | null; remindTime: string | null; timeZone: string | null; closed: boolean; closedAt: unknown; createdAt: unknown; updatedAt: unknown;
  lastPayment: Payment | null; paymentsCount: number; purchasesCount?: number; status: LiabilityStatus;
};
/** A credit-card purchase: an expense paid with the card (it adds to the debt). */
export type Purchase = {transactionId: string; date: string; amount: number; category: string | null; note: string | null; at?: unknown};
export type LiabilityDetail = Liability & {payments?: Payment[]; schedule?: ScheduleRow[]; purchases?: Purchase[]};

/**
 * 2.0.0-beta.35 «Покупки и платежи» of a credit card: purchases (+, the debt grows) and payments (−), newest first in one list.
 */
export type CardEntry = {kind: 'purchase'; id: string; date: string; amount: number; title: string; note: string | null} | {kind: 'payment'; id: string; date: string; amount: number; title: string; note: string | null; payment: Payment};
export function cardEntries(purchases: Purchase[], payments: Payment[]): CardEntry[] {
  const out: CardEntry[] = [
    ...purchases.map(item => ({kind: 'purchase' as const, id: item.transactionId, date: item.date, amount: item.amount, title: item.category || 'Покупка', note: item.note})),
    ...payments.map(item => ({kind: 'payment' as const, id: item.id, date: item.date, amount: item.amount, title: 'Платёж по карте', note: item.note, payment: item})),
  ];
  return out.sort((a, b) => b.date.localeCompare(a.date) || (a.kind === b.kind ? 0 : a.kind === 'purchase' ? -1 : 1));
}
/** «Сбер · кредитная карта · доступно 58 800 ₽» for the expense form's «Списать с». */
export function cardSourceLabel(card: Pick<Liability, 'name' | 'counterparty' | 'counterpartyLabel' | 'personName' | 'kind' | 'currency' | 'status'>): string {
  const name = card.name?.trim() || counterpartyOf(card) || 'Карта';
  const available = card.status.card?.available;
  return [name, 'кредитная карта', available != null ? `доступно ${formatMoney(available, card.currency)}` : null].filter(Boolean).join(' · ');
}
export type OverviewTotal = {currency: string; assets: number; owedToMe: number; totalDebt: number; monthlyObligations: number; netWorth: number; count: number};
export type UpcomingPayment = {id: string; kind: LiabilityKind; name: string | null; counterparty: string | null; direction: Direction | null; currency: string; date: string; amount: number; daysLeft: number; overdue: boolean};
export type Overview = {totals: OverviewTotal[]; upcoming: UpcomingPayment[]; counts: Record<LiabilityKind, number>};

export const KINDS: LiabilityKind[] = ['debt', 'credit_card', 'loan'];
export const paths = {
  overview: (days = 30) => rpcPath('finance.liabilities.overview', {days}),
  list: (kind: LiabilityKind, includeClosed: boolean) => rpcPath('finance.liabilities.list', {kind, includeClosed}),
  get: (id: string) => rpcPath('finance.liabilities.get', {id}),
};

/* ───────────── Money ───────────── */
export const CURRENCIES = ['RUB', 'USD', 'EUR'];
export const SYMBOL: Record<string, string> = {RUB: '₽', USD: '$', EUR: '€', GBP: '£', UAH: '₴', KZT: '₸', CNY: '¥', TRY: '₺', AMD: '֏', GEL: '₾', BYN: 'Br'};
const NBSP = ' ';
export const currencySymbol = (currency: string) => SYMBOL[currency] || currency;

/** Minor units → «1 234,50 ₽» (kopecks shown only when present). Pure integer/string math, no float rounding. */
export function formatMoney(minor: number, currency = 'RUB', sign = false): string {
  const value = Number.isFinite(minor) ? Math.round(minor) : 0, negative = value < 0, abs = Math.abs(value);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, NBSP), fraction = abs % 100;
  const text = fraction ? `${whole},${String(fraction).padStart(2, '0')}` : whole;
  return `${negative ? '−' : sign && value > 0 ? '+' : ''}${text}${NBSP}${currencySymbol(currency)}`;
}
/** «1 234,5» / «1234.50» / «5 000» → minor units, or null when it is not a plain non-negative amount with ≤2 decimals. */
export function parseMoney(text: string): number | null {
  const match = /^(\d{1,13})(?:[.,](\d{1,2}))?$/.exec(text.replace(/[\s  ₽$€]/g, ''));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0') || 0);
}
/**
 * Like parseMoney but a leading minus (or «−»/«–») is allowed: a balance can be below zero («-500»). «-0» is just 0.
 */
export function parseSignedMoney(text: string): number | null {
  const trimmed = text.trim(), negative = /^[-−–]/.test(trimmed);
  const value = parseMoney(negative ? trimmed.slice(1) : trimmed);
  if (value === null) return null;
  return negative && value !== 0 ? -value : value;
}
/** Minor units → editable «1234,50» / «1234» without grouping; a negative amount keeps its «-» (it is a balance below zero). */
export function editableMoney(minor: number | null | undefined): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return '';
  const rounded = Math.round(minor), abs = Math.abs(rounded), fraction = abs % 100;
  return `${rounded < 0 ? '-' : ''}${Math.floor(abs / 100)}${fraction ? ',' + String(fraction).padStart(2, '0') : ''}`;
}
/** «12,5» → 12.5 (percent, rate); null when not a plain non-negative number. */
export function parseDecimal(text: string): number | null {
  const match = /^(\d{1,4})(?:[.,](\d{1,3}))?$/.exec(text.replace(/\s/g, ''));
  return match ? Number(`${match[1]}.${match[2] || '0'}`) : null;
}
export function parseWhole(text: string): number | null {const value = text.replace(/\s/g, ''); return /^\d{1,4}$/.test(value) ? Number(value) : null;}
const editableNumber = (value: number | null | undefined) => value === null || value === undefined ? '' : String(value).replace('.', ',');

/* ───────────── Calendar days ───────────── */
const pad = (n: number) => String(n).padStart(2, '0');
export function dayOf(date: Date): string {return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;}
export const todayDay = () => dayOf(new Date());
/** "YYYY-MM-DD" → ISO at local noon (what DateField and the format.ts helpers expect, safe in every zone). */
export function dayToIso(day: string | null | undefined): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12).toISOString();
}
/** ISO (DateField value) → local "YYYY-MM-DD". */
export function isoToDay(iso: string | null | undefined): string | null {
  if (!iso) return null; if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const date = new Date(iso); return Number.isFinite(date.getTime()) ? dayOf(date) : null;
}
/** Whole days from `from` to `day` (both "YYYY-MM-DD"). */
export function daysUntil(day: string, from = todayDay()): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day), b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from); if (!a || !b) return null;
  return Math.round((Date.UTC(+a[1], +a[2] - 1, +a[3]) - Date.UTC(+b[1], +b[2] - 1, +b[3])) / 86400000);
}
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS_LONG = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
/** "2026-11-05" → «5 ноя» (year added when it differs from `today`). */
export function dayLabel(day: string | null | undefined, today = todayDay(), long = false): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); if (!match) return '';
  const text = `${Number(match[3])} ${(long ? MONTHS_LONG : MONTHS)[Number(match[2]) - 1]}`;
  return match[1] === today.slice(0, 4) ? text : `${text} ${match[1]}`;
}
/** «Сегодня», «Завтра», «Через 5 дней», «Просрочено на 2 дня». */
export function daysLeftLabel(daysLeft: number | null | undefined, overdue = false): string {
  if (daysLeft === null || daysLeft === undefined) return '';
  if (overdue || daysLeft < 0) {const n = Math.abs(daysLeft); return n ? `Просрочено на ${n} ${plural(n, 'день', 'дня', 'дней')}` : 'Просрочено';}
  if (daysLeft === 0) return 'Сегодня';
  if (daysLeft === 1) return 'Завтра';
  return `Через ${daysLeft} ${plural(daysLeft, 'день', 'дня', 'дней')}`;
}

/* ───────────── Labels ───────────── */
export const KIND_LABEL: Record<LiabilityKind, {one: string; many: string; add: string; empty: string; emptyDetail: string}> = {
  debt: {one: 'Долг', many: 'Долги', add: 'Добавить долг', empty: 'Долгов нет', emptyDetail: 'Записывайте, кому вы должны и кто должен вам — Гора напомнит о сроке.'},
  credit_card: {one: 'Кредитка', many: 'Кредитки', add: 'Добавить кредитку', empty: 'Кредиток нет', emptyDetail: 'Добавьте карту с лимитом — Гора посчитает льготный период и минимальный платёж.'},
  loan: {one: 'Кредит', many: 'Кредиты', add: 'Добавить кредит', empty: 'Кредитов нет', emptyDetail: 'Добавьте кредит или ипотеку — появится график и напоминания о платежах.'},
};
export const directionLabel = (direction: Direction | null) => direction === 'owed_to_me' ? 'Мне должны' : 'Я должен';
export const paymentVerb = (item: Pick<Liability, 'kind' | 'direction'>) => item.kind === 'debt' && item.direction === 'owed_to_me' ? 'Мне вернули' : 'Внести платёж';
export function liabilityTitle(item: Pick<Liability, 'kind' | 'name' | 'counterpartyLabel' | 'personName' | 'counterparty'>): string {
  return item.name?.trim() || item.counterpartyLabel || item.personName || item.counterparty || KIND_LABEL[item.kind].one;
}
export function upcomingTitle(item: UpcomingPayment): string {return item.name?.trim() || item.counterparty || KIND_LABEL[item.kind].one;}
/** Who the debt is with: the Досье person, else the free-text counterparty. */
export const counterpartyOf = (item: Pick<Liability, 'personName' | 'counterparty' | 'counterpartyLabel'>) => item.personName || item.counterparty || item.counterpartyLabel || '';
/** Fraction of the original sum already paid, 0..1 (debts and loans). */
export function paidShare(item: Liability): number {
  const total = item.status.paid + item.status.remaining;
  return total > 0 ? Math.max(0, Math.min(1, item.status.paid / total)) : item.closed ? 1 : 0;
}

/* ───────────── Overview ───────────── */
export type OverviewView = {
  totals: OverviewTotal[]; upcoming: (UpcomingPayment & {title: string; when: string})[];
  counts: Record<LiabilityKind, number>; total: number; overdue: number; empty: boolean;
};
/** Server overview → what the Обзор tab draws: RUB first, only currencies with something in them, payments by date. */
export function mapOverview(overview: Overview | null | undefined, today = todayDay()): OverviewView {
  const counts = {debt: 0, credit_card: 0, loan: 0, ...(overview?.counts || {})};
  const totals = (overview?.totals || [])
    .filter(row => row.count > 0 || row.assets !== 0 || row.totalDebt !== 0 || row.owedToMe !== 0)
    .sort((a, b) => (a.currency === 'RUB' ? -1 : b.currency === 'RUB' ? 1 : a.currency.localeCompare(b.currency)));
  const upcoming = [...(overview?.upcoming || [])]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map(item => ({...item, title: upcomingTitle(item), when: `${dayLabel(item.date, today)} · ${daysLeftLabel(item.daysLeft, item.overdue)}`}));
  const total = counts.debt + counts.credit_card + counts.loan;
  return {totals, upcoming, counts, total, overdue: upcoming.filter(item => item.overdue).length, empty: total === 0};
}

/* ───────────── Forms ───────────── */
export type LiabilityForm = {
  kind: LiabilityKind; name: string; currency: string; direction: Direction; personId: string | null; personName: string;
  amount: string; balance: string; dueDate: string | null; creditLimit: string; statementDay: string; paymentDueDay: string; graceDays: string;
  minPaymentPercent: string; annualRate: string; termMonths: string; startDate: string | null; paymentType: PaymentType; monthlyPayment: string;
  remindDays: number[]; remindTime: string; note: string;
};
export const REMINDERS: {label: string; days: number[]}[] = [
  {label: 'За 3 дня и за день', days: [3, 1]}, {label: 'За день', days: [1]}, {label: 'В день платежа', days: [0]}, {label: 'Не напоминать', days: []},
];
export function emptyForm(kind: LiabilityKind): LiabilityForm {
  return {kind, name: '', currency: 'RUB', direction: 'i_owe', personId: null, personName: '', amount: '', balance: '', dueDate: null, creditLimit: '',
    statementDay: '', paymentDueDay: '', graceDays: '', minPaymentPercent: '', annualRate: '', termMonths: '', startDate: null, paymentType: 'annuity',
    monthlyPayment: '', remindDays: [3, 1], remindTime: '10:00', note: ''};
}
export function formFromLiability(item: Liability): LiabilityForm {
  return {
    kind: item.kind, name: item.name || '', currency: item.currency || 'RUB', direction: item.direction || 'i_owe', personId: item.personId,
    personName: item.personName || item.counterparty || '', amount: editableMoney(item.amount), balance: editableMoney(item.status?.remaining),
    dueDate: item.dueDate, creditLimit: editableMoney(item.creditLimit), statementDay: editableNumber(item.statementDay), paymentDueDay: editableNumber(item.paymentDueDay),
    graceDays: editableNumber(item.graceDays), minPaymentPercent: editableNumber(item.minPaymentPercent), annualRate: editableNumber(item.annualRate),
    termMonths: editableNumber(item.termMonths), startDate: item.startDate, paymentType: item.paymentType || 'annuity', monthlyPayment: editableMoney(item.monthlyPayment),
    remindDays: item.remindDays || [3, 1], remindTime: item.remindTime || '10:00', note: item.note || '',
  };
}
export type BuildResult = {ok: true; input: Record<string, unknown>} | {ok: false; field: keyof LiabilityForm; error: string};
type Field = keyof LiabilityForm;
type Values = Record<string, unknown>;

/** Converts the form into wire values; every optional field is present (null when empty) so edits can be diffed. */
function convert(form: LiabilityForm): {ok: true; values: Values} | {ok: false; field: Field; error: string} {
  const values: Values = {}, fail = (field: Field, error: string) => ({ok: false as const, field, error});
  const money = (field: Field, required: string | null, positive = true): boolean | ReturnType<typeof fail> => {
    const text = String(form[field] ?? '').trim();
    if (!text) {if (required) return fail(field, required); values[field] = null; return true;}
    const value = positive ? parseMoney(text) : parseSignedMoney(text);
    if (value === null) return fail(field, 'Введите сумму, например 5000 или 99,90');
    if (positive && value <= 0) return fail(field, 'Сумма должна быть больше нуля');
    values[field] = value; return true;
  };
  const whole = (field: Field, min: number, max: number, error: string, required?: string): boolean | ReturnType<typeof fail> => {
    const text = String(form[field] ?? '').trim();
    if (!text) {if (required) return fail(field, required); values[field] = null; return true;}
    const value = parseWhole(text); if (value === null || value < min || value > max) return fail(field, error);
    values[field] = value; return true;
  };
  const decimal = (field: Field, max: number, error: string): boolean | ReturnType<typeof fail> => {
    const text = String(form[field] ?? '').trim();
    if (!text) {values[field] = null; return true;}
    const value = parseDecimal(text); if (value === null || value > max) return fail(field, error);
    values[field] = value; return true;
  };
  const checks: (boolean | ReturnType<typeof fail>)[] = [];
  values.name = form.name.trim() || null;
  values.currency = /^[A-Z]{3}$/.test(form.currency) ? form.currency : 'RUB';
  values.note = form.note.trim() || null;
  if (form.kind === 'debt') {
    values.direction = form.direction;
    const person = form.personName.trim();
    if (!person && !values.name) return fail('personName', 'Укажите, кто должен — или название долга');
    values.person = form.personId ? {personId: form.personId} : person ? {personName: person} : null;
    values.dueDate = form.dueDate;
    checks.push(money('amount', 'Укажите сумму долга'), money('balance', null, false));
  } else if (form.kind === 'credit_card') {
    if (!values.name) return fail('name', 'Укажите название карты');
    checks.push(money('creditLimit', 'Укажите кредитный лимит'), money('balance', null, false),
      whole('statementDay', 1, 31, 'День выписки — число от 1 до 31'), whole('paymentDueDay', 1, 31, 'День платежа — число от 1 до 31'),
      whole('graceDays', 0, 365, 'Льготный период — целое число дней'), decimal('minPaymentPercent', 100, 'Процент — число от 0 до 100'),
      decimal('annualRate', 1000, 'Ставка — число, например 29,9'));
  } else {
    if (!values.name) return fail('name', 'Укажите название кредита');
    values.startDate = form.startDate; values.paymentType = form.paymentType;
    checks.push(money('amount', 'Укажите сумму кредита'), whole('termMonths', 1, 600, 'Срок — число месяцев от 1 до 600', 'Укажите срок в месяцах'),
      decimal('annualRate', 1000, 'Ставка — число, например 12,5'), money('monthlyPayment', null), money('balance', null, false));
  }
  for (const check of checks) if (check !== true) return check as ReturnType<typeof fail>;
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(form.remindTime.trim())) return fail('remindTime', 'Время в формате 10:00');
  values.remindDays = [...form.remindDays].sort((a, b) => b - a);
  values.remindTime = form.remindTime.trim().padStart(5, '0');
  return {ok: true, values};
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Expands the internal `person` value into the contract's personId / personName. */
function personFields(person: unknown, edit: boolean): Values {
  const value = person as {personId?: string; personName?: string} | null;
  if (value?.personId) return {personId: value.personId};
  if (value?.personName) return edit ? {personName: value.personName, personId: null} : {personName: value.personName};
  return edit ? {personId: null, personName: null} : {};
}

/**
 * Form → input for finance.liabilities.create (with `kind` and `timeZone`) or, given the form it started from,
 * the changed fields only for finance.liabilities.update (`id` is added by the caller).
 */
export function buildLiabilityInput(form: LiabilityForm, initial?: LiabilityForm | null, timeZone?: string): BuildResult {
  const next = convert(form); if (!next.ok) return next;
  if (!initial) {
    const input: Values = {kind: form.kind};
    for (const [key, value] of Object.entries(next.values)) {
      if (key === 'person') Object.assign(input, personFields(value, false));
      else if (value !== null && value !== undefined && value !== '') input[key] = value;
    }
    if (timeZone) input.timeZone = timeZone;
    return {ok: true, input};
  }
  const before = convert(initial), previous = before.ok ? before.values : {};
  const input: Values = {};
  for (const [key, value] of Object.entries(next.values)) {
    if (same(value, previous[key])) continue;
    if (key === 'person') Object.assign(input, personFields(value, true));
    else if (key === 'balance' && value === null) continue; // clearing «Осталось» means «don't reset it»
    else input[key] = value;
  }
  return {ok: true, input};
}
export function deviceTimeZone(): string | undefined {
  try {return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;} catch {return undefined;}
}
