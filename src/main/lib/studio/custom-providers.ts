/**
 * Студия: custom providers added as data (contract: shared/studio-custom-providers.ts). This is the server side: persistence
 * (one kv entry per provider), the approval workflow, the keys, the adapters, and a test call.
 *
 * Rules that shape everything here:
 *  - An agent can only PROPOSE. A provider exists for jobs only after the owner approved it («Разрешить»); until then it has no
 *    adapter, no key use, no catalog. Declining a first proposal discards it.
 *  - A change that moves where requests go or what they carry (host, auth, templates, model lists, a higher rate limit) must be
 *    approved again; the old spec stays in force meanwhile. Minor changes (label, models, prices) apply at once, but a changed
 *    price is unverified until the owner confirms it.
 *  - Keys are the owner's: saved server-side per provider and slot, never returned, never given to agents. A changed host (or key
 *    slot) clears the stored key, so an approved update cannot carry a key to a new address.
 *  - Declared prices are unverified until the owner confirms them (`confirmPrices`); an unverified price makes every agent estimate
 *    "unknown" (approval card, unpriced reserve). The monthly cap applies either way.
 */
import { createHash } from "node:crypto"
import { assertPublicHttps } from "./download"
import { asFailure, StudioFailure } from "./errors"
import { keyTail, type ResolvedStudioKey } from "./keys"
import { sniffMime } from "./media"
import { createCustomAdapter, type CustomAdapter } from "./adapters/custom/adapter"
import { defaultAddressGuard, type AddressGuard } from "./adapters/custom/guard"
import { buildUrl, renderJson, renderPath, renderQuery, type TemplateVars } from "./adapters/custom/template"
import type { StudioCatalogs } from "./catalog"
import type { StudioInputAudio, StudioRequest } from "./adapters/types"
import {
  isCustomStudioProvider, type StudioCustomProviderId, type StudioCustomProviderState, type StudioError, type StudioKind, type StudioModel, type StudioProviderPreset, type StudioProviderStatus,
} from "../../../shared/studio"
import {
  STUDIO_CUSTOM_LIMITS, audioKindOfOperation, customDeclaresPrices, customPriceFingerprint, customProviderId, customProviderKinds, customProviderOperations, customProviderPreset,
  diffCustomSpecs, isMaterialCustomChange, kindOfOperation, parseCustomProviderSpec, summarizeCustomSpec,
  type StudioCustomChange, type StudioCustomCreator, type StudioCustomEvent, type StudioCustomIssue, type StudioCustomLastTest, type StudioCustomOperation, type StudioCustomPending,
  type StudioCustomProposal, type StudioCustomProviderDetail, type StudioCustomProviderSpec, type StudioCustomProviderView, type StudioCustomTestResult, type StudioCustomValidation,
} from "../../../shared/studio-custom-providers"

const INDEX_KEY = "studio.customProviders"
const recordKey = (id: string) => `studio.customProvider.${id}`
const TEST_POLL_LIMIT_MS = 120_000

export interface CustomKvPort {
  get(key: string): string | null
  /** null removes the key. */
  set(key: string, value: string | null): void
}

/** Keys of custom providers: one per provider and slot, in the encrypted secrets. Never returned to a renderer or an agent. */
export interface CustomKeyPort {
  get(id: string, slot: string): Promise<string | null>
  set(id: string, slot: string, value: string): Promise<void>
  /** Removes every slot of the provider. */
  clear(id: string): Promise<void>
}

export interface CustomProvidersDeps {
  kv: CustomKvPort
  keys: CustomKeyPort
  fetch?: typeof fetch
  resolve?: (host: string) => Promise<string[]>
  guard?: AddressGuard
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  demo?: () => boolean
  log?: (line: string) => void
}

interface StoredProposal { spec: StudioCustomProviderSpec; at: number; kind: "add" | "update"; changes: StudioCustomChange[]; createdBy: StudioCustomCreator }

interface Stored {
  id: string
  spec: StudioCustomProviderSpec | null
  proposed: StoredProposal | null
  specVersion: number
  createdBy: StudioCustomCreator
  createdAt: number
  approvedAt: number | null
  priceConfirmedAt: number | null
  /** `customPriceFingerprint` of the prices the owner confirmed. */
  priceFingerprint: string | null
  enabled: boolean
  lastTest: StudioCustomLastTest | null
}

