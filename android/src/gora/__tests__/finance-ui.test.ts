import {deleteAccountText, kindOf, limitWord, monthSums, monthText, summaryRows, transferInputs, txAmountText, txGroups, txLine, txTitle} from '../finance-ui';

const day = (offset: number, hour = 12) => {const date = new Date(); date.setDate(date.getDate() + offset); date.setHours(hour, 0, 0, 0); return date.toISOString();};
const tx = (id: string, type: string, amount: number, offset: number, extra: Record<string, unknown> = {}) => ({id, accountId: 'a1', type, amount, category: null, note: null, date: day(offset), ...extra});

describe('D18 operations', () => {
  it('groups by day with Сегодня and Вчера, newest first', () => {
    const groups = txGroups([tx('1', 'expense', 100, -1), tx('2', 'income', 500, 0), tx('3', 'expense', 50, 0, {date: day(0, 15)}), tx('4', 'expense', 10, -9)]);
    expect(groups.map(group => group.title).slice(0, 2)).toEqual(['Сегодня', 'Вчера']);
    expect(groups[0]!.items.map(item => item.id)).toEqual(['3', '2']);
    expect(groups).toHaveLength(3);
  });
  it('says the title, the line and the signed amount in words and signs, not in colour', () => {
    expect(txTitle(tx('1', 'expense', 1, 0))).toBe('Расход');
    expect(txTitle(tx('1', 'income', 1, 0, {category: 'Зарплата'}))).toBe('Зарплата');
    expect(txLine({note: 'Супермаркет'}, 'Основная карта')).toBe('Супермаркет · Основная карта');
    expect(txLine({note: null}, null)).toBe('');
    expect(txAmountText(tx('1', 'expense', 184050, 0), 'RUB')).toBe('−1 840,50 ₽');
    expect(txAmountText(tx('2', 'income', 21000000, 0), 'RUB')).toBe('+210 000 ₽');
    expect(kindOf('transfer')).toBe('transfer');
  });
  it('sums this month per currency and words it without empty halves', () => {
    const sums = monthSums([tx('1', 'expense', 3200000, 0), tx('2', 'income', 8000000, 0), tx('3', 'expense', 999, -45)], () => 'RUB');
    expect(sums).toEqual([{currency: 'RUB', income: 8000000, expense: 3200000}]);
    expect(monthSums([tx('1', 'expense', 100, 0, {category: 'Перевод'})], () => 'RUB')).toEqual([]);
    expect(monthText(sums[0])).toBe('За месяц: расходы 32 000 ₽ · доходы 80 000 ₽');
    expect(monthText({currency: 'RUB', income: 0, expense: 500})).toBe('За месяц: расходы 5 ₽');
    expect(monthText(undefined)).toBeNull();
  });
});

describe('D18 summary and cards', () => {
  it('lists only the non-zero rows and tags the currency when there are several', () => {
    const one = summaryRows([{currency: 'RUB', assets: 0, owedToMe: 0, totalDebt: 12000000, monthlyObligations: 1240000, netWorth: 0, count: 2}]);
    expect(one.map(row => row.label)).toEqual(['Я должен', 'В месяц']);
    const two = summaryRows([{currency: 'RUB', assets: 0, owedToMe: 500, totalDebt: 0, monthlyObligations: 0, netWorth: 0, count: 1}, {currency: 'USD', assets: 0, owedToMe: 0, totalDebt: 100, monthlyObligations: 0, netWorth: 0, count: 1}]);
    expect(two.map(row => row.label)).toEqual(['Мне должны · RUB', 'Я должен · USD']);
  });
  it('says the limit is nearly used from 90 percent', () => {
    expect(limitWord(.89)).toBeNull();
    expect(limitWord(.9)).toBe('лимит почти исчерпан');
    expect(limitWord(null)).toBeNull();
  });
});

describe('D19/D21 accounts and transfers', () => {
  it('writes a transfer as an expense and an income in the category Перевод', () => {
    expect(transferInputs({from: 'a1', to: 'a2', cents: 150000, date: 1000, note: null})).toEqual([
      {category: 'Перевод', amount: 150000, date: 1000, accountId: 'a1', type: 'expense'}, {category: 'Перевод', amount: 150000, date: 1000, accountId: 'a2', type: 'income'}]);
    expect(transferInputs({from: 'a1', to: 'a2', cents: 1, date: 1, note: 'Накопления'})[1]).toMatchObject({note: 'Накопления'});
  });
  it('asks only for an account with operations and names how many', () => {
    expect(deleteAccountText('Карта', 0)).toBeNull();
    expect(deleteAccountText('Карта', 48)).toBe('Удалить счёт «Карта» вместе с 48 операциями?');
    expect(deleteAccountText('Карта', 1)).toBe('Удалить счёт «Карта» вместе с 1 операцией?');
  });
});
