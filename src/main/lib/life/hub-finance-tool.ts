/**
 * Hub tool `liabilities`: debts, credit cards and loans by voice/chat —
 * «добавь долг Саше 5000», «внёс платёж по кредиту», «сколько я должен?».
 * Amounts here are in major units (rubles); the service stores minor units.
 */
import { z } from "zod"
import type { DeviceContext } from "../../../shared/device-context"
import { todayIn } from "../../../shared/finance-liabilities"
import { formatAmount, getLiabilityService, LiabilityError, type LiabilityService } from "../finance/liabilities"

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }
const ok = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
const fail = (message: string): ToolResult => ({ content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true })

export const LIABILITIES_TOOL_NAME = "liabilities"
export const LIABILITIES_TOOL_DESCRIPTION = [
  "Debts, credit cards and loans (Finance). Amounts are in major units (5000 = 5 000 ₽), dates YYYY-MM-DD.",
  // i18n-ignore: tool description/result read by the AI model, not shown to the user
  "create: kind debt|credit_card|loan. debt: amount, direction i_owe (I owe them) | owed_to_me (they owe me), personName in the nominative («Саша», matched to Досье) or personId, dueDate. credit_card: name, creditLimit, balance (current debt) or available, statementDay, paymentDueDay, graceDays, minPaymentPercent, annualRate. loan: name, amount (principal), annualRate (% per year), termMonths, startDate, paymentType annuity|differentiated, monthlyPayment?, balance? (remaining now, for an existing loan).",
  // i18n-ignore: tool description/result read by the AI model, not shown to the user
  "payment: record a payment — id, or query (name/person: «кредит», «Саша», «ипотека») + kind; amount defaults to the next scheduled payment; date defaults to today; source (account name: «алтын», «наличные») or accountId also books it as a transaction from that account.",
  // i18n-ignore: tool description/result read by the AI model, not shown to the user
  "purchase: something bought WITH a credit card (adds to the card's debt, lowers the available limit) — card by id or query («сбер», «тинькофф»; default: the owner's usual card), amount, category («Еда», «Такси»), note, date. The card named is remembered as the usual source.",
  // i18n-ignore: tool description/result read by the AI model, not shown to the user
  "Credit card money: the «баланс»/«доступно» the bank app shows on a credit card is the unused limit, not the owner's money — pass it as available (update id/query + available; debt = creditLimit − available). Money put onto a credit card («закинул 60к на кредитку») is a payment that lowers its debt. Never create a finance account for money on a credit card: accounts hold the owner's own money (debit card, cash, wallet). «Кредитка пустая» means the limit is used up (available 0), «закрыта/погашена» means no debt; if unsure, ask.",
  "A balance or available given without a date is the card's position right now; purchases and payments already recorded today are part of it.",
  "list (kind?), detail (id: schedule + history), overview (total debt, owed to me, monthly obligations, net worth, payments due in 30 days), update (id + fields, closed true/false), delete (id), delete_payment (paymentId).",
  "Payment reminders (3 and 1 day before by default, remindDays to change) are created automatically and reach the phone. Ask before deleting.",
].join(" ")

export const liabilitiesToolShape = {
  action: z.enum(["create", "update", "list", "detail", "overview", "payment", "purchase", "delete", "delete_payment"]),
  id: z.string().optional(),
  paymentId: z.string().optional(),
  query: z.string().max(200).optional(),
  kind: z.enum(["debt", "credit_card", "loan"]).optional(),
  name: z.string().max(200).optional(),
  currency: z.string().length(3).optional(),
  direction: z.enum(["i_owe", "owed_to_me"]).optional(),
  personId: z.string().optional(),
  personName: z.string().max(200).optional(),
  note: z.string().max(2000).optional(),
  amount: z.number().min(0).optional(),
  balance: z.number().min(0).optional(),
  /** credit_card: the available (unused) limit the bank app shows; the debt becomes creditLimit − available. */
  available: z.number().min(0).optional(),
  dueDate: z.string().max(10).optional(),
  date: z.string().max(10).optional(),
  creditLimit: z.number().min(0).optional(),
  graceDays: z.number().int().min(0).max(400).optional(),
  statementDay: z.number().int().min(1).max(31).optional(),
  paymentDueDay: z.number().int().min(1).max(31).optional(),
  minPaymentPercent: z.number().min(0).max(100).optional(),
  annualRate: z.number().min(0).max(1000).optional(),
  termMonths: z.number().int().min(1).max(600).optional(),
  startDate: z.string().max(10).optional(),
  paymentType: z.enum(["annuity", "differentiated"]).optional(),
  monthlyPayment: z.number().min(0).optional(),
  remindDays: z.array(z.number().int().min(0).max(60)).max(10).optional(),
  accountId: z.string().optional(),
  /** payment: the account it was paid from, by name. */
  source: z.string().max(200).optional(),
  /** purchase: what it was for. */
  category: z.string().max(200).optional(),
  closed: z.boolean().optional(),
}