const OWNER: StudioCustomCreator = { kind: "owner" }

/** Identifies one proposal: when it was made, by whom, and a hash of the exact spec. Any new proposal gets another version. */
function proposalVersion(proposal: StoredProposal): string {
  const digest = createHash("sha256").update(JSON.stringify({ spec: proposal.spec, kind: proposal.kind, createdBy: proposal.createdBy })).digest("hex").slice(0, 16)
  return `${proposal.at.toString(36)}-${digest}`
}

const sameCreator = (a: StudioCustomCreator, b: StudioCustomCreator): boolean =>
  a.kind === "owner" ? b.kind === "owner" : b.kind === "agent" && a.chatId === b.chatId && a.subChatId === b.subChatId

function parseCreator(value: unknown): StudioCustomCreator {
  const v = value as Record<string, unknown> | null
  if (v && v.kind === "agent" && typeof v.chatId === "string" && typeof v.subChatId === "string") return { kind: "agent", chatId: v.chatId, subChatId: v.subChatId, label: typeof v.label === "string" ? v.label : null }
  return OWNER
}

const asSpec = (value: unknown): StudioCustomProviderSpec | null => {
  if (!value) return null
  const parsed = parseCustomProviderSpec(value)
  return parsed.ok ? parsed.spec : null
}

function sampleVars(spec: StudioCustomProviderSpec): TemplateVars {
  const file = { mime: "image/png", bytes: Buffer.from("x") }
  const vars: TemplateVars = {
    prompt: "a test", model: "model-id", aspect_ratio: "1:1", resolution: "1024x1024", width: 1024, height: 1024, duration: 5, count: 1, seed: 1, audio: false, voice: "voice",
    language: "en", speed: 1, instructions: "calm", lyrics: "la", instrumental: false, format: "mp3", timestamps: "segments", diarize: false,
    input_image: file, input_images: [file], input_audio: { mime: "audio/mpeg", bytes: Buffer.from("x") },
  }
  for (const operation of customProviderOperations(spec)) {
    const op = spec.operations[operation]
    if (op?.shape === "http-recipe") for (const name of Object.keys(op.recipe.ref ?? {})) vars[`ref.${name}`] = "id123"
  }
  return vars
}

export interface CustomProviders {
  // ---- what the job runner, the catalog and the keys need (sync where possible) ----
  /** Approved providers (enabled or not): their jobs may still be polled. */
  ids(): StudioCustomProviderId[]
  /** Approved and enabled: the ones that offer models and take new jobs. */
  isActive(providerId: string): boolean
  kindsOf(providerId: string): StudioKind[]
  adapter(providerId: string): CustomAdapter | null
  preset(providerId: string): StudioProviderPreset | null
  /** The saved key of an approved provider; null when there is none. Server side only. */
  resolveKey(providerId: string): Promise<ResolvedStudioKey | null>
  status(providerId: string): Promise<StudioProviderStatus | null>
  statuses(): Promise<StudioProviderStatus[]>
  // ---- owner and agent operations ----
  list(): Promise<StudioCustomProviderView[]>
  detail(id: string): Promise<StudioCustomProviderDetail | null>
  validate(spec: unknown): Promise<StudioCustomValidation>
  /** An agent's add or update: validated, then waits for the owner (or applies at once when the change is minor). */
  propose(spec: unknown, createdBy: StudioCustomCreator): Promise<StudioCustomProposal>
  /** The owner adds one by hand: in force at once. */
  add(spec: unknown, options?: { confirmPrices?: boolean }): Promise<StudioCustomProviderDetail>
  /** The owner edits the spec: in force at once. */
  update(id: string, spec: unknown, options?: { confirmPrices?: boolean }): Promise<StudioCustomProviderDetail>
  /** `version` is the proposal's version the owner saw (`pending.version`); a changed proposal is refused. */
  approve(id: string, version: string): Promise<StudioCustomProviderDetail>
  decline(id: string, version: string): Promise<void>
  remove(id: string): Promise<void>
  /** Saves the key (tested first when the provider is approved). */
  setKey(id: string, key: string): Promise<StudioCustomProviderView>
  clearKey(id: string): Promise<StudioCustomProviderView>
  confirmPrices(id: string): Promise<StudioCustomProviderView>
  setEnabled(id: string, enabled: boolean): Promise<StudioCustomProviderView>
  test(id: string, input?: { operation?: StudioCustomOperation | undefined; model?: string | undefined }): Promise<StudioCustomTestResult>
  /** Agents remove only what agents created. */
  removeByAgent(id: string): Promise<void>
  // ---- wiring ----
  attach(catalogs: Pick<StudioCatalogs, "forget" | "lastError" | "noteError">): void
  onEvent(listener: (event: StudioCustomEvent) => void): () => void
}

