/**
 * Liabilities math: loan amortization (annuity / differentiated), credit-card
 * limits and grace periods, remaining balances and the next payment.
 * Money is integer minor units (cents/kopecks); dates are calendar dates
 * "YYYY-MM-DD" (the owner's wall clock), so nothing here depends on the host
 * time zone.
 */

export type LiabilityKind = "debt" | "credit_card" | "loan"
export type DebtDirection = "i_owe" | "owed_to_me"
export type LoanPaymentType = "annuity" | "differentiated"

export interface ScheduleRow {
  n: number
  date: string
  payment: number
  interest: number
  principal: number
  balance: number
}

// ── calendar dates ──────────────────────────────────────────────────────

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseDate(value: string): { y: number; m: number; d: number } {
  const match = DATE_RE.exec(value)
  // i18n-ignore: error text for the tool result (model), not an interface string
  if (!match) throw new Error(`Неверная дата: ${value}`)
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) throw new Error(`Неверная дата: ${value}`) // i18n-ignore: error text for the tool result (model)
  return { y, m, d }
}

export const isDate = (value: string) => { try { parseDate(value); return true } catch { return false } }
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
export const formatDate = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`

/** The day `day` of the month `months` after `date`'s month, clamped to the month's end (31 → 28/30). */
export function monthDay(date: string, months: number, day: number): string {
  const { y, m } = parseDate(date)
  const index = y * 12 + (m - 1) + months
  const ny = Math.floor(index / 12)
  const nm = (index % 12) + 1
  return formatDate(ny, nm, Math.min(day, daysInMonth(ny, nm)))
}

export const addMonths = (date: string, months: number) => monthDay(date, months, parseDate(date).d)

export function addDays(date: string, days: number): string {
  const { y, m, d } = parseDate(date)
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return formatDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

export function daysBetween(from: string, to: string): number {
  const a = parseDate(from), b = parseDate(to)
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000)
}

/** Today's calendar date in an IANA zone. */
export function todayIn(timeZone: string | null | undefined, now = Date.now()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
    return `${get("year")}-${get("month")}-${get("day")}`
  } catch {
    return new Date(now).toISOString().slice(0, 10)
  }
}

/** Unix ms of a wall-clock time on a calendar date in a zone (e.g. 10:00 Moscow). */
export function zonedTime(date: string, hour: number, minute: number, timeZone: string | null | undefined): number {
  const { y, m, d } = parseDate(date)
  const guess = Date.UTC(y, m - 1, d, hour, minute)
  const zone = timeZone || "UTC"
  const offsetAt = (t: number) => {
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(new Date(t))
      const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
      return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - t
    } catch {
      return 0
    }
  }
  const first = guess - offsetAt(guess)
  return guess - offsetAt(first)
}

// ── loans ───────────────────────────────────────────────────────────────

const monthlyRate = (annualPercent: number) => Math.max(0, annualPercent) / 1200

/** Annuity payment for `principal` over `months` at `annualPercent` (rounded up to a whole minor unit). */
export function annuityPayment(principal: number, annualPercent: number, months: number): number {
  if (months <= 0 || principal <= 0) return 0
  const r = monthlyRate(annualPercent)
  if (r === 0) return Math.ceil(principal / months)
  return Math.ceil((principal * r) / (1 - Math.pow(1 + r, -months)))
}

/**
 * Full amortization schedule. Payment n falls on `startDate + n months`
 * (same day of month, clamped). Interest is the monthly rate on the balance;
 * the last row absorbs rounding so the balance ends at exactly 0. A fixed
 * `monthlyPayment` overrides the annuity amount (the loan then ends early or
 * the last payment grows).
 */
export function amortizationSchedule(input: {
  principal: number
  annualRate: number
  termMonths: number
  startDate: string
  paymentType: LoanPaymentType
  monthlyPayment?: number | null
}): ScheduleRow[] {
  const { principal, termMonths, startDate } = input
  if (principal <= 0 || termMonths <= 0) return []
  const r = monthlyRate(input.annualRate)
  const day = parseDate(startDate).d
  const fixed = input.paymentType === "annuity" ? (input.monthlyPayment && input.monthlyPayment > 0 ? input.monthlyPayment : annuityPayment(principal, input.annualRate, termMonths)) : 0
  const basePrincipal = Math.round(principal / termMonths)
  const rows: ScheduleRow[] = []
  let balance = principal
  for (let n = 1; n <= termMonths && balance > 0; n++) {
    const interest = Math.round(balance * r)
    let principalPart = input.paymentType === "annuity" ? fixed - interest : basePrincipal
    if (principalPart < 0) principalPart = 0
    if (n === termMonths || principalPart >= balance) principalPart = balance
    balance -= principalPart
    rows.push({ n, date: monthDay(startDate, n, day), payment: principalPart + interest, interest, principal: principalPart, balance })
  }
  return rows
}

/** Interest and principal of one actual loan payment against the current balance (one month of interest). */
export function splitLoanPayment(balance: number, annualRate: number, amount: number): { interest: number; principal: number } {
  const interest = Math.min(amount, Math.round(Math.max(0, balance) * monthlyRate(annualRate)))
  return { interest, principal: Math.min(Math.max(0, balance), amount - interest) }
}

// ── credit cards ────────────────────────────────────────────────────────

/** The most recent statement date on or before `today` (statement day clamped to month end). */
export function lastStatementDate(today: string, statementDay: number): string {
  const thisMonth = monthDay(today, 0, statementDay)
  return thisMonth <= today ? thisMonth : monthDay(today, -1, statementDay)
}

/** The first occurrence of `day` (of month) on or after `from`. */
export function nextMonthDay(from: string, day: number): string {
  const thisMonth = monthDay(from, 0, day)
  return thisMonth >= from ? thisMonth : monthDay(from, 1, day)
}

/**
 * Credit card position today. Grace period: purchases made since the last
 * statement are interest-free until the statement + `graceDays` (or, with no
 * grace length set, until the first payment due day after the statement).
 * Minimum payment = `minPaymentPercent` of the balance, rounded up, never
 * more than the balance.
 */
export function creditCardStatus(input: {
  limit: number
  balance: number
  today: string
  statementDay?: number | null
  paymentDueDay?: number | null
  graceDays?: number | null
  minPaymentPercent?: number | null
}) {
  const balance = Math.max(0, input.balance)
  const available = Math.max(0, input.limit - balance)
  const statement = input.statementDay ? lastStatementDate(input.today, input.statementDay) : null
  const dueAfterStatement = statement && input.paymentDueDay ? nextMonthDay(addDays(statement, 1), input.paymentDueDay) : null
  const graceEnd = statement ? (input.graceDays ? addDays(statement, input.graceDays) : dueAfterStatement) : null
  const nextDue = input.paymentDueDay ? nextMonthDay(input.today, input.paymentDueDay) : graceEnd && graceEnd >= input.today ? graceEnd : null
  const minPayment = balance === 0 ? 0 : Math.min(balance, Math.ceil((balance * Math.max(0, input.minPaymentPercent ?? 0)) / 100)) || balance
  return {
    available,
    utilization: input.limit > 0 ? Math.min(1, balance / input.limit) : 0,
    lastStatement: statement,
    graceEnd,
    graceDaysLeft: graceEnd ? daysBetween(input.today, graceEnd) : null,
    nextPaymentDate: balance > 0 ? nextDue : null,
    minPayment,
  }
}

// ── one liability ───────────────────────────────────────────────────────

export interface LiabilityFields {
  kind: LiabilityKind
  direction?: DebtDirection | null
  /** debt: amount lent/borrowed; loan: principal. */
  amount?: number | null
  /** The balance known on `openingDate` (current debt / card balance / loan remaining). */
  openingBalance: number
  openingDate: string
  dueDate?: string | null
  creditLimit?: number | null
  graceDays?: number | null
  statementDay?: number | null
  paymentDueDay?: number | null
  minPaymentPercent?: number | null
  annualRate?: number | null
  termMonths?: number | null
  startDate?: string | null
  paymentType?: LoanPaymentType | null
  monthlyPayment?: number | null
  closedAt?: unknown
}

export interface LiabilityPaymentFields { date: string; amount: number }
/** A purchase paid with a credit card (an expense transaction linked to it), dated in the card's zone. */
export interface CardPurchaseFields { date: string; amount: number }

export interface LiabilityStatus {
  remaining: number
  paid: number
  /** Credit card: purchases on it since the opening date (added to the debt). */
  purchased: number
  interestPaid: number
  nextPayment: { date: string; amount: number } | null
  /** Recurring monthly obligation (loan payment, card minimum); 0 for one-off debts. */
  monthlyObligation: number
  overdue: boolean
  card?: ReturnType<typeof creditCardStatus>
  loan?: { monthlyPayment: number; endDate: string | null; paymentsLeft: number; totalInterest: number }
}

/** Payments on or after the opening date, oldest first. */
const relevantPayments = (fields: LiabilityFields, payments: LiabilityPaymentFields[]) =>
  payments.filter((p) => p.date >= fields.openingDate).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

export function loanScheduleFor(fields: LiabilityFields): ScheduleRow[] {
  if (fields.kind !== "loan" || !fields.startDate || !fields.termMonths) return []
  return amortizationSchedule({
    principal: fields.amount && fields.amount > 0 ? fields.amount : fields.openingBalance,
    annualRate: fields.annualRate ?? 0,
    termMonths: fields.termMonths,
    startDate: fields.startDate,
    paymentType: fields.paymentType ?? "annuity",
    monthlyPayment: fields.monthlyPayment,
  })
}

/**
 * Remaining, next payment and the card/loan details. A credit card's debt is
 * its opening balance + purchases on or after the opening date − payments
 * on or after it.
 */
export function liabilityStatus(fields: LiabilityFields, payments: LiabilityPaymentFields[], today: string, purchases: CardPurchaseFields[] = []): LiabilityStatus {
  const list = relevantPayments(fields, payments)
  const paid = list.reduce((sum, p) => sum + p.amount, 0)
  const purchased = fields.kind === "credit_card" ? purchases.filter((p) => p.date >= fields.openingDate).reduce((sum, p) => sum + p.amount, 0) : 0
  let remaining = Math.max(0, fields.openingBalance + purchased)
  let interestPaid = 0
  if (fields.kind === "loan") {
    for (const p of list) {
      const part = splitLoanPayment(remaining, fields.annualRate ?? 0, p.amount)
      interestPaid += part.interest
      remaining -= part.principal
    }
  } else {
    remaining = Math.max(0, remaining - paid)
  }
  const closed = Boolean(fields.closedAt)

  if (fields.kind === "credit_card") {
    const card = creditCardStatus({
      limit: fields.creditLimit ?? 0, balance: remaining, today,
      statementDay: fields.statementDay, paymentDueDay: fields.paymentDueDay, graceDays: fields.graceDays, minPaymentPercent: fields.minPaymentPercent,
    })
    return {
      remaining, paid, purchased, interestPaid, card, overdue: false,
      nextPayment: !closed && card.nextPaymentDate && remaining > 0 ? { date: card.nextPaymentDate, amount: card.minPayment } : null,
      monthlyObligation: closed ? 0 : card.minPayment,
    }
  }

  if (fields.kind === "loan") {
    const schedule = loanScheduleFor(fields)
    const scheduled = schedule[0]?.payment ?? fields.monthlyPayment ?? 0
    const monthly = fields.paymentType === "differentiated" ? scheduled : fields.monthlyPayment && fields.monthlyPayment > 0 ? fields.monthlyPayment : scheduled
    // Each regular payment (≥ half the scheduled one) covers the next due date, early or late;
    // smaller extra payments only reduce the balance.
    const firstIndex = schedule.findIndex((row) => row.date >= fields.openingDate)
    const covered = list.filter((p) => p.amount * 2 >= monthly).length
    const nextIndex = firstIndex >= 0 && firstIndex + covered < schedule.length ? firstIndex + covered : -1
    const nextRow = nextIndex >= 0 ? schedule[nextIndex] : undefined
    const overdueRow = nextRow && nextRow.date < today ? nextRow : undefined
    let nextAmount = 0
    if (nextRow) {
      const interest = Math.round(remaining * monthlyRate(fields.annualRate ?? 0))
      nextAmount = fields.paymentType === "differentiated"
        ? Math.min(remaining, Math.round((fields.amount || fields.openingBalance) / (fields.termMonths || 1))) + interest
        : Math.min(monthly, remaining + interest)
    }
    const left = nextIndex >= 0 ? schedule.length - nextIndex : 0
    return {
      remaining, paid, purchased, interestPaid,
      nextPayment: !closed && remaining > 0 && nextRow ? { date: nextRow.date, amount: nextAmount } : null,
      monthlyObligation: closed || remaining === 0 ? 0 : monthly,
      overdue: !closed && remaining > 0 && Boolean(overdueRow),
      loan: { monthlyPayment: monthly, endDate: schedule.at(-1)?.date ?? null, paymentsLeft: remaining > 0 ? left : 0, totalInterest: schedule.reduce((s, row) => s + row.interest, 0) },
    }
  }

  // debt
  const due = fields.dueDate ?? null
  return {
    remaining, paid, purchased, interestPaid: 0,
    nextPayment: !closed && remaining > 0 && due ? { date: due, amount: remaining } : null,
    monthlyObligation: 0,
    overdue: !closed && remaining > 0 && Boolean(due && due < today),
  }
}

// i18n-ignore: name-matching data (Cyrillic look-alikes of Latin letters), not shown
const LATIN_LOOKALIKES: Record<string, string> = { a: "а", b: "в", c: "с", e: "е", h: "н", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х", y: "у" }
/**
 * Lowercase text for name matching, with Latin look-alike letters inside a
 * word that also has Cyrillic ones made Cyrillic: «T-Банк» typed with a Latin
 * T matches «т-банк». All-Latin words («KuCoin») are left as they are.
 */
export function foldLookalikes(text: string): string {
  // i18n-ignore: name matching, not shown
  return text.toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[\p{L}-]+/gu, (word) =>
    // i18n-ignore: Cyrillic letter class for name matching
    /[а-я]/.test(word) ? word.replace(/[abcehkmoptxy]/g, (letter) => LATIN_LOOKALIKES[letter]!) : word)
}

/** Liabilities that count against net worth (debts I owe, cards, loans); `owed_to_me` debts are assets. */
export const isOwnLiability = (fields: { kind: LiabilityKind; direction?: DebtDirection | null }) =>
  fields.kind !== "debt" || (fields.direction ?? "i_owe") === "i_owe"
