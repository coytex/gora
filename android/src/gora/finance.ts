/**
 * 2.0.0-beta.15 — pure helpers behind the finance management UI (desktop finance-view.tsx parity): archived accounts,
 * reorder payloads and row labels. No React here so they can be unit-tested.
 */
export type AccountLike = {id: string; name: string; currency: string; balance: number; archivedAt?: unknown; sortOrder?: number};

/** `accountsList({includeArchived:true})` mixes both; pickers only get the live ones. */
export function splitAccounts<T extends {archivedAt?: unknown}>(list: T[]): {active: T[]; archived: T[]} {
  const active: T[] = [], archived: T[] = [];
  for (const item of list) (item.archivedAt ? archived : active).push(item);
  return {active, archived};
}

/** `accountsReorder({ids})` reorders the live accounts and keeps the archived ones after them (desktop does the same). */
export const accountOrder = (activeIds: string[], archivedIds: string[]) => [...activeIds, ...archivedIds.filter(id => !activeIds.includes(id))];

/** Row subtitle: «RUB · в архиве». */
export const accountSubtitle = (account: {currency: string; archivedAt?: unknown}) => account.archivedAt ? `${account.currency} · в архиве` : account.currency;

/** Label for the undo toast after a transaction delete: category, note or the kind. */
export function transactionLabel(tx: {type: string; category?: string | null; note?: string | null}): string {
  const text = tx.category?.trim() || tx.note?.trim();
  if (text) return text.length > 40 ? `${text.slice(0, 39)}…` : text;
  return tx.type === 'income' ? 'доход' : tx.type === 'expense' ? 'расход' : 'перевод';
}

/** After an account is gone (archived or deleted) the filter must not point at it. */
export const filterAfterRemoval = (selected: string | null, removedId: string) => selected === removedId ? null : selected;
