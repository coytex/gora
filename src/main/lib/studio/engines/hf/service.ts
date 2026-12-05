/**
 * Студия engines, add from Hugging Face: inspect a link (nothing downloads), plan and prepare an install. The server never
 * trusts what the client says about a file: every role's files are looked up again in the Hub's listing at the pinned commit.
 */
import type { StudioEngineFile, StudioEnginesOverview, StudioHfFile, StudioHfFit, StudioHfInspectInput, StudioHfInstallInput, StudioHfPlan, StudioHfPreview, StudioHfRole, StudioHfSlot, StudioEngineModelSpec } from "../../../../../shared/studio-engines"
import { StudioFailure } from "../../errors"
import type { HostFigures } from "../preflight"
import { inspectRepo, MAX_LISTED_FILES, readRepoJson, type HfApiDeps, type HfFileInfo, type HfRepoInfo } from "./api"
import { licenseOf } from "./license"
import { buildModelSpec, defaultSelection, planOf, refOf, type PlanContext, type Selection } from "./plan"
import { quantOf, QUANT_PREFERENCE } from "./quant"
import { classify, rolesOfFile, type FitDraft } from "./rules"
import { parseHfLink, type HfLink } from "./url"

export interface HfEngineFacts {
  installed: boolean
  /** The engine's memory cap (its limits, or its defaults before it exists). */
  memoryBytes: number
  /** Ids of its models, built-in and added. */
  modelIds: ReadonlySet<string>
}

export interface HfServiceDeps {
  api: HfApiDeps
  host(): Promise<StudioEnginesOverview["host"]>
  engine(engineId: string): Promise<HfEngineFacts | null>
  now(): number
}

export interface PreparedInstall { spec: StudioEngineModelSpec; plan: StudioHfPlan; engineId: string; /** Repos the files come from, for the token check. */ gatedRepos: string[] }

const CACHE_MS = 5 * 60_000
const LISTED_FILES = 1000

const toFigures = (host: StudioEnginesOverview["host"]): HostFigures => ({ ramAvailableBytes: host.ramAvailableBytes, diskFreeBytes: host.diskFreeBytes, diskUsedBytes: host.diskUsedBytes, diskBudgetBytes: host.diskBudgetBytes })

function groupsOf(draft: FitDraft, info: HfRepoInfo, slot: FitDraft["slots"][number]): StudioHfSlot["groups"] {
  const byQuant = new Map<string | null, StudioEngineFile[]>()
  for (const file of [...slot.candidates].sort((a, b) => a.bytes - b.bytes || (a.path < b.path ? -1 : 1))) {
    const quant = quantOf(file.path)
    byQuant.set(quant, [...(byQuant.get(quant) ?? []), refOf(info.repo, info.sha, file, draft.dest[file.path])])
  }
  const selectedQuant = slot.selected[0] ? quantOf(slot.selected[0].path) : undefined
  const rank = (quant: string | null): number => (quant === selectedQuant ? -2 : quant === null ? 100 : (QUANT_PREFERENCE as readonly string[]).includes(quant) ? (QUANT_PREFERENCE as readonly string[]).indexOf(quant) : 50)
  return [...byQuant.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || (String(a[0]) < String(b[0]) ? -1 : 1)).map(([quant, files]) => ({ quant, files }))
}

