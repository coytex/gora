jest.mock('../../native', () => ({rpcPath: (procedure: string, input?: unknown) => `${procedure}?${JSON.stringify(input)}`}));
import {cardEntries, cardSourceLabel, type Liability} from '../liabilities';

describe('credit-card purchases (2.0.0-beta.35)', () => {
  it('merges purchases (+) and payments (−), newest first', () => {
    const entries = cardEntries(
      [{transactionId: 't1', date: '2026-10-20', amount: 120000, category: 'Продукты', note: null}, {transactionId: 't2', date: '2026-10-25', amount: 50000, category: null, note: 'такси'}],
      [{id: 'p1', liabilityId: 'c', date: '2026-10-22', amount: 300000, note: null, transactionId: null}],
    );
    expect(entries.map(entry => `${entry.kind}:${entry.id}`)).toEqual(['purchase:t2', 'payment:p1', 'purchase:t1']);
    expect(entries[0].title).toBe('Покупка');
    expect(entries[2].title).toBe('Продукты');
  });
  it('names a card for «Списать с» with what is available', () => {
    const card = {name: 'Сбер', counterparty: null, counterpartyLabel: null, personName: null, kind: 'credit_card', currency: 'RUB', status: {remaining: 0, paid: 0, interestPaid: 0, nextPayment: null, monthlyObligation: 0, overdue: false, card: {available: 5880000, utilization: 0, lastStatement: null, graceEnd: null, graceDaysLeft: null, nextPaymentDate: null, minPayment: 0}}} as unknown as Liability;
    expect(cardSourceLabel(card)).toMatch(/^Сбер · кредитная карта · доступно 58\s800\s₽$/u);
  });
});
