/** In-memory replacement of `lib/db/kv` for the throwaway update server: same surface, no database. */
const store = new Map<string, string | null>()
export const get = (key: string): string | null => store.get(key) ?? null
export const getJson = <T>(key: string): T | null => { const v = store.get(key); return v ? (JSON.parse(v) as T) : null }
export const set = (key: string, value: string | null): void => { store.set(key, value) }
export const setJson = (key: string, value: unknown): void => { store.set(key, JSON.stringify(value)) }
export const remove = (key: string): void => { store.delete(key) }
export const getMany = (keys: readonly string[]): Map<string, string | null> => new Map(keys.map((k) => [k, get(k)]))
export const listPrefix = (prefix: string): Array<{ key: string; value: string | null }> => [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value }))
export const kv = { get, getJson, set, setJson, remove, getMany, listPrefix }
