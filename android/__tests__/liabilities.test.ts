import {
  buildLiabilityInput, dayLabel, dayToIso, daysLeftLabel, daysUntil, editableMoney, emptyForm, formatMoney, formFromLiability, isoToDay, liabilityTitle,
  mapOverview, parseDecimal, parseMoney, paymentVerb, type Liability, type Overview,
} from '../src/gora/liabilities';

const NB = ' ';

describe('money', () => {
  it('formats minor units with thousands separators and the currency sign', () => {
    expect(formatMoney(500000, 'RUB')).toBe(`5${NB}000${NB}₽`);
    expect(formatMoney(123456789, 'RUB')).toBe(`1${NB}234${NB}567,89${NB}₽`);
    expect(formatMoney(5, 'USD')).toBe(`0,05${NB}$`);
    expect(formatMoney(-150050, 'EUR')).toBe(`−1${NB}500,50${NB}€`);
    expect(formatMoney(1000, 'RUB', true)).toBe(`+10${NB}₽`);
    expect(formatMoney(0, 'RUB', true)).toBe(`0${NB}₽`);
    expect(formatMoney(100, 'CHF')).toBe(`1${NB}CHF`);
  });
  it('parses rubles with decimals into kopecks', () => {
    expect(parseMoney('5000')).toBe(500000);
    expect(parseMoney('5 000')).toBe(500000);
    expect(parseMoney('1234,5')).toBe(123450);
    expect(parseMoney('99.90')).toBe(9990);
    expect(parseMoney('0,07')).toBe(7);
    expect(parseMoney('12 345 ₽')).toBe(1234500);
    expect(parseMoney('1,234')).toBeNull();
    expect(parseMoney('-5')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('')).toBeNull();
  });
  it('round-trips through the editable form', () => {
    for (const value of [0, 7, 9990, 123450, 500000]) expect(parseMoney(editableMoney(value))).toBe(value);
    expect(editableMoney(123450)).toBe('1234,50');
    expect(editableMoney(null)).toBe('');
  });
  it('parses percents', () => {
    expect(parseDecimal('12,5')).toBe(12.5);
    expect(parseDecimal('3')).toBe(3);
    expect(parseDecimal('x')).toBeNull();
  });
});

describe('calendar days', () => {
  it('converts between "YYYY-MM-DD" and the DateField ISO value', () => {
    expect(isoToDay(dayToIso('2026-11-05'))).toBe('2026-11-05');
    expect(dayToIso('nope')).toBeNull();
    expect(isoToDay('2026-01-02')).toBe('2026-01-02');
  });
  it('counts days and labels them', () => {
    expect(daysUntil('2026-11-05', '2026-10-24')).toBe(12);
    expect(daysUntil('2026-10-20', '2026-10-24')).toBe(-4);
    expect(daysLeftLabel(0)).toBe('Сегодня');
    expect(daysLeftLabel(1)).toBe('Завтра');
    expect(daysLeftLabel(5)).toBe('Через 5 дней');
    expect(daysLeftLabel(-2, true)).toBe('Просрочено на 2 дня');
    expect(daysLeftLabel(-21)).toBe('Просрочено на 21 день');
    expect(dayLabel('2026-11-05', '2026-10-24')).toBe('5 ноя');
    expect(dayLabel('2027-03-01', '2026-10-24', true)).toBe('1 марта 2027');
  });
});

describe('overview mapping', () => {
  const overview: Overview = {
    totals: [
      {currency: 'USD', assets: 0, owedToMe: 0, totalDebt: 10000, monthlyObligations: 0, netWorth: -10000, count: 1},
      {currency: 'EUR', assets: 0, owedToMe: 0, totalDebt: 0, monthlyObligations: 0, netWorth: 0, count: 0},
      {currency: 'RUB', assets: 10000000, owedToMe: 300000, totalDebt: 5000000, monthlyObligations: 2500000, netWorth: 5300000, count: 3},
    ],
    upcoming: [
      {id: 'b', kind: 'loan', name: 'Ипотека', counterparty: null, direction: null, currency: 'RUB', date: '2026-11-05', amount: 2500000, daysLeft: 12, overdue: false},
      {id: 'a', kind: 'debt', name: null, counterparty: 'Саша', direction: 'i_owe', currency: 'RUB', date: '2026-10-22', amount: 500000, daysLeft: -2, overdue: true},
    ],
    counts: {debt: 2, credit_card: 0, loan: 1},
  };
  it('puts RUB first, drops empty currencies, sorts payments by date', () => {
    const view = mapOverview(overview, '2026-10-24');
    expect(view.totals.map(row => row.currency)).toEqual(['RUB', 'USD']);
    expect(view.upcoming.map(item => item.id)).toEqual(['a', 'b']);
    expect(view.upcoming[0]).toMatchObject({title: 'Саша', when: '22 окт · Просрочено на 2 дня'});
    expect(view.upcoming[1].when).toBe('5 ноя · Через 12 дней');
    expect(view).toMatchObject({total: 3, overdue: 1, empty: false});
  });
  it('treats a missing overview as empty', () => {
    expect(mapOverview(null)).toMatchObject({totals: [], upcoming: [], total: 0, empty: true, counts: {debt: 0, credit_card: 0, loan: 0}});
  });
});