export function createHfService(deps: HfServiceDeps) {
  const cache = new Map<string, { at: number; info: HfRepoInfo }>()

  async function repoInfo(repo: string, revision: string | null, subdir: string | null): Promise<HfRepoInfo> {
    // A pinned commit never changes: it can be kept. A branch is read fresh.
    const pinned = revision !== null && /^[0-9a-f]{40}$/.test(revision)
    const key = `${repo}@${revision ?? "-"}#${subdir ?? ""}`
    const hit = cache.get(key)
    if (pinned && hit && deps.now() - hit.at < CACHE_MS) return hit.info
    const info = await inspectRepo({ repo, revision, subdir }, deps.api)
    cache.set(key, { at: deps.now(), info })
    if (cache.size > 24) cache.delete(cache.keys().next().value as string)
    return info
  }

  const tokenSet = async (): Promise<boolean> => Boolean(await deps.api.token?.().catch(() => null))

  async function planContext(draft: FitDraft, info: HfRepoInfo, extraRepos: PlanContext["extraRepos"], host: StudioEnginesOverview["host"]): Promise<PlanContext> {
    const engine = await deps.engine(draft.engineId)
    return {
      info, host: toFigures(host), engineMemoryBytes: engine?.memoryBytes ?? 0, engineInstalled: engine?.installed ?? false, tokenSet: await tokenSet(),
      existingModelIds: engine?.modelIds ?? new Set(), extraRepos,
    }
  }

  async function classifyLink(link: HfLink, info: HfRepoInfo) {
    return classify({ info, requestedRevision: link.revision, subdir: link.subdir, focusFile: link.file, readJson: (path) => readRepoJson(info.repo, info.sha, path, deps.api) })
  }

  async function inspect(input: StudioHfInspectInput): Promise<StudioHfPreview> {
    const link = parseHfLink(input.url)
    const info = await repoInfo(link.repo, link.revision, link.subdir)
    const host = await deps.host()
    const lic = licenseOf(info)
    const listed = info.files.slice(0, LISTED_FILES)
    const files: StudioHfFile[] = listed.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, lfs: f.lfs, quant: quantOf(f.path), roles: rolesOfFile(f) }))
    let fits: StudioHfFit[] = []
    let refusals: StudioHfPreview["refusals"] = []
    if (input.purpose === "model") {
      const result = await classifyLink(link, info)
      refusals = result.fits.length ? [] : result.refusals
      fits = await Promise.all(result.fits.map(async (draft): Promise<StudioHfFit> => {
        const ctx = await planContext(draft, info, undefined, host)
        const selection = defaultSelection(draft, info)
        const slots: StudioHfSlot[] = draft.slots.map((slot) => ({
          role: slot.role, required: slot.required, multi: slot.multi, groups: groupsOf(draft, info, slot),
          selected: selection[slot.role] ?? [], prefill: slot.prefill,
        }))
        return {
          fitId: draft.fitId, engineId: draft.engineId, kind: draft.kind, audioKind: draft.audioKind, family: draft.family, label: draft.label, languages: draft.languages, voices: draft.voices,
          mode: draft.mode, slots, verified: draft.verified, warnings: draft.warnings, engineInstalled: ctx.engineInstalled, plan: planOf(draft, selection, ctx),
        }
      }))
    }
    return {
      repo: info.repo, author: info.author, name: info.repo.split("/")[1]!, url: `https://huggingface.co/${info.repo}`,
      requestedRevision: link.revision, revision: info.sha, subdir: link.subdir, focusFile: link.file,
      license: lic.license, licenseName: lic.licenseName, commercialOk: lic.commercialOk, gated: info.gated, private: info.private,
      needsToken: info.gated !== "no" || info.private, tokenSet: await tokenSet(), pipelineTag: info.pipelineTag, library: info.library,
      totalBytes: info.files.reduce((sum, f) => sum + f.bytes, 0), fileCount: info.files.length, truncated: info.truncated || info.files.length > LISTED_FILES || info.files.length >= MAX_LISTED_FILES,
      files, fits, refusals, host,
    }
  }

  /** Looks every chosen file up again in the Hub's listing at its pinned commit. */
  async function resolveSelection(draft: FitDraft, info: HfRepoInfo, input: StudioHfInstallInput): Promise<{ selection: Selection; extraRepos: Array<{ repo: string; gated: boolean }> }> {
    const selection: Selection = {}
    const extra = new Map<string, boolean>()
    const mainFiles = new Map(info.files.map((f) => [f.path, f] as const))
    for (const [role, refs] of Object.entries(input.roles) as Array<[StudioHfRole, Array<{ repo: string; revision: string; path: string }>]>) {
      const out: StudioEngineFile[] = []
      for (const ref of refs) {
        if (ref.repo === info.repo && info.sha.startsWith(ref.revision)) {
          const file = mainFiles.get(ref.path)
          if (!file) throw new StudioFailure("bad-request", `${ref.path} is not in this repository`)
          out.push(refOf(info.repo, info.sha, file, draft.dest[file.path]))
          continue
        }
        const other = await repoInfo(ref.repo, ref.revision, null)
        const file = other.files.find((f: HfFileInfo) => f.path === ref.path)
        if (!file) throw new StudioFailure("bad-request", `${ref.path} is not in ${ref.repo}`)
        extra.set(ref.repo, other.gated !== "no" || other.private)
        out.push(refOf(other.repo, other.sha, file))
      }
      selection[role] = out
    }
    return { selection, extraRepos: [...extra].map(([repo, gated]) => ({ repo, gated })) }
  }

  async function prepare(input: StudioHfInstallInput): Promise<PreparedInstall> {
    const link = parseHfLink(input.url)
    const info = await repoInfo(link.repo, input.revision, link.subdir)
    const result = await classifyLink(link, info)
    const draft = result.fits.find((fit) => fit.fitId === input.fitId && fit.engineId === input.engineId)
    if (!draft) throw new StudioFailure("unsupported", "This repository does not fit that engine")
    const resolved = draft.mode === "speaches-pull" ? { selection: {} as Selection, extraRepos: [] } : await resolveSelection(draft, info, input)
    // A role the request leaves out gets the preselection (an explicit empty list means «no file»).
    const preselected = defaultSelection(draft, info)
    const selection: Selection = draft.mode === "speaches-pull" ? {} : { ...preselected, ...resolved.selection }
    const extraRepos = resolved.extraRepos
    const ctx = await planContext(draft, info, extraRepos, await deps.host())
    const plan = planOf(draft, selection, ctx, input.label)
    const spec = buildModelSpec({ draft, info, selection, url: `https://huggingface.co/${info.repo}`, now: deps.now(), label: input.label })
    const gatedRepos = [...(info.gated !== "no" || info.private ? [info.repo] : []), ...extraRepos.filter((r) => r.gated).map((r) => r.repo)]
    return { spec, plan, engineId: draft.engineId, gatedRepos }
  }

  return {
    inspect,
    /** The checks of an install without starting it. */
    async plan(input: StudioHfInstallInput): Promise<StudioHfPlan> { return (await prepare(input)).plan },
    prepare,
  }
}

export type HfService = ReturnType<typeof createHfService>
