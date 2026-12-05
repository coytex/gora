import {emptyForm, buildLiabilityInput} from '../liabilities';
import {goalDaysError} from '../growth-ui';

describe('D-21 client limits match the server', () => {
  it('a loan term is 1–600 months', () => {
    const base = {...emptyForm('loan'), name: 'Ипотека', amount: '1000000'};
    expect(buildLiabilityInput({...base, termMonths: '600'}).ok).toBe(true);
    expect(buildLiabilityInput({...base, termMonths: '601'})).toMatchObject({ok: false, field: 'termMonths'});
    expect(buildLiabilityInput({...base, termMonths: '720'})).toMatchObject({ok: false, field: 'termMonths'});
  });
  it('the goal of a bad habit is 1–36500 whole days', () => {
    expect(goalDaysError('')).toBeNull();
    expect(goalDaysError(' 90 ')).toBeNull();
    expect(goalDaysError('36500')).toBeNull();
    expect(goalDaysError('0')).toBe('От 1 до 36500 дней');
    expect(goalDaysError('36501')).toBe('От 1 до 36500 дней');
    expect(goalDaysError('9,5')).toBe('Целое число дней');
    expect(goalDaysError('123456')).toBe('Целое число дней');
  });
});