type Args = z.infer<z.ZodObject<typeof liabilitiesToolShape>>
const toMinor = (value: number | undefined) => (value === undefined ? undefined : Math.round(value * 100))

type Item = ReturnType<LiabilityService["list"]>[number]
const brief = (item: Item) => ({
  id: item.id, kind: item.kind, name: item.name, counterparty: item.counterpartyLabel, direction: item.direction, currency: item.currency,
  remaining: formatAmount(item.status.remaining, item.currency),
  next: item.status.nextPayment ? { date: item.status.nextPayment.date, amount: formatAmount(item.status.nextPayment.amount, item.currency) } : null,
  overdue: item.status.overdue || undefined,
  limit: item.kind === "credit_card" ? formatAmount(item.creditLimit ?? 0, item.currency) : undefined,
  available: item.status.card ? formatAmount(item.status.card.available, item.currency) : undefined,
  purchased: item.status.purchased ? formatAmount(item.status.purchased, item.currency) : undefined,
  graceEnd: item.status.card?.graceEnd ?? undefined,
  closed: item.closed || undefined,
})

const fields = (args: Args) => ({
  name: args.name, currency: args.currency, direction: args.direction, personId: args.personId, personName: args.personName, note: args.note,
  amount: toMinor(args.amount), balance: toMinor(args.balance), available: toMinor(args.available), dueDate: args.dueDate, creditLimit: toMinor(args.creditLimit),
  graceDays: args.graceDays, statementDay: args.statementDay, paymentDueDay: args.paymentDueDay, minPaymentPercent: args.minPaymentPercent,
  annualRate: args.annualRate, termMonths: args.termMonths, startDate: args.startDate, paymentType: args.paymentType,
  monthlyPayment: toMinor(args.monthlyPayment), remindDays: args.remindDays,
})
const defined = <T extends Record<string, unknown>>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>