export function createCustomProviders(deps: CustomProvidersDeps): CustomProviders {
  const { kv, keys } = deps
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const log = deps.log ?? (() => {})
  const guard = deps.guard ?? defaultAddressGuard(deps.resolve)
  const cache = new Map<string, Stored | null>()
  const adapters = new Map<string, { version: number; spec: StudioCustomProviderSpec; adapter: CustomAdapter }>()
  const listeners = new Set<(event: StudioCustomEvent) => void>()
  let catalogs: Pick<StudioCatalogs, "forget" | "lastError" | "noteError"> | null = null

  // ---- storage ----
  const readIndex = (): string[] => {
    try {
      const value = JSON.parse(kv.get(INDEX_KEY) ?? "[]") as unknown
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []
    } catch { return [] }
  }
  const writeIndex = (ids: string[]) => kv.set(INDEX_KEY, ids.length ? JSON.stringify(ids) : null)

  function load(id: string): Stored | null {
    if (cache.has(id)) return cache.get(id) ?? null
    let stored: Stored | null = null
    try {
      const raw = JSON.parse(kv.get(recordKey(id)) ?? "null") as Record<string, unknown> | null
      if (raw && typeof raw === "object") {
        const proposed = raw.proposed as Record<string, unknown> | null
        const proposedSpec = proposed ? asSpec(proposed.spec) : null
        stored = {
          id,
          spec: asSpec(raw.spec),
          proposed: proposed && proposedSpec ? {
            spec: proposedSpec, at: Number(proposed.at) || 0, kind: proposed.kind === "update" ? "update" : "add",
            changes: Array.isArray(proposed.changes) ? (proposed.changes as StudioCustomChange[]) : [], createdBy: parseCreator(proposed.createdBy),
          } : null,
          specVersion: Number(raw.specVersion) || 0,
          createdBy: parseCreator(raw.createdBy),
          createdAt: Number(raw.createdAt) || 0,
          approvedAt: typeof raw.approvedAt === "number" ? raw.approvedAt : null,
          priceConfirmedAt: typeof raw.priceConfirmedAt === "number" ? raw.priceConfirmedAt : null,
          priceFingerprint: typeof raw.priceFingerprint === "string" ? raw.priceFingerprint : null,
          enabled: raw.enabled !== false,
          lastTest: (raw.lastTest as StudioCustomLastTest | null) ?? null,
        }
        // A record with nothing in it (a spec that no longer parses) is not a provider.
        if (!stored.spec && !stored.proposed) stored = null
      }
    } catch { stored = null }
    cache.set(id, stored)
    return stored
  }

  function save(record: Stored): void {
    kv.set(recordKey(record.id), JSON.stringify(record))
    const index = readIndex()
    if (!index.includes(record.id)) writeIndex([...index, record.id])
    cache.set(record.id, record)
  }

  function drop(id: string): void {
    kv.set(recordKey(id), null)
    writeIndex(readIndex().filter((entry) => entry !== id))
    cache.set(id, null)
    adapters.delete(id)
  }

  const all = (): Stored[] => readIndex().flatMap((id) => { const record = load(id); return record ? [record] : [] }).sort((a, b) => a.createdAt - b.createdAt)
  const idOf = (providerId: string): string | null => (isCustomStudioProvider(providerId) ? providerId.slice("custom:".length) : null)

  const forget = (id: string) => { adapters.delete(id); catalogs?.forget(customProviderId(id)) }
  const emit = (event: StudioCustomEvent) => { for (const listener of [...listeners]) { try { listener(event) } catch (error) { log(`[studio] custom provider listener failed: ${error instanceof Error ? error.message : String(error)}`) } } }

  const pricesConfirmed = (record: Stored): boolean =>
    record.spec !== null && customDeclaresPrices(record.spec) && record.priceConfirmedAt !== null && record.priceFingerprint === customPriceFingerprint(record.spec)

  const isDemo = () => { try { return deps.demo?.() ?? false } catch { return false } }

  function adapterOf(record: Stored): CustomAdapter | null {
    if (!record.spec || record.approvedAt === null) return null
    const cached = adapters.get(record.id)
    if (cached && cached.version === record.specVersion && cached.spec === record.spec) return cached.adapter
    const adapter = createCustomAdapter(customProviderId(record.id), record.spec, {
      ...(deps.fetch ? { fetch: deps.fetch } : {}), guard, now, pricesConfirmed: () => { const current = load(record.id); return current ? pricesConfirmed(current) : false },
    })
    adapters.set(record.id, { version: record.specVersion, spec: record.spec, adapter })
    return adapter
  }

  // ---- validation ----
  async function validateSpec(input: unknown): Promise<StudioCustomValidation> {
    const parsed = parseCustomProviderSpec(input)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    const spec = parsed.spec
    const issues: StudioCustomIssue[] = []
    try {
      await assertPublicHttps(new URL(spec.baseUrl), deps.resolve)
    } catch {
      issues.push({ path: "baseUrl", message: "The host does not resolve to a public address" })
    }
    // Dry run: every request template is filled with sample values; the address must stay on the provider and the body must be JSON.
    const vars = sampleVars(spec)
    for (const operation of customProviderOperations(spec)) {
      const op = spec.operations[operation]
      if (!op || op.shape !== "http-recipe") continue
      const { recipe } = op
      const requests: [string, typeof recipe.submit][] = [["submit", recipe.submit]]
      if (recipe.poll) requests.push(["poll.request", recipe.poll.request])
      if (recipe.cancel) requests.push(["cancel", recipe.cancel])
      for (const [name, request] of requests) {
        try {
          buildUrl(spec.baseUrl, renderPath(request.path, vars), renderQuery(request.query, vars), STUDIO_CUSTOM_LIMITS.urlBuiltMax)
          if (request.body?.type === "json") JSON.stringify(renderJson(request.body.json, vars))
        } catch (error) {
          issues.push({ path: `operations.${operation}.recipe.${name}`, message: error instanceof Error ? error.message : "The request could not be built" })
        }
      }
    }
    for (const list of spec.modelLists) {
      try { buildUrl(spec.baseUrl, list.path, [], STUDIO_CUSTOM_LIMITS.urlBuiltMax) } catch (error) { issues.push({ path: "modelLists", message: error instanceof Error ? error.message : "Bad list path" }) }
    }
    return issues.length ? { ok: false, issues } : { ok: true, spec, summary: summarizeCustomSpec(spec) }
  }

  const refuse = (message: string): never => { throw new StudioFailure("bad-request", message) }
  const issueText = (issues: StudioCustomIssue[]): string => issues.slice(0, 5).map((issue) => `${issue.path}: ${issue.message}`).join("; ")

  async function validated(input: unknown): Promise<StudioCustomProviderSpec> {
    const result = await validateSpec(input)
    if (!result.ok) return refuse(`The provider spec is not valid: ${issueText(result.issues)}`)
    return result.spec
  }

  // ---- views ----
  async function keyOf(record: Stored): Promise<string | null> {
    const spec = record.spec ?? record.proposed?.spec
    if (!spec) return null
    return keys.get(record.id, spec.keySlot)
  }

  async function view(record: Stored): Promise<StudioCustomProviderView> {
    const spec = (record.spec ?? record.proposed?.spec)!
    const key = await keyOf(record)
    const providerId = customProviderId(record.id)
    const lastError = record.spec ? catalogs?.lastError(providerId) ?? null : null
    let state: StudioCustomProviderState
    if (!record.spec) state = "awaiting-approval"
    else if (!record.enabled) state = "disabled"
    else if (!key) state = "needs-key"
    else if (lastError) state = "error"
    else state = "ready"
    const pending: StudioCustomPending | null = record.proposed
      ? { kind: record.proposed.kind, proposedAt: record.proposed.at, version: proposalVersion(record.proposed), changes: record.proposed.changes, summary: summarizeCustomSpec(record.proposed.spec), createdBy: record.proposed.createdBy }
      : null
    return {
      id: record.id, providerId, label: spec.label, host: new URL(spec.baseUrl).host, homepage: spec.homepage ?? null, keyUrl: spec.keyUrl ?? null, keyHint: spec.keyHint,
      kinds: customProviderKinds(spec), operations: customProviderOperations(spec), createdBy: record.createdBy, createdAt: record.createdAt, approvedAt: record.approvedAt,
      enabled: record.enabled, state, keySlot: spec.keySlot, keySet: key !== null, keyTail: key ? keyTail(key) : null,
      pricesDeclared: customDeclaresPrices(spec), pricesConfirmed: pricesConfirmed(record), priceConfirmedAt: record.priceConfirmedAt, specVersion: record.specVersion,
      pending, lastError, lastTest: record.lastTest,
      modelCount: spec.models.length,
    }
  }

  async function detail(record: Stored): Promise<StudioCustomProviderDetail> {
    return { ...(await view(record)), spec: record.spec, proposed: record.proposed?.spec ?? null, summary: record.proposed ? summarizeCustomSpec(record.proposed.spec) : record.spec ? summarizeCustomSpec(record.spec) : null }
  }

  const need = (id: string): Stored => load(id) ?? refuse("There is no such provider")

  function limits(excludingId: string | null): void {
    const records = all().filter((record) => record.id !== excludingId)
    if (records.length >= STUDIO_CUSTOM_LIMITS.providersMax) refuse(`At most ${STUDIO_CUSTOM_LIMITS.providersMax} custom providers: remove one first`)
  }
  function pendingLimit(excludingId: string | null): void {
    if (all().filter((record) => record.proposed && record.id !== excludingId).length >= STUDIO_CUSTOM_LIMITS.pendingMax) {
      refuse(`${STUDIO_CUSTOM_LIMITS.pendingMax} provider requests already wait for the owner: ask the owner to answer them first`)
    }
  }

  /** A pending proposal is never silently replaced by another creator; the same creator's new one gets a new version, so the old card is refused. */
  function guardReplace(record: Stored, createdBy: StudioCustomCreator): void {
    if (record.proposed && !sameCreator(record.proposed.createdBy, createdBy)) refuse("A request from someone else is already waiting for the owner: wait for the answer")
  }
  function checkVersion(proposal: StoredProposal, version: string): void {
    if (proposalVersion(proposal) !== version) refuse("The request changed since the owner looked: review it again")
  }

  /** Applies `next` as the spec in force. A changed host or key slot clears the stored key. */
  async function applySpec(record: Stored, next: StudioCustomProviderSpec): Promise<void> {
    const previous = record.spec
    if (previous && (new URL(previous.baseUrl).origin !== new URL(next.baseUrl).origin || previous.keySlot !== next.keySlot)) await keys.clear(record.id)
    record.spec = next
    record.specVersion += 1
    forget(record.id)
  }

  async function propose(input: unknown, createdBy: StudioCustomCreator): Promise<StudioCustomProposal> {
    const result = await validateSpec(input)
    if (!result.ok) return { ok: false, issues: result.issues }
    const spec = result.spec
    const providerId = customProviderId(spec.id)
    const existing = load(spec.id)
    const summary = summarizeCustomSpec(spec)
    if (existing?.spec) {
      const changes = diffCustomSpecs(existing.spec, spec)
      if (changes.length === 0 && !existing.proposed) return { ok: true, id: spec.id, providerId, outcome: "applied", changes, summary }
      if (!isMaterialCustomChange(changes)) {
        // Minor: models, prices, labels. Applied at once; a pending material proposal stays as it was, rebased on nothing (the owner's card shows its own spec).
        existing.spec = spec
        existing.specVersion += 1
        save(existing)
        forget(spec.id)
        return { ok: true, id: spec.id, providerId, outcome: "applied", changes, summary }
      }
      guardReplace(existing, createdBy)
      pendingLimit(spec.id)
      existing.proposed = { spec, at: now(), kind: "update", changes, createdBy }
      save(existing)
      return { ok: true, id: spec.id, providerId, outcome: "awaiting-approval", kind: "update", changes, summary }
    }
    if (existing) {
      // A first add that still waits: the same creator's new proposal replaces it (with a new version); another creator's is refused.
      guardReplace(existing, createdBy)
      existing.proposed = { spec, at: now(), kind: "add", changes: [], createdBy }
      existing.createdBy = createdBy
      save(existing)
      return { ok: true, id: spec.id, providerId, outcome: "awaiting-approval", kind: "add", changes: [], summary }
    }
    limits(null)
    pendingLimit(null)
    save({
      id: spec.id, spec: null, proposed: { spec, at: now(), kind: "add", changes: [], createdBy }, specVersion: 0, createdBy, createdAt: now(), approvedAt: null,
      priceConfirmedAt: null, priceFingerprint: null, enabled: true, lastTest: null,
    })
    return { ok: true, id: spec.id, providerId, outcome: "awaiting-approval", kind: "add", changes: [], summary }
  }

  function confirmNow(record: Stored): void {
    if (!record.spec) return
    record.priceConfirmedAt = now()
    record.priceFingerprint = customPriceFingerprint(record.spec)
  }

  // ---- test ----
  const sampleRequest = (model: StudioModel, operation: StudioCustomOperation): StudioRequest => {
    const kind = kindOfOperation(operation)
    const speech = operation === "speech"
    return {
      prompt: speech ? "Test." : operation === "image" ? "a small red circle on a white background" : operation === "video" ? "a red ball rolling" : "a short soft click",
      count: 1, kind, audioKind: audioKindOfOperation(operation),
      ...(model.aspectRatios[0] ? { aspectRatio: model.aspectRatios[0] } : {}),
      ...(model.resolutions[0] ? { resolution: model.resolutions[0] } : {}),
      ...(kind === "video" || operation === "music" || operation === "sfx" ? { duration: model.durations.length ? Math.min(...model.durations) : 3 } : {}),
      voice: speech ? (model.voices[0]?.id ?? null) : null, language: null, speed: null, instructions: null, lyrics: null, instrumental: null,
      format: model.formats[0] ?? null, timestamps: "none", diarize: false, timeoutMs: TEST_POLL_LIMIT_MS,
    }
  }

  async function runTest(record: Stored, input: { operation?: StudioCustomOperation | undefined; model?: string | undefined }): Promise<StudioCustomTestResult> {
    const adapter = adapterOf(record)
    const spec = record.spec
    if (!adapter || !spec) return refuse("The provider is not approved yet: nothing can be sent to it")
    if (isDemo()) throw new StudioFailure("no-key", "There is no key for this provider")
    const key = await keys.get(record.id, spec.keySlot)
    if (!key) throw new StudioFailure("no-key", "The owner has not entered the key for this provider")
    const providerId = customProviderId(record.id)
    let result: StudioCustomTestResult
    try {
      if (!input.operation) {
        await adapter.test(key)
        let modelCount = 0
        for (const kind of customProviderKinds(spec)) modelCount += (await adapter.listModels(key, kind)).length
        result = { ok: true, operation: "key", model: null, error: null, modelCount, output: null }
      } else {
        const operation = input.operation
        if (!spec.operations[operation]) return refuse(`This provider does not offer ${operation}`)
        if (operation === "transcript") return refuse("A transcription cannot be tested without a recording: only the key is checked")
        const models = await adapter.listModels(key, kindOfOperation(operation))
        const model = models.find((candidate) => (input.model ? candidate.id === input.model : true) && (candidate.audioKind ?? candidate.kind) === (audioKindOfOperation(operation) ?? operation))
        if (!model) return refuse("That model is not offered by this provider")
        const request = sampleRequest(model, operation)
        const controller = new AbortController()
        const inputs = { images: [] as never[], audio: null as StudioInputAudio | null }
        let submitted = await adapter.submit(key, model, request, inputs, controller.signal)
        if (submitted.state === "pending") {
          const policy = adapter.pollPolicy(model.kind, model.audioKind)
          const started = now()
          const deadline = started + Math.min(policy.timeoutMs ?? TEST_POLL_LIMIT_MS, TEST_POLL_LIMIT_MS)
          const ref = submitted.ref
          for (;;) {
            await sleep(policy.intervalMs ?? 3000)
            if (now() > deadline) { await adapter.cancel?.(key, ref).catch(() => {}); throw new StudioFailure("timeout", "The test job did not finish in two minutes") }
            const polled = await adapter.poll(key, ref)
            if (polled.state === "failed") throw new StudioFailure(polled.error.code, polled.error.message)
            if (polled.state === "done") { submitted = polled; break }
          }
        }
        const first = submitted.files[0]
        const output = first
          ? first.kind === "bytes" ? { mime: sniffMime(first.bytes.subarray(0, 32)), bytes: first.bytes.length, host: null }
            : first.kind === "url" ? { mime: null, bytes: null, host: (() => { try { return new URL(first.url).host } catch { return null } })() } : { mime: null, bytes: null, host: null }
          : null
        result = { ok: true, operation, model: model.id, error: null, modelCount: models.length, output }
      }
      catalogs?.noteError(providerId, null)
    } catch (error) {
      if (error instanceof StudioFailure && error.code === "bad-request" && /not approved|cannot be tested|not offered|does not offer/.test(error.message)) throw error
      const failure = asFailure(error, key).toError()
      catalogs?.noteError(providerId, failure)
      result = { ok: false, operation: input.operation ?? "key", model: input.model ?? null, error: failure, modelCount: null, output: null }
    }
    record.lastTest = { at: now(), ok: result.ok, operation: result.operation, model: result.model, error: result.error, output: result.output, modelCount: result.modelCount }
    save(record)
    return result
  }

  const self: CustomProviders = {
    ids: () => all().filter((record) => record.spec && record.approvedAt !== null).map((record) => customProviderId(record.id)),
    isActive(providerId) {
      const id = idOf(providerId)
      const record = id ? load(id) : null
      return !!record && record.spec !== null && record.approvedAt !== null && record.enabled
    },
    kindsOf(providerId) {
      const id = idOf(providerId)
      const record = id ? load(id) : null
      return record?.spec ? customProviderKinds(record.spec) : []
    },
    adapter(providerId) {
      const id = idOf(providerId)
      const record = id ? load(id) : null
      return record ? adapterOf(record) : null
    },
    preset(providerId) {
      const id = idOf(providerId)
      const record = id ? load(id) : null
      const spec = record?.spec
      if (!record || !spec) return null
      return customProviderPreset({ providerId: customProviderId(record.id), label: spec.label, kinds: customProviderKinds(spec), keyUrl: spec.keyUrl ?? null, keyHint: spec.keyHint })
    },
    async resolveKey(providerId) {
      const id = idOf(providerId)
      const record = id ? load(id) : null
      if (!record?.spec || record.approvedAt === null) return null
      const key = await keys.get(record.id, record.spec.keySlot)
      return key ? { key, source: "studio", reusedFrom: null } : null
    },
    async status(providerId) {
      const id = idOf(providerId)
      const record = id ? load(id) : null
      if (!record?.spec || record.approvedAt === null) return null
      const v = await view(record)
      return {
        id: v.providerId, connected: v.keySet && v.enabled, keySource: v.keySet ? "studio" : null, reusedFrom: null, keyTail: v.keyTail, lastError: v.lastError,
        custom: { label: v.label, host: v.host, kinds: v.kinds, state: v.state, addedByAgent: v.createdBy.kind === "agent", pricesConfirmed: v.pricesConfirmed, hasPending: v.pending !== null },
      }
    },
    async statuses() {
      const out: StudioProviderStatus[] = []
      for (const record of all()) {
        const status = await self.status(customProviderId(record.id))
        if (status) out.push(status)
      }
      return out
    },

    list: async () => Promise.all(all().map((record) => view(record))),
    async detail(id) {
      const record = load(id)
      return record ? detail(record) : null
    },
    validate: validateSpec,
    propose,

    async add(input, options = {}) {
      const spec = await validated(input)
      if (load(spec.id)) return refuse("A provider with this id already exists")
      limits(null)
      const record: Stored = {
        id: spec.id, spec, proposed: null, specVersion: 1, createdBy: OWNER, createdAt: now(), approvedAt: now(),
        priceConfirmedAt: null, priceFingerprint: null, enabled: true, lastTest: null,
      }
      if (options.confirmPrices) confirmNow(record)
      save(record)
      forget(spec.id)
      return detail(record)
    },

    async update(id, input, options = {}) {
      const record = need(id)
      const spec = await validated(input)
      if (spec.id !== id) return refuse("The id of a provider cannot change: remove it and add a new one")
      if (!record.spec) {
        // Still waiting for its first approval: the owner's edit replaces what is proposed.
        record.proposed = { spec, at: now(), kind: "add", changes: [], createdBy: record.proposed?.createdBy ?? OWNER }
        save(record)
        return detail(record)
      }
      await applySpec(record, spec)
      record.proposed = null
      if (options.confirmPrices) confirmNow(record)
      save(record)
      return detail(record)
    },

    async approve(id, version) {
      const record = need(id)
      const proposal = record.proposed
      if (!proposal) return refuse("Nothing waits for approval")
      checkVersion(proposal, version)
      // The proposal was validated when it was made; the host may have changed since.
      const fresh = await validated(proposal.spec)
      // Validation awaits: a proposal made meanwhile is not the one the owner saw.
      if (record.proposed !== proposal) return refuse("The request changed since the owner looked: review it again")
      await applySpec(record, fresh)
      record.proposed = null
      if (record.approvedAt === null) { record.approvedAt = now(); record.enabled = true }
      save(record)
      emit({ type: "approved", id, kind: proposal.kind, createdBy: proposal.createdBy })
      return detail(record)
    },

    async decline(id, version) {
      const record = need(id)
      const proposal = record.proposed
      if (!proposal) return refuse("Nothing waits for approval")
      checkVersion(proposal, version)
      if (!record.spec) {
        await keys.clear(id)
        drop(id)
      } else {
        record.proposed = null
        save(record)
      }
      emit({ type: "declined", id, kind: proposal.kind, createdBy: proposal.createdBy })
    },

    async remove(id) {
      const record = need(id)
      await keys.clear(id)
      catalogs?.forget(customProviderId(id))
      drop(id)
      emit({ type: "removed", id, createdBy: record.createdBy })
    },

    async removeByAgent(id) {
      const record = need(id)
      if (record.createdBy.kind !== "agent") return refuse("Only the owner can remove a provider the owner added")
      await self.remove(id)
    },

    async setKey(id, key) {
      const record = need(id)
      const spec = record.spec ?? record.proposed!.spec
      const trimmed = key.trim()
      if (record.spec && record.approvedAt !== null && !isDemo()) {
        const adapter = adapterOf(record)
        try { await adapter!.test(trimmed) } catch (error) { throw asFailure(error, trimmed) }
      }
      await keys.set(id, spec.keySlot, trimmed)
      catalogs?.forget(customProviderId(id))
      catalogs?.noteError(customProviderId(id), null)
      return view(record)
    },

    async clearKey(id) {
      const record = need(id)
      await keys.clear(id)
      catalogs?.forget(customProviderId(id))
      return view(record)
    },

    async confirmPrices(id) {
      const record = need(id)
      if (!record.spec) return refuse("The provider is not approved yet")
      confirmNow(record)
      save(record)
      forget(id)
      return view(record)
    },

    async setEnabled(id, enabled) {
      const record = need(id)
      if (!record.spec) return refuse("The provider is not approved yet")
      record.enabled = enabled
      save(record)
      catalogs?.forget(customProviderId(id))
      return view(record)
    },

    async test(id, input = {}) {
      return runTest(need(id), input)
    },

    attach(target) { catalogs = target },
    onEvent(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return self
}
