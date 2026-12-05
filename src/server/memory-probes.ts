/**
 * What holds the server's memory, by name. Long-lived caches and buffers register a cheap probe (a count or a byte
 * size that is already tracked, never a walk over the data); the heap watchdog (heap-watchdog.ts) prints the largest
 * ones when the heap passes its warning level, so an out-of-memory crash is not silent about its likely owner.
 * Bookkeeping only: nothing here changes how the server behaves.
 */
export type MemoryProbeUnit = "bytes" | "items"

interface Probe { read: () => number; unit: MemoryProbeUnit }

const probes = new Map<string, Probe>()

/** Register a probe; the returned function removes it. The same name replaces the earlier probe. */
export function registerMemoryProbe(name: string, read: () => number, unit: MemoryProbeUnit = "items"): () => void {
  const probe: Probe = { read, unit }
  probes.set(name, probe)
  return () => { if (probes.get(name) === probe) probes.delete(name) }
}

const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0)}MB`

/** Every probe read once (a failing probe is skipped), the largest first: bytes before item counts. */
export function readMemoryProbes(): Array<{ name: string; value: number; unit: MemoryProbeUnit }> {
  const out: Array<{ name: string; value: number; unit: MemoryProbeUnit }> = []
  for (const [name, probe] of probes) {
    try {
      const value = probe.read()
      if (Number.isFinite(value) && value > 0) out.push({ name, value, unit: probe.unit })
    } catch { /* a probe must never break the report */ }
  }
  return out.sort((a, b) => (a.unit === b.unit ? b.value - a.value : a.unit === "bytes" ? -1 : 1))
}

/** `name=12MB, other=3400 items`, at most `limit` entries. */
export function describeMemoryProbes(limit = 12): string {
  return readMemoryProbes().slice(0, limit)
    .map(({ name, value, unit }) => `${name}=${unit === "bytes" ? mb(value) : `${Math.round(value)} items`}`).join(", ")
}

/** Test hook. */
export function clearMemoryProbes(): void { probes.clear() }
