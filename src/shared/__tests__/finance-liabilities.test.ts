import { describe, expect, it } from "vitest"
import {
  addMonths,
  amortizationSchedule,
  annuityPayment,
  creditCardStatus,
  liabilityStatus,
  monthDay,
  zonedTime,
} from "../finance-liabilities"

describe("loan math", () => {
  it("annuity: 1 000 000 ₽ at 12 % for 12 months = 88 848.79 ₽, balance ends at 0", () => {
    expect(annuityPayment(100_000_000, 12, 12)).toBe(8_884_879)
    const rows = amortizationSchedule({ principal: 100_000_000, annualRate: 12, termMonths: 12, startDate: "2026-01-15", paymentType: "annuity" })
    expect(rows).toHaveLength(12)
    expect(rows[0]).toMatchObject({ n: 1, date: "2026-02-15", payment: 8_884_879, interest: 1_000_000, principal: 7_884_879 })
    expect(rows.at(-1)!.balance).toBe(0)
    expect(rows.slice(0, -1).every((r) => r.payment === 8_884_879)).toBe(true)
    expect(rows.reduce((s, r) => s + r.principal, 0)).toBe(100_000_000)
    // total interest ≈ 66 185.5 ₽
    expect(Math.abs(rows.reduce((s, r) => s + r.interest, 0) - 6_618_550)).toBeLessThan(100)
  })

  it("annuity at 0 % splits evenly", () => {
    expect(annuityPayment(120_000, 0, 12)).toBe(10_000)
    expect(amortizationSchedule({ principal: 120_000, annualRate: 0, termMonths: 12, startDate: "2026-01-01", paymentType: "annuity" }).every((r) => r.interest === 0 && r.payment === 10_000)).toBe(true)
  })

  it("differentiated: equal principal, interest on the declining balance", () => {
    const rows = amortizationSchedule({ principal: 120_000_000, annualRate: 12, termMonths: 12, startDate: "2026-03-10", paymentType: "differentiated" })
    expect(rows[0]).toMatchObject({ principal: 10_000_000, interest: 1_200_000, payment: 11_200_000, balance: 110_000_000 })
    expect(rows[1]).toMatchObject({ principal: 10_000_000, interest: 1_100_000, payment: 11_100_000 })
    expect(rows.at(-1)).toMatchObject({ principal: 10_000_000, interest: 100_000, balance: 0 })
    expect(rows.map((r) => r.payment)).toEqual([...rows.map((r) => r.payment)].sort((a, b) => b - a))
  })

  it("payment dates keep the day and clamp to the month end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28")
    expect(monthDay("2026-01-31", 2, 31)).toBe("2026-03-31")
    const rows = amortizationSchedule({ principal: 300_000, annualRate: 10, termMonths: 3, startDate: "2026-01-31", paymentType: "annuity" })
    expect(rows.map((r) => r.date)).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"])
  })

  it("loan status: payments reduce the principal net of interest and move the next date", () => {
    const loan = { kind: "loan" as const, amount: 100_000_000, openingBalance: 100_000_000, openingDate: "2026-01-15", annualRate: 12, termMonths: 12, startDate: "2026-01-15", paymentType: "annuity" as const }
    const before = liabilityStatus(loan, [], "2026-02-01")
    expect(before.nextPayment).toEqual({ date: "2026-02-15", amount: 8_884_879 })
    expect(before.monthlyObligation).toBe(8_884_879)
    expect(before.loan?.paymentsLeft).toBe(12)
    const after = liabilityStatus(loan, [{ date: "2026-02-14", amount: 8_884_879 }], "2026-02-20")
    expect(after.remaining).toBe(100_000_000 - 7_884_879)
    expect(after.interestPaid).toBe(1_000_000)
    expect(after.nextPayment?.date).toBe("2026-03-15")
    expect(after.loan?.paymentsLeft).toBe(11)
    // Paid a month early → still covers the February date; a small extra payment covers nothing.
    expect(liabilityStatus(loan, [{ date: "2026-01-20", amount: 8_884_879 }], "2026-01-21").nextPayment?.date).toBe("2026-03-15")
    expect(liabilityStatus(loan, [{ date: "2026-01-20", amount: 100_000 }], "2026-01-21").nextPayment?.date).toBe("2026-02-15")
    // Nothing paid in March → overdue.
    expect(liabilityStatus(loan, [{ date: "2026-02-14", amount: 8_884_879 }], "2026-03-20").overdue).toBe(true)
  })
})

