import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { FinanceError, getFinanceService } from "../../finance/accounts"
import { getLiabilityService, LiabilityError } from "../../finance/liabilities"
import { tm } from "../../i18n"

function run<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof LiabilityError || error instanceof FinanceError) throw new TRPCError({ code: error.code, message: error.message })
    throw error
  }
}

/** `source` by name → accountId / liabilityId (the other cleared). */
function withSource<T extends { source?: string; accountId?: string | null; liabilityId?: string | null }>(input: T): Omit<T, "source"> {
  const { source, ...rest } = input
  if (!source) return rest
  const found = getFinanceService().resolveSource(source)
  return { ...rest, accountId: found.kind === "account" ? found.id : null, liabilityId: found.kind === "card" ? found.id : null }
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const minor = z.number().int().min(0)
const liabilityFields = {
  name: z.string().max(200).nullable().optional(),
  currency: z.string().length(3).nullable().optional(),
  direction: z.enum(["i_owe", "owed_to_me"]).nullable().optional(),
  personId: z.string().max(100).nullable().optional(),
  personName: z.string().max(200).nullable().optional(),
  counterparty: z.string().max(200).nullable().optional(),
  note: z.string().max(5000).nullable().optional(),
  amount: minor.nullable().optional(),
  balance: minor.nullable().optional(),
  balanceDate: isoDate.nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  creditLimit: minor.nullable().optional(),
  graceDays: z.number().int().min(0).max(400).nullable().optional(),
  statementDay: z.number().int().min(1).max(31).nullable().optional(),
  paymentDueDay: z.number().int().min(1).max(31).nullable().optional(),
  minPaymentPercent: z.number().min(0).max(100).nullable().optional(),
  annualRate: z.number().min(0).max(1000).nullable().optional(),
  termMonths: z.number().int().min(1).max(600).nullable().optional(),
  startDate: isoDate.nullable().optional(),
  paymentType: z.enum(["annuity", "differentiated"]).nullable().optional(),
  monthlyPayment: minor.nullable().optional(),
  remindDays: z.array(z.number().int().min(0).max(60)).max(10).nullable().optional(),
  remindTime: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  timeZone: z.string().max(64).nullable().optional(),
}
const kindEnum = z.enum(["debt", "credit_card", "loan"])

/** `finance.liabilities.*`: debts, credit cards, loans and their payments. */
const liabilitiesRouter = router({
  list: publicProcedure.input(z.object({ kind: kindEnum.optional(), includeClosed: z.boolean().optional() }).default({}))
    .query(({ input }) => run(() => getLiabilityService().list(input))),
  get: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => run(() => getLiabilityService().detail(input.id))),
  create: publicProcedure.input(z.object({ kind: kindEnum, ...liabilityFields }))
    .mutation(({ input }) => run(() => getLiabilityService().create(input))),
  update: publicProcedure.input(z.object({ id: z.string(), closed: z.boolean().optional(), ...liabilityFields }))
    .mutation(({ input }) => run(() => getLiabilityService().update(input))),
  delete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => run(() => getLiabilityService().delete(input.id))),
  /** Totals per currency (debt, owed to me, monthly obligations, accounts, net worth) + payments due soon. */
  overview: publicProcedure.input(z.object({ days: z.number().int().min(1).max(366).optional() }).default({}))
    .query(({ input }) => run(() => getLiabilityService().overview(input))),
  paymentsList: publicProcedure.input(z.object({ liabilityId: z.string() })).query(({ input }) => run(() => getLiabilityService().payments(input.liabilityId))),
  paymentCreate: publicProcedure.input(z.object({
    liabilityId: z.string(),
    amount: minor.nullable().optional(),
    date: isoDate.nullable().optional(),
    note: z.string().max(2000).nullable().optional(),
    accountId: z.string().nullable().optional(),
    transactionId: z.string().nullable().optional(),
  })).mutation(({ input }) => run(() => getLiabilityService().addPayment(input))),
  paymentDelete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => run(() => getLiabilityService().deletePayment(input.id))),
})

export const financeRouter = router({
  liabilities: liabilitiesRouter,

  accountsList: publicProcedure
    .input(z.object({ includeArchived: z.boolean().optional() }).optional())
    .query(({ input }) => run(() => getFinanceService().listAccounts(input ?? {}))),

  accountsCreate: publicProcedure
    .input(z.object({
      name: z.string().max(200).refine((value) => value.length >= 1, () => ({ message: tm("srvConnection.finance.accountNameRequired") })),
      currency: z.string().max(3).optional(),
      balance: z.number().int().optional(),
    }))
    .mutation(({ input }) => run(() => getFinanceService().createAccount(input))),

  accountsUpdate: publicProcedure
    .input(z.object({
      id: z.string(),
      name: z.string().max(200).refine((value) => value.length >= 1, () => ({ message: tm("srvConnection.finance.accountNameRequired") })).optional(),
      currency: z.string().max(3).optional(),
      balance: z.number().int().optional(),
    }))
    .mutation(({ input }) => run(() => getFinanceService().updateAccount(input))),

  /** Archive (hide from pickers, keep history) or bring back. */
  accountsArchive: publicProcedure
    .input(z.object({ id: z.string(), archived: z.boolean() }))
    .mutation(({ input }) => run(() => getFinanceService().archiveAccount(input))),

  accountsReorder: publicProcedure
    .input(z.object({ ids: z.array(z.string()).max(500) }))
    .mutation(({ input }) => run(() => getFinanceService().reorderAccounts(input.ids))),

  /** Soft delete; `accountsRestore` undoes it. */
  accountsDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => getFinanceService().deleteAccount(input.id))),

  accountsRestore: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => getFinanceService().restoreAccount(input.id))),

  transactionsList: publicProcedure
    .input(z.object({ accountId: z.string().optional(), liabilityId: z.string().optional(), from: z.number().optional(), to: z.number().optional() }))
    .query(({ input }) => run(() => getFinanceService().listTransactions(input))),

  /**
   * An operation. Paid from an account (`accountId`) or with a credit card
   * (`liabilityId`, an expense only: a card purchase adds to the card's debt),
   * never both; or `source` — an account/card by name («сбер», «наличные»).
   */
  transactionsCreate: publicProcedure
    .input(z.object({
      accountId: z.string().nullable().optional(),
      liabilityId: z.string().nullable().optional(),
      source: z.string().max(200).optional(),
      type: z.string().min(1),
      amount: z.number(),
      category: z.string().max(200).nullable().optional(),
      note: z.string().max(5000).nullable().optional(),
      date: z.number(),
    }))
    .mutation(({ input }) => run(() => getFinanceService().createTransaction(withSource(input)))),

  transactionsUpdate: publicProcedure
    .input(z.object({
      id: z.string(),
      accountId: z.string().nullable().optional(),
      liabilityId: z.string().nullable().optional(),
      source: z.string().max(200).optional(),
      type: z.string().optional(),
      amount: z.number().optional(),
      category: z.string().max(200).nullable().optional(),
      note: z.string().max(5000).nullable().optional(),
      date: z.number().optional(),
    }))
    .mutation(({ input }) => run(() => getFinanceService().updateTransaction(withSource(input)))),

  /** Soft delete; `transactionsRestore` undoes it. */
  transactionsDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => getFinanceService().deleteTransaction(input.id))),

  transactionsRestore: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => getFinanceService().restoreTransaction(input.id))),
})
