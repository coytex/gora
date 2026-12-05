import {accountUpdateInput} from '../finance-ui';
import {buildLiabilityInput, editableMoney, emptyForm, formFromLiability, parseMoney, parseSignedMoney, type Liability} from '../liabilities';

describe('C-01 signed balances', () => {
  const account = {id: 'a1', name: 'Карта', currency: 'RUB', balance: -50000};

  it('keeps the minus when a negative balance is shown for editing', () => {
    expect(editableMoney(-50000)).toBe('-500');
    expect(editableMoney(-12345)).toBe('-123,45');
    expect(editableMoney(50000)).toBe('500');
    expect(editableMoney(0)).toBe('0');
  });

  it('parses a signed amount and leaves the unsigned parser strict', () => {
    expect(parseSignedMoney('-500')).toBe(-50000);
    expect(parseSignedMoney('−1 234,5')).toBe(-123450);
    expect(parseSignedMoney('500')).toBe(50000);
    expect(parseSignedMoney('-0')).toBe(0);
    expect(parseSignedMoney('--5')).toBeNull();
    expect(parseSignedMoney('abc')).toBeNull();
    expect(parseMoney('-500')).toBeNull();
  });

  it('round-trips a negative balance', () => {
    expect(parseSignedMoney(editableMoney(-50000))).toBe(-50000);
  });

  it('renaming an account with a negative balance does not send the balance', () => {
    const input = accountUpdateInput(account, {name: 'Карта 2', currency: 'RUB', balanceText: editableMoney(account.balance)});
    expect(input).toEqual({id: 'a1', name: 'Карта 2'});
    expect('balance' in (input as object)).toBe(false);
  });

  it('sends the balance when the user changed it, including to a negative value', () => {
    expect(accountUpdateInput(account, {name: 'Карта', currency: 'RUB', balanceText: '100'})).toEqual({id: 'a1', balance: 10000});
    expect(accountUpdateInput(account, {name: 'Карта', currency: 'RUB', balanceText: '-750,50'})).toEqual({id: 'a1', balance: -75050});
    expect(accountUpdateInput(account, {name: 'Карта', currency: 'USD', balanceText: '-500'})).toEqual({id: 'a1', currency: 'USD'});
  });

  it('an emptied balance field means «unchanged», an invalid one is rejected', () => {
    expect(accountUpdateInput(account, {name: 'Карта', currency: 'RUB', balanceText: '  '})).toEqual({id: 'a1'});
    expect(accountUpdateInput(account, {name: 'Карта', currency: 'RUB', balanceText: '12x'})).toBeNull();
  });

  it('a liability form with a negative remaining balance is diffed correctly', () => {
    const item = {id: 'l1', kind: 'loan', name: 'Кредит', currency: 'RUB', amount: 100000, termMonths: 12, status: {remaining: -2000}} as unknown as Liability;
    const start = formFromLiability(item);
    expect(start.balance).toBe('-20');
    const built = buildLiabilityInput({...start, name: 'Кредит 2'}, start);
    expect(built).toEqual({ok: true, input: {name: 'Кредит 2'}});
    const changed = buildLiabilityInput({...start, balance: '-30'}, start);
    expect(changed).toEqual({ok: true, input: {balance: -3000}});
    expect(buildLiabilityInput({...emptyForm('debt'), name: 'x', amount: '100', balance: '-5'}).ok).toBe(true);
  });
});
