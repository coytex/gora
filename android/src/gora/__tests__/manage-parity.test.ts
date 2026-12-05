import {boardSubtitle, columnDeleteBlocker, isRemoteBoard, moveTargets, nextPosition, orderWithArchived, splitArchived} from '../boards';
import {accountOrder, accountSubtitle, filterAfterRemoval, splitAccounts, transactionLabel} from '../finance';

describe('boards management helpers (2.0.0-beta.15)', () => {
  it('detects remote CRM boards by kind', () => {
    expect(isRemoteBoard({kind: 'remote'})).toBe(true);
    expect(isRemoteBoard({kind: 'local'})).toBe(false);
    expect(isRemoteBoard(null)).toBe(false);
  });
  it('splits archived boards out of the list', () => {
    const {active, archived} = splitArchived([{id: 'a', archivedAt: null}, {id: 'b', archivedAt: '2026-10-01'}, {id: 'c'}]);
    expect(active.map(b => b.id)).toEqual(['a', 'c']);
    expect(archived.map(b => b.id)).toEqual(['b']);
  });
  it('builds a full reorder payload with archived ids at the tail', () => {
    expect(orderWithArchived(['b', 'a'], ['z', 'a'])).toEqual(['b', 'a', 'z']);
  });
  it('blocks column delete while tasks remain', () => {
    expect(columnDeleteBlocker(0)).toBeNull();
    expect(columnDeleteBlocker(3)).toContain('3');
  });
  it('lists move targets without the current column and computes the next position', () => {
    expect(moveTargets([{id: '1'}, {id: '2'}], '1').map(c => c.id)).toEqual(['2']);
    expect(nextPosition([{position: 2}, {position: 5}, {}])).toBe(6);
    expect(nextPosition([])).toBe(1);
  });
  it('labels board rows', () => {
    expect(boardSubtitle({description: ' Планы ', kind: 'local'})).toBe('Планы');
    expect(boardSubtitle({description: null, kind: 'remote', archivedAt: 1})).toBe('Общая доска из CRM · в архиве');
  });
});

describe('finance management helpers (2.0.0-beta.15)', () => {
  it('splits archived accounts and keeps them in the reorder payload', () => {
    const {active, archived} = splitAccounts([{id: 'a'}, {id: 'b', archivedAt: 1}]);
    expect(active.map(a => a.id)).toEqual(['a']);
    expect(archived.map(a => a.id)).toEqual(['b']);
    expect(accountOrder(['a'], ['b'])).toEqual(['a', 'b']);
  });
  it('labels transactions for the undo toast', () => {
    expect(transactionLabel({type: 'expense', category: 'Продукты'})).toBe('Продукты');
    expect(transactionLabel({type: 'expense', category: null, note: 'x'.repeat(60)})).toHaveLength(40);
    expect(transactionLabel({type: 'income'})).toBe('доход');
    expect(transactionLabel({type: 'transfer', category: ' '})).toBe('перевод');
  });
  it('resets the filter when the selected account goes away', () => {
    expect(filterAfterRemoval('a', 'a')).toBeNull();
    expect(filterAfterRemoval('a', 'b')).toBe('a');
    expect(accountSubtitle({currency: 'RUB', archivedAt: 1})).toBe('RUB · в архиве');
  });
});