describe('liability form', () => {
  it('builds a debt create input in minor units with the time zone', () => {
    const form = {...emptyForm('debt'), direction: 'owed_to_me' as const, personName: 'Петя', amount: '3 000', dueDate: '2026-10-30'};
    expect(buildLiabilityInput(form, null, 'Europe/Moscow')).toEqual({ok: true, input: {
      kind: 'debt', currency: 'RUB', direction: 'owed_to_me', personName: 'Петя', dueDate: '2026-10-30', amount: 300000, remindDays: [3, 1], remindTime: '10:00', timeZone: 'Europe/Moscow',
    }});
  });
  it('validates required fields per kind', () => {
    expect(buildLiabilityInput(emptyForm('debt'))).toMatchObject({ok: false, field: 'personName'});
    expect(buildLiabilityInput({...emptyForm('debt'), personName: 'Саша'})).toMatchObject({ok: false, field: 'amount'});
    expect(buildLiabilityInput({...emptyForm('credit_card'), name: 'Т-Банк'})).toMatchObject({ok: false, field: 'creditLimit'});
    expect(buildLiabilityInput({...emptyForm('credit_card'), name: 'Т', creditLimit: '100000', paymentDueDay: '40'})).toMatchObject({ok: false, field: 'paymentDueDay'});
    expect(buildLiabilityInput({...emptyForm('loan'), name: 'Ипотека', amount: '5000000'})).toMatchObject({ok: false, field: 'termMonths'});
    expect(buildLiabilityInput({...emptyForm('loan'), name: 'Ипотека', amount: '5000000', termMonths: '240', remindTime: '25:00'})).toMatchObject({ok: false, field: 'remindTime'});
  });
  it('builds card and loan inputs', () => {
    const card = buildLiabilityInput({...emptyForm('credit_card'), name: 'Т-Банк', creditLimit: '150000', balance: '12500,5', statementDay: '5', paymentDueDay: '25', graceDays: '55', minPaymentPercent: '3', annualRate: '29,9'});
    expect(card).toEqual({ok: true, input: {kind: 'credit_card', name: 'Т-Банк', currency: 'RUB', creditLimit: 15000000, balance: 1250050, statementDay: 5, paymentDueDay: 25, graceDays: 55, minPaymentPercent: 3, annualRate: 29.9, remindDays: [3, 1], remindTime: '10:00'}});
    const loan = buildLiabilityInput({...emptyForm('loan'), name: 'Ипотека', amount: '5 000 000', annualRate: '12,5', termMonths: '240', startDate: '2026-01-15', remindDays: [], remindTime: '9:30'});
    expect(loan).toEqual({ok: true, input: {kind: 'loan', name: 'Ипотека', currency: 'RUB', startDate: '2026-01-15', paymentType: 'annuity', amount: 500000000, termMonths: 240, annualRate: 12.5, remindDays: [], remindTime: '09:30'}});
  });
  it('sends only the changed fields on edit', () => {
    const item = {
      id: 'l1', kind: 'debt', name: null, currency: 'RUB', direction: 'i_owe', personId: 'p1', personName: 'Саша', counterparty: null, counterpartyLabel: 'Саша', note: null,
      amount: 500000, openingBalance: 500000, openingDate: '2026-10-01', dueDate: '2026-11-01', creditLimit: null, graceDays: null, statementDay: null, paymentDueDay: null,
      minPaymentPercent: null, annualRate: null, termMonths: null, startDate: null, paymentType: null, monthlyPayment: null, remindDays: [3, 1], remindTime: '10:00', timeZone: 'Europe/Moscow',
      closed: false, closedAt: null, createdAt: null, updatedAt: null, lastPayment: null, paymentsCount: 1,
      status: {remaining: 300000, paid: 200000, interestPaid: 0, nextPayment: {date: '2026-11-01', amount: 300000}, monthlyObligation: 0, overdue: false},
    } as Liability;
    const initial = formFromLiability(item);
    expect(initial).toMatchObject({personId: 'p1', personName: 'Саша', amount: '5000', balance: '3000'});
    expect(buildLiabilityInput(initial, initial)).toEqual({ok: true, input: {}});
    expect(buildLiabilityInput({...initial, balance: '2500', note: 'отдаст частями'}, initial)).toEqual({ok: true, input: {balance: 250000, note: 'отдаст частями'}});
    expect(buildLiabilityInput({...initial, personId: null, personName: 'Петя'}, initial)).toEqual({ok: true, input: {personName: 'Петя', personId: null}});
    expect(buildLiabilityInput({...initial, dueDate: null}, initial)).toEqual({ok: true, input: {dueDate: null}});
    expect(liabilityTitle(item)).toBe('Саша');
    expect(paymentVerb(item)).toBe('Внести платёж');
    expect(paymentVerb({...item, direction: 'owed_to_me'})).toBe('Мне вернули');
  });
});