export function createLiabilitiesToolHandler(context: { deviceContext?: DeviceContext }, service = getLiabilityService) {
  return async (raw: unknown): Promise<ToolResult> => {
    try {
      const args = z.object(liabilitiesToolShape).parse(raw)
      const s = service()
      const timeZone = context.deviceContext?.timeZone ?? undefined
      const resolve = (): string => {
        if (args.id) return args.id
        // i18n-ignore: tool description/result read by the AI model, not shown to the user
        if (!args.query) throw new LiabilityError("BAD_REQUEST", "Нужен id или query (название / человек)")
        const found = s.find(args.query, args.kind)
        if (found.length === 1) return found[0]!.id
        // i18n-ignore: tool description/result read by the AI model, not shown to the user
        if (!found.length) throw new LiabilityError("NOT_FOUND", `Не нашёл обязательство по «${args.query}»`)
        // i18n-ignore: tool description/result read by the AI model, not shown to the user
        throw Object.assign(new LiabilityError("BAD_REQUEST", "Подходит несколько — уточни id"), { candidates: found.map(brief) })
      }
      switch (args.action) {
        case "create": {
          // i18n-ignore: tool description/result read by the AI model, not shown to the user
          if (!args.kind) throw new LiabilityError("BAD_REQUEST", "Нужен kind: debt | credit_card | loan")
          const created = s.create({ kind: args.kind, ...defined(fields(args)), timeZone, currency: args.currency ?? "RUB" })
          // i18n-ignore: tool description/result read by the AI model, not shown to the user
          return ok({ status: "created", liability: brief(created), reminders: created.remindDays.length ? `за ${created.remindDays.join(" и ")} дн. до платежа` : "выключены" })
        }
        case "update": {
          const updated = s.update({ id: resolve(), ...defined(fields(args)), ...(args.closed !== undefined ? { closed: args.closed } : {}) })
          return ok({ status: "updated", liability: brief(updated) })
        }
        case "list": return ok({ items: s.list({ kind: args.kind }).map(brief) })
        case "detail": {
          const d = s.detail(resolve())
          return ok({
            ...brief(d), paid: formatAmount(d.status.paid, d.currency), loan: d.status.loan,
            payments: d.payments.slice(0, 20).map((p) => ({ id: p.id, date: p.date, amount: formatAmount(p.amount, d.currency), note: p.note })),
            purchases: d.purchases.length ? d.purchases.slice(0, 20).map((p) => ({ transactionId: p.transactionId, date: p.date, amount: formatAmount(p.amount, d.currency), category: p.category, note: p.note })) : undefined,
            schedule: d.schedule.filter((r) => r.state !== "past").slice(0, 6).map((r) => ({ n: r.n, date: r.date, payment: formatAmount(r.payment, d.currency), interest: formatAmount(r.interest, d.currency), principal: formatAmount(r.principal, d.currency), balance: formatAmount(r.balance, d.currency) })),
          })
        }
        case "overview": {
          const o = s.overview()
          return ok({
            totals: o.totals.map((t) => ({ currency: t.currency, totalDebt: formatAmount(t.totalDebt, t.currency), owedToMe: formatAmount(t.owedToMe, t.currency), monthlyObligations: formatAmount(t.monthlyObligations, t.currency), accounts: formatAmount(t.assets, t.currency), netWorth: formatAmount(t.netWorth, t.currency) })),
            upcoming: o.upcoming.map((u) => ({ ...u, amount: formatAmount(u.amount, u.currency) })),
          })
        }
        case "purchase": {
          // i18n-ignore: tool description/result read by the AI model, not shown to the user
          if (!args.amount) throw new LiabilityError("BAD_REQUEST", "Нужна сумма покупки")
          const { getFinanceService } = await import("../finance/accounts")
          const { readDefaultSource, rememberDefaultSource } = await import("../finance/default-source")
          let cardId: string
          // i18n-ignore: tool description/result read by the AI model, not shown to the user
          if (args.id || args.query) cardId = args.id ?? (() => { const found = s.find(args.query!, "credit_card"); if (found.length === 1) return found[0]!.id; if (!found.length) throw new LiabilityError("NOT_FOUND", `Не нашёл кредитную карту «${args.query}»`); throw Object.assign(new LiabilityError("BAD_REQUEST", "Подходит несколько карт — уточни"), { candidates: found.map(brief) }) })()
          else {
            const usual = readDefaultSource()
            // i18n-ignore: tool description/result read by the AI model, not shown to the user
            if (usual?.kind !== "card") throw new LiabilityError("BAD_REQUEST", "Не сказано, с какой карты, и обычная карта не запомнена — спроси коротко «с какой карты?»")
            cardId = usual.id
          }
          const card = s.cardForPurchase(cardId)
          const day = args.date ?? todayIn(timeZone ?? card.timeZone ?? "UTC")
          const [y, m, d] = day.split("-").map(Number)
          const today = todayIn(timeZone ?? card.timeZone ?? "UTC")
          const tx = getFinanceService().createTransaction({
            liabilityId: card.id, type: "expense", amount: toMinor(args.amount)!, category: args.category ?? null, note: args.note ?? null,
            date: day === today ? Date.now() : new Date(y!, m! - 1, d!, 12).getTime(),
          })
          if (args.id || args.query) rememberDefaultSource({ kind: "card", id: card.id, name: card.name })
          return ok({ status: "recorded", purchase: { transactionId: tx.id, date: day, amount: formatAmount(tx.amount, card.currency), category: tx.category }, card: brief(s.detail(card.id)) })
        }
        case "payment": {
          let accountId = args.accountId
          if (!accountId && args.source) {
            const { getFinanceService } = await import("../finance/accounts")
            const found = getFinanceService().resolveSource(args.source)
            // i18n-ignore: tool description/result read by the AI model, not shown to the user
            if (found.kind !== "account") throw new LiabilityError("BAD_REQUEST", "Платёж по обязательству — со счёта: назови счёт («алтын», «наличные»)")
            accountId = found.id
          }
          const { payment, liability } = s.addPayment({ liabilityId: resolve(), amount: toMinor(args.amount), date: args.date ?? (timeZone ? todayIn(timeZone) : undefined), note: args.note, accountId })
          return ok({ status: "recorded", payment: { id: payment.id, date: payment.date, amount: formatAmount(payment.amount, liability.currency) }, liability: brief(liability), paidOff: liability.closed || undefined })
        }
        case "delete": return ok({ status: s.delete(resolve()).deleted ? "deleted" : "not_found" })
        case "delete_payment": {
          // i18n-ignore: tool description/result read by the AI model, not shown to the user
          if (!args.paymentId) throw new LiabilityError("BAD_REQUEST", "Нужен paymentId")
          return ok({ status: s.deletePayment(args.paymentId).deleted ? "deleted" : "not_found" })
        }
      }
    } catch (error) {
      const candidates = (error as { candidates?: unknown }).candidates
      if (candidates) return ok({ error: (error as Error).message, candidates })
      return fail(error instanceof Error ? error.message : String(error))
    }
  }
}