describe("credit card", () => {
  it("available limit, grace period from the statement, next due date and minimum payment", () => {
    const s = creditCardStatus({ limit: 10_000_000, balance: 2_500_000, today: "2026-10-24", statementDay: 10, paymentDueDay: 30, graceDays: 55, minPaymentPercent: 5 })
    expect(s.available).toBe(7_500_000)
    expect(s.lastStatement).toBe("2026-10-10")
    expect(s.graceEnd).toBe("2026-12-04")
    expect(s.graceDaysLeft).toBe(41)
    expect(s.nextPaymentDate).toBe("2026-10-30")
    expect(s.minPayment).toBe(125_000)
  })

  it("without a grace length the grace ends on the first due day after the statement", () => {
    const s = creditCardStatus({ limit: 5_000_000, balance: 100_000, today: "2026-10-05", statementDay: 20, paymentDueDay: 10, minPaymentPercent: 3 })
    expect(s.lastStatement).toBe("2026-09-20")
    expect(s.graceEnd).toBe("2026-10-10")
    expect(s.nextPaymentDate).toBe("2026-10-10")
    expect(s.minPayment).toBe(3_000)
  })

  it("clamps statement day 31 in February, rounds the minimum up and never exceeds the balance", () => {
    expect(creditCardStatus({ limit: 1000, balance: 0, today: "2026-02-28", statementDay: 31 }).lastStatement).toBe("2026-02-28")
    expect(creditCardStatus({ limit: 1000, balance: 101, today: "2026-02-10", paymentDueDay: 15, minPaymentPercent: 5 }).minPayment).toBe(6)
    expect(creditCardStatus({ limit: 1000, balance: 50, today: "2026-02-10", paymentDueDay: 15 }).minPayment).toBe(50)
    expect(creditCardStatus({ limit: 1000, balance: 1500, today: "2026-02-10" }).available).toBe(0)
  })

  it("card status: payments lower the balance and raise the available limit", () => {
    const card = { kind: "credit_card" as const, creditLimit: 10_000_000, openingBalance: 2_000_000, openingDate: "2026-10-01", statementDay: 10, paymentDueDay: 30, minPaymentPercent: 5 }
    const s = liabilityStatus(card, [{ date: "2026-10-15", amount: 500_000 }, { date: "2026-09-30", amount: 999 }], "2026-10-24")
    expect(s.remaining).toBe(1_500_000)
    expect(s.card?.available).toBe(8_500_000)
    expect(s.nextPayment).toEqual({ date: "2026-10-30", amount: 75_000 })
  })
})

describe("debts", () => {
  it("remaining after partial returns, due date payment and overdue", () => {
    const debt = { kind: "debt" as const, direction: "i_owe" as const, amount: 500_000, openingBalance: 500_000, openingDate: "2026-10-01", dueDate: "2026-11-01" }
    const s = liabilityStatus(debt, [{ date: "2026-10-10", amount: 200_000 }], "2026-10-24")
    expect(s.remaining).toBe(300_000)
    expect(s.nextPayment).toEqual({ date: "2026-11-01", amount: 300_000 })
    expect(s.overdue).toBe(false)
    expect(liabilityStatus(debt, [], "2026-11-02").overdue).toBe(true)
    expect(liabilityStatus(debt, [{ date: "2026-10-10", amount: 600_000 }], "2026-10-24").nextPayment).toBeNull()
  })
})

describe("zoned time", () => {
  it("10:00 Moscow is 07:00 UTC", () => {
    expect(new Date(zonedTime("2026-10-27", 10, 0, "Europe/Moscow")).toISOString()).toBe("2026-10-27T07:00:00.000Z")
    expect(new Date(zonedTime("2026-07-01", 9, 30, "America/New_York")).toISOString()).toBe("2026-07-01T13:30:00.000Z")
  })
})
