import { randomBytes } from "node:crypto"
import type { DesignProvider, GenState } from "../types"

/** A PNG header with a real size and some bytes after it (enough for the store and the board; nothing here draws it). */
export function fakePng(w: number, h: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(25)
  ihdr.writeUInt32BE(13, 0); ihdr.write("IHDR", 4); ihdr.writeUInt32BE(w, 8); ihdr.writeUInt32BE(h, 12)
  return Buffer.concat([sig, ihdr, randomBytes(64)])
}

export interface FakeProvider extends DesignProvider {
  created: Array<{ brief: string; count: number; device: string; referenceIds: string[] }>
  polls: Map<string, number>
  inflight: { now: number; max: number }
  /** remote id -> outcome after `after` polls */
  plan: Map<string, { after: number; state: GenState; error?: string }>
}

export function fakeProvider(options: { after?: number; failIds?: string[]; htmlFor?: (id: string) => string; delayMs?: number } = {}): FakeProvider {
  let n = 0
  const provider: FakeProvider = {
    created: [], polls: new Map(), inflight: { now: 0, max: 0 }, plan: new Map(),
    async create(input) {
      provider.created.push({ brief: input.brief, count: input.count, device: input.device, referenceIds: input.referenceIds })
      return { remoteIds: Array.from({ length: input.count }, () => `rem_${++n}`) }
    },
    async status(id) {
      provider.inflight.now++; provider.inflight.max = Math.max(provider.inflight.max, provider.inflight.now)
      try {
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs))
        const count = (provider.polls.get(id) ?? 0) + 1
        provider.polls.set(id, count)
        const planned = provider.plan.get(id)
        if (planned) return count > planned.after ? { state: planned.state, ...(planned.error ? { error: planned.error } : {}) } : { state: "pending" as GenState }
        if (options.failIds?.includes(id)) return count > (options.after ?? 0) ? { state: "failed", error: "the model failed" } : { state: "pending" }
        return count > (options.after ?? 0) ? { state: "ready" } : { state: "pending" }
      } finally { provider.inflight.now-- }
    },
    async html(id) { return options.htmlFor?.(id) ?? `<!doctype html><html><head><title>${id}</title></head><body><h1>Design ${id}</h1><script>alert(1)</script></body></html>` },
    async account() { return { credits: 42 } },
  }
  return provider
}
