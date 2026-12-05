/** Runs one call of the `structure` tool. Never throws: every failure is `{ ok: false, error }`. */
import { eq } from "drizzle-orm"
import { z } from "zod"
import { chats, getDatabase, projects } from "../db"
import type { KvSqlite } from "../db/kv"
import {
  GROUP_LIMITS, keyOfNode, linkKey, reportItemInputSchema, reportLinkInputSchema, resolveRef, slug, STRUCTURE_LIMITS,
  type CodeItem, type ExtraStepInput, type GroupInput, type StoredGroup, type StructureView, type FlowStepView, type PlanLinkInput, type PlanNodeInput, type PlanUnitInput, type ProcessInput, type StructureKind,
} from "../../../shared/structure"
import { resolveChatRoot } from "../project-run-guide"
import {
  applyNotes, applyPlanOps, claimKeys, isStructureEnabled, loadLogic, loadReported, releaseKeys, removeProcess, saveReported, StructureLimitError, upsertProcess,
} from "./kv-store"
import { groupMatcher, loadGroups, saveGroupSet } from "./groups"
import { buildFlowView, buildProcessViews, resolveEndpointRef } from "./merge-logic"
import { loadNotes, loadProcesses } from "./kv-store"
import { basename } from "node:path"
import { syncProjectScannerGaps } from "./scanner-gaps"
import { refreshStructure, type RefreshInput, type RefreshResult } from "./refresh"
import { STRUCTURE_ROLE_ACTIONS, structureToolShape, type StructureRole } from "./tool-definitions"
import { verifyEvidence } from "./verify-evidence"
import { MAIN_BRANCH_ID, branchSource, type ProjectBranchList } from "../../../shared/project-branches"
import { defaultBranchDeps } from "../project-branches/default-deps"
import { listProjectBranches } from "../project-branches/list"
import { buildStructureView } from "./view"

export interface ProjectToolContextLike {
  chatId: string
  subChatId?: string
  runId?: string | null
}

export interface ChatRootInfo { projectId: string; root: string; projectPath: string }

export interface StructureToolDeps {
  now?: () => number
  sqlite?: KvSqlite
  refresh?: (input: RefreshInput) => Promise<RefreshResult>
  isChatActive?: (chatId: string) => boolean
  /** The chat's project and folders; default: the database. */
  resolveRoot?: (chatId: string) => ChatRootInfo | null
  /** Overrides the project toggle (tests). */
  enabled?: boolean | ((projectId: string) => boolean)
  /** The project's branches (read only); default: git and the profile database. */
  branches?: (projectId: string) => Promise<ProjectBranchList>
}

const argsSchema = z.object(structureToolShape)
interface ToolArgs {
  action: string
  nodes?: PlanNodeInput[]
  links?: PlanLinkInput[]
  units?: PlanUnitInput[]
  remove?: string[]
  items?: z.infer<typeof reportItemInputSchema>[]
  reportedLinks?: z.infer<typeof reportLinkInputSchema>[]
  keys?: string[]
  note?: string
  filter?: { status?: string[]; kind?: string[]; search?: string; unit?: string; branch?: string }
  processes?: ProcessInput[]
  removeProcesses?: string[]
  groups?: GroupInput[]
  unit?: string
  flowKey?: string
  stepNotes?: { stepId: string; text: string }[]
  extraSteps?: ExtraStepInput[]
  removeNotes?: string[]
  include?: ("flow" | "processes")[]
}
const PLAN_NOTE = "The owner sees the cards in the Схема (Blueprint) tab. Say in one short sentence that the plan is ready; do not repeat the list." // i18n-ignore: instructions for the model
const GET_CAP = 150
const FLOW_LINES = 300

/** The flow as an agent needs it to describe steps: ids, kinds, labels, three levels deep, at most 300 lines. */
function flowForAgent(fv: ReturnType<typeof buildFlowView>) {
  let lines = 0
  interface Row { id: string; kind: string; label: string; confidence: string; note?: string; planned?: true; children?: Row[]; else?: Row[] }
  const rows = (steps: FlowStepView[], depth: number): Row[] => {
    const out: Row[] = []
    for (const s of steps) {
      if (lines >= FLOW_LINES) break
      lines++
      const row: Row = { id: s.id, kind: s.kind, label: s.label, confidence: s.confidence, ...(s.note ? { note: s.note.text } : {}), ...(s.planned ? { planned: true as const } : {}) }
      if (depth < 2) {
        const kids = s.kind === "call" || s.kind === "tx" ? s.steps ?? [] : s.kind === "branch" ? s.then ?? [] : []
        if (kids.length) row.children = rows(kids, depth + 1)
        if (s.kind === "branch" && s.else?.length) row.else = rows(s.else, depth + 1)
      }
      out.push(row)
    }
    return out
  }
  const steps = rows(fv.steps, 0)
  return {
    key: fv.key, status: fv.endpointStatus, hasCode: fv.hasCode, truncated: fv.truncated || lines >= FLOW_LINES, steps,
    outcomes: fv.outcomes.map((o) => ({ status: o.status, ...(o.code ? { code: o.code } : {}), error: o.error })),
    ...(fv.orphanedNotes > 0 ? { orphanedNotes: fv.orphanedNotes } : {}),
  }
}

export function resolveChatInfo(chatId: string): ChatRootInfo | null {
  try {
    const db = getDatabase()
    const chat = db.select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()
    if (!chat?.projectId) return null
    const project = db.select({ path: projects.path }).from(projects).where(eq(projects.id, chat.projectId)).get()
    if (!project?.path) return null
    return { projectId: chat.projectId, root: resolveChatRoot(chatId) ?? project.path, projectPath: project.path }
  } catch {
    return null
  }
}

export function isEnabledFor(projectId: string, deps?: StructureToolDeps): boolean {
  const e = deps?.enabled
  if (typeof e === "function") return e(projectId)
  if (typeof e === "boolean") return e
  return isStructureEnabled(projectId, deps?.sqlite)
}

const fail = (error: string): Record<string, unknown> => ({ ok: false, error })

/** How many cards each group holds in the merged view, and what no group took (a sample of paths to name next). */
function groupStats(view: StructureView, unit: string | null, groups: readonly StoredGroup[]) {
  const scoped = view.items.filter((i) => i.kind !== "link" && (!unit || i.unit === unit))
  const perGroup = groups.map((g) => ({ name: g.name, cards: scoped.filter((i) => i.resource === g.name).length }))
  const open = scoped.filter((i) => !i.resource)
  const endpoints = open.filter((i) => i.kind === "endpoint")
  return {
    perGroup,
    unmatched: { endpoints: endpoints.length, tables: open.filter((i) => i.kind === "table").length, sample: endpoints.slice(0, 15).map((i) => `${i.method ?? ""} ${i.path ?? i.name}`.trim()) },
  }
}

export async function runStructureTool(
  rawArgs: unknown,
  context: ProjectToolContextLike,
  role: StructureRole,
  deps: StructureToolDeps = {},
): Promise<Record<string, unknown>> {
  try {
    const parsed = argsSchema.safeParse(rawArgs ?? {})
    if (!parsed.success) return fail(parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "))
    const args = parsed.data as unknown as ToolArgs
    const action = args.action
    const info = (deps.resolveRoot ?? resolveChatInfo)(context.chatId)
    if (!info) return fail("This chat has no project, so there is no structure map")
    const { projectId } = info
    if (!isEnabledFor(projectId, deps)) return fail("The structure map is off for this project (the owner can turn it on in the project settings)")
    if (!(STRUCTURE_ROLE_ACTIONS[role] as readonly string[]).includes(action)) return fail(`Action "${action}" is not available to a ${role} agent`)
    const now = (deps.now ?? Date.now)()
    const viewDeps = { sqlite: deps.sqlite, isChatActive: deps.isChatActive }

    switch (action) {
      case "branches": {
        const list = await (deps.branches ?? ((id: string) => listProjectBranches(id, defaultBranchDeps())))(projectId)
        return {
          ok: true, hasRepo: list.hasRepo, mainBranch: list.mainBranch,
          branches: list.branches.map((b) => ({
            id: b.id, branch: b.branch, folder: b.relDir, main: b.isPrimary, role: b.role,
            ...(b.label ? { label: b.label } : {}), ...(b.purpose ? { purpose: b.purpose } : {}),
            ...(b.ahead !== null ? { ahead: b.ahead } : {}), ...(b.behind !== null ? { behind: b.behind } : {}),
            uncommittedChanges: b.dirty, changedFiles: b.changedFiles,
            structureRead: b.isPrimary ? true : b.snapshotAt !== null,
            ...(b.owner ? { owner: { chat: b.owner.chatName ?? b.owner.chatId, ...(b.owner.taskTitle ? { task: b.owner.taskTitle, taskStatus: b.owner.taskStatus } : {}) } } : {}),
          })),
          note: "Read-only. get with filter.branch shows another branch's cards once the owner has read it in the Схема (Blueprint) tab.", // i18n-ignore
        }
      }

      case "get": {
        const branchId = args.filter?.branch && args.filter.branch !== MAIN_BRANCH_ID ? args.filter.branch : null
        const view = buildStructureView(projectId, now, viewDeps, branchId)
        if (branchId && !view.code.hasSnapshot) {
          return fail(`Branch "${branchId}" has not been read yet: ask the owner to pick it in the Схема (Blueprint) tab, or use action branches to see which branches were read`) // i18n-ignore
        }
        const f = args.filter
        const q = f?.search?.trim().toLowerCase()
        const matching = view.items.filter((i) =>
          (!f?.status?.length || f.status.includes(i.status)) &&
          (!f?.kind?.length || f.kind.includes(i.kind)) &&
          (!f?.unit || i.unit === f.unit) &&
          (!q || `${i.name} ${i.path ?? ""} ${i.summary} ${i.key}`.toLowerCase().includes(q)))
        const items = matching.slice(0, GET_CAP).map((i) => ({
          key: i.key, kind: i.kind, status: i.status, name: i.name,
          ...(i.planState ? { planState: i.planState } : {}),
          ...(i.path ? { path: i.path } : {}), summary: i.summary,
          ...(i.unit ? { unit: i.unit } : {}),
          ...(i.evidence[0] ? { evidenceFirst: `${i.evidence[0].file}:${i.evidence[0].line}` } : {}),
          ...(i.kind === "endpoint" && f?.kind?.includes("endpoint") && i.flow ? { flow: i.flow } : {}),
        }))
        const result: Record<string, unknown> = {
          ok: true, counts: view.counts, total: matching.length, truncated: matching.length > GET_CAP,
          ...(branchId ? { branch: branchId } : {}),
          plan: { ...view.plan, approved: view.plan.approvedRev !== null },
          code: { hasSnapshot: view.code.hasSnapshot, extractedAt: view.code.extractedAt, stale: view.code.stale, stacks: view.code.stacks, exact: view.code.exact, truncated: view.code.truncated },
          items,
          ...(view.units?.length ? { units: view.units.map((u) => ({ key: u.key, name: u.name, dir: u.dir, runtime: u.runtime, stacks: u.stacks, recognised: u.recognised, source: u.source, counts: u.counts })) } : {}),
        }
        if (args.include?.includes("flow")) {
          if (!args.flowKey) return { ...result, flow: null, flowError: "include flow needs flowKey (an endpoint key or \"METHOD /path\")" }
          const resolved = resolveEndpointRef(view, args.flowKey)
          if (!resolved) return { ...result, flow: null, flowError: `no endpoint matches "${args.flowKey}"` }
          result.flow = flowForAgent(buildFlowView(view, loadLogic(projectId, branchSource(branchId), deps.sqlite), loadNotes(projectId, deps.sqlite), resolved, now))
        }
        if (args.include?.includes("processes")) {
          result.processes = buildProcessViews({ view, logic: loadLogic(projectId, branchSource(branchId), deps.sqlite), notes: loadNotes(projectId, deps.sqlite), processes: loadProcesses(projectId, deps.sqlite), now })
            .map((p) => ({ id: p.id, name: p.name, summary: p.summary, source: p.source, hidden: p.hidden, status: p.status, endpoints: p.endpoints.map((e) => ({ key: e.key, label: e.label, resolved: e.resolved })) }))
        }
        return result
      }

      case "propose_plan":
      case "update_plan": {
        const mode = action === "propose_plan" ? "propose" : "update"
        if (!args.nodes?.length && !args.links?.length && !args.units?.length && !(mode === "update" && args.remove?.length)) {
          return fail(mode === "propose" ? "propose_plan needs nodes, links and/or units" : "update_plan needs nodes, links, units and/or remove")
        }
        if (mode === "propose" && args.remove?.length) return fail("remove is only for update_plan")
        try {
          const result = applyPlanOps(projectId, { nodes: args.nodes, links: args.links, units: args.units, remove: mode === "update" ? args.remove : undefined, mode }, deps.sqlite, now)
          return { ok: true, ...result, note: PLAN_NOTE }
        } catch (error) {
          if (error instanceof StructureLimitError) return fail(error.message)
          throw error
        }
      }

      case "report_code_items": {
        if (!args.items?.length && !args.reportedLinks?.length) return fail("report_code_items needs items and/or reportedLinks")
        const warnings: string[] = []
        const accepted: CodeItem[] = []
        let rejected = 0
        for (const item of args.items ?? []) {
          const checked = await verifyEvidence(info.root, item.evidence)
          warnings.push(...checked.dropped)
          if (checked.ok.length === 0) {
            rejected++
            warnings.push(`${item.kind} "${item.name}" rejected: no evidence that exists on disk`)
            continue
          }
          const details = { ...(item.details ?? {}), ...(item.confidence !== undefined ? { confidence: item.confidence } : {}) }
          accepted.push({
            key: keyOfNode(item), kind: item.kind, name: item.name,
            ...(item.unit && slug(item.unit) ? { unit: slug(item.unit) } : {}),
            ...(item.method ? { method: item.method } : {}), ...(item.path !== undefined ? { path: item.path } : {}),
            ...(item.summary ? { summary: item.summary } : {}),
            evidence: checked.ok, confidence: "likely", origin: "agent",
            ...(Object.keys(details).length ? { details } : {}),
          })
        }
        // nodes a link may point to: the view's nodes plus the items just accepted
        const view = buildStructureView(projectId, now, viewDeps)
        const refs = [
          ...view.items.filter((i) => i.kind !== "link").map((i) => ({ key: i.key, kind: i.kind as StructureKind, name: i.name, method: i.method, path: i.path })),
          ...accepted.map((i) => ({ key: i.key, kind: i.kind as StructureKind, name: i.name, method: i.method, path: i.path })),
        ]
        const unitKeys = (view.units ?? []).map((u) => u.key)
        let linkCount = 0
        for (const link of args.reportedLinks ?? []) {
          const from = resolveRef(link.from, refs, unitKeys)
          const to = resolveRef(link.to, refs, unitKeys)
          if (!from || !to) {
            rejected++
            warnings.push(`link ${link.from} ${link.relation} ${link.to} rejected: "${!from ? link.from : link.to}" is unknown or ambiguous`)
            continue
          }
          const checked = await verifyEvidence(info.root, link.evidence)
          warnings.push(...checked.dropped)
          if (checked.ok.length === 0) {
            rejected++
            warnings.push(`link ${link.from} ${link.relation} ${link.to} rejected: no evidence that exists on disk`)
            continue
          }
          const key = linkKey(from, link.relation, to)
          accepted.push({
            key, kind: "link", name: `${from} ${link.relation} ${to}`.slice(0, STRUCTURE_LIMITS.name),
            evidence: checked.ok, confidence: "likely", origin: "agent",
            details: { from, to, relation: link.relation, ...(link.confidence !== undefined ? { confidence: link.confidence } : {}) },
          })
          linkCount++
        }
        if (accepted.length > 0) {
          const current = loadReported(projectId, deps.sqlite)
          const byKey = new Map((current?.items ?? []).map((i) => [i.key, i]))
          for (const item of accepted) byKey.set(item.key, item)
          saveReported(projectId, { v: 1, items: [...byKey.values()].slice(-STRUCTURE_LIMITS.items), updatedAt: now }, deps.sqlite)
          syncProjectScannerGaps({ projectId, projectName: basename(info.projectPath), roots: [info.root, info.projectPath], now }, deps.sqlite)
        }
        return { ok: true, accepted: accepted.length - linkCount, links: linkCount, rejected, warnings, note: "Reported items show as \"likely\" until the code is read exactly." }
      }

      case "refresh": {
        const run = deps.refresh ?? ((input: RefreshInput) => refreshStructure(input, { sqlite: deps.sqlite }))
        const result = await run({ projectId, root: info.root, projectPath: info.projectPath, chatId: context.chatId, now: deps.now })
        return result.ok ? { ...result } : { ok: false, error: result.error, code: result.code }
      }

      case "claim": {
        if (!args.keys?.length) return fail("claim needs keys")
        const view = buildStructureView(projectId, now, viewDeps)
        const refs = view.items.filter((i) => i.kind !== "link").map((i) => ({ key: i.key, kind: i.kind as StructureKind, name: i.name, method: i.method, path: i.path }))
        const warnings: string[] = []
        const keys = args.keys.map((k) => {
          const resolved = resolveRef(k, refs)
          if (!resolved) warnings.push(`"${k}" matches no card yet; claimed as written`)
          return resolved ?? k
        })
        const claimed = claimKeys(projectId, context.chatId, keys, args.note, now, deps.sqlite)
        return { ok: true, claimed, keys, warnings }
      }

      case "release": {
        const released = releaseKeys(projectId, context.chatId, args.keys?.length ? args.keys : "all", deps.sqlite)
        return { ok: true, released }
      }

      case "describe_process": {
        if (!args.processes?.length && !args.removeProcesses?.length) return fail("describe_process needs processes and/or removeProcesses")
        const view = buildStructureView(projectId, now, viewDeps)
        const rejected: { id?: string; name?: string; ref?: string; reason: string }[] = []
        let applied = 0
        let removed = 0
        try {
          for (const p of args.processes ?? []) {
            const endpoints: { ref: string; label?: string }[] = []
            for (const e of p.endpoints) {
              const key = resolveEndpointRef(view, e.ref)
              if (!key) { rejected.push({ name: p.name, ref: e.ref, reason: "no such endpoint (or ambiguous); not stored" }); continue }
              if (!endpoints.some((x) => x.ref === key)) endpoints.push({ ref: key, ...(e.label ? { label: e.label } : {}) })
            }
            if (endpoints.length === 0) { rejected.push({ name: p.name, reason: "no endpoint of this process could be resolved" }); continue }
            const id = (p.id ? slug(p.id) : slug(p.name)).slice(0, 60) || "process"
            upsertProcess(projectId, { id, name: p.name, ...(p.summary !== undefined ? { summary: p.summary } : {}), endpoints }, "ai", now, deps.sqlite)
            applied++
          }
          for (const id of args.removeProcesses ?? []) {
            const r = removeProcess(projectId, id, "agent", now, deps.sqlite)
            if (r === "removed") removed++
            else rejected.push({ id, reason: r === "owner" ? "the owner created or renamed this process; only the owner can delete it" : "no such process" })
          }
        } catch (error) {
          if (error instanceof StructureLimitError) return fail(error.message)
          throw error
        }
        return { ok: true, applied: { processes: applied, removed }, rejected, note: "The owner sees these in the Processes view as described by AI." }
      }

      case "describe_steps": {
        if (!args.flowKey) return fail("describe_steps needs flowKey (an endpoint key or \"METHOD /path\")")
        if (!args.stepNotes?.length && !args.extraSteps?.length && !args.removeNotes?.length) return fail("describe_steps needs stepNotes, extraSteps and/or removeNotes")
        const view = buildStructureView(projectId, now, viewDeps)
        const key = resolveEndpointRef(view, args.flowKey)
        if (!key) return fail(`no endpoint matches "${args.flowKey}"`)
        const logic = loadLogic(projectId, "main", deps.sqlite)
        const notes = loadNotes(projectId, deps.sqlite)
        const current = buildFlowView(view, logic, notes, key, now)
        const flow = logic?.flows.find((f) => f.key === key)
        const ids = new Set<string>()
        const walk = (steps: FlowStepView[]) => { for (const s of steps) { ids.add(s.id); walk(s.steps ?? []); walk(s.then ?? []); walk(s.else ?? []) } }
        if (flow) walk(current.steps.filter((s) => s.confidence !== "ai"))
        const topIds = new Set(current.steps.filter((s) => s.confidence !== "ai").map((s) => s.id))
        const near = [...ids].slice(0, 8)
        const rejected: { stepId?: string; text?: string; reason: string }[] = []
        const okNotes: { stepId: string; text: string }[] = []
        for (const n of args.stepNotes ?? []) {
          if (ids.has(n.stepId)) okNotes.push(n)
          else rejected.push({ stepId: n.stepId, reason: `unknown step id; valid ids of this flow start with: ${near.join(", ") || "(the flow has no code steps)"}` })
        }
        const okExtra: ExtraStepInput[] = []
        for (const e of args.extraSteps ?? []) {
          if (e.after !== null && !topIds.has(e.after)) { rejected.push({ text: e.text, reason: "after must be the id of a top-level step of this flow, or null" }); continue }
          if (e.planned) { okExtra.push({ ...e, evidence: undefined }); continue }
          const checked = await verifyEvidence(info.root, e.evidence ?? [])
          if (checked.ok.length === 0) { rejected.push({ text: e.text, reason: "no evidence that exists on disk (file inside the project, line within the file), or set planned:true" }); continue }
          okExtra.push({ ...e, evidence: checked.ok })
        }
        let result
        try {
          result = applyNotes(projectId, { flowKey: key, notes: okNotes, extra: okExtra, remove: args.removeNotes }, now, deps.sqlite)
        } catch (error) {
          if (error instanceof StructureLimitError) return fail(error.message)
          throw error
        }
        const after = buildFlowView(view, logic, loadNotes(projectId, deps.sqlite), key, now)
        return {
          ok: true, applied: { notes: result.notes, extraSteps: result.extra, removed: result.removed }, rejected,
          ...(after.orphanedNotes > 0 ? { orphaned: after.orphanedNotes } : {}),
          note: "The owner sees these sentences as described by AI. Keep them plain, in the owner's language.",
        }
      }

      case "set_groups": {
        if (!args.groups?.length) return fail("set_groups needs groups (at least one, each with a name and members and/or patterns)")
        const view = buildStructureView(projectId, now, viewDeps)
        const unitKeys = (view.units ?? []).map((u) => u.key)
        let unit: string | null = null
        if (args.unit?.trim()) {
          unit = args.unit.trim().toLowerCase()
          if (!unitKeys.includes(unit)) return fail(`unknown unit "${args.unit}"; the units are: ${unitKeys.join(", ") || "none (this project is one backend: omit unit)"}`)
        } else if (unitKeys.length > 1) {
          return fail(`this project has several services (${unitKeys.join(", ")}): call set_groups once per service with its unit`)
        }
        const nodes = view.items.filter((i) => i.kind !== "link" && (!unit || i.unit === unit)).map((i) => ({ key: i.key, kind: i.kind as StructureKind, name: i.name, method: i.method, path: i.path }))
        const unknown: string[] = []
        const warnings: string[] = []
        const taken = new Set<string>()
        const names = new Set<string>()
        const stored: StoredGroup[] = []
        let duplicates = 0
        for (const g of args.groups) {
          // the name is also the group's key: no "/" in it (a path-like key would be cut to its last segment)
          const name = g.name.replace(/\s*\/\s*/g, " - ").trim().slice(0, GROUP_LIMITS.name)
          if (names.has(name.toLowerCase())) return fail(`two groups are named "${name}": give each group its own name`)
          names.add(name.toLowerCase())
          const members: string[] = []
          for (const ref of g.members ?? []) {
            const key = resolveRef(ref, nodes, unitKeys)
            if (!key) { unknown.push(ref); continue }
            if (taken.has(key)) { duplicates++; continue }
            taken.add(key)
            members.push(key)
          }
          const patterns = [...new Set((g.patterns ?? []).map((p) => p.trim()).filter(Boolean))]
          if (members.length === 0 && patterns.length === 0) { warnings.push(`group "${name}" dropped: none of its members is known and it has no patterns`); continue }
          stored.push({ name, summary: g.summary ?? "", members, patterns })
        }
        if (stored.length === 0) return { ...fail("no group could be stored: every group lost all its members"), unknown: unknown.slice(0, 30) }
        const set = saveGroupSet(projectId, unit, stored, now, deps.sqlite)
        const after = buildStructureView(projectId, now, viewDeps)
        const stats = groupStats(after, unit, stored)
        return {
          ok: true, rev: set.rev, unit, groups: stored.length, members: stored.reduce((n, g) => n + g.members.length, 0),
          perGroup: stats.perGroup, unmatched: stats.unmatched,
          ...(unknown.length ? { unknownMembers: unknown.slice(0, 30), unknownCount: unknown.length } : {}),
          ...(duplicates ? { duplicateMembers: duplicates } : {}),
          warnings,
          note: "The owner sees these groups in every Схема (Blueprint) view. Cards no group takes show as other; add patterns or members for them and call set_groups again with the whole list.", // i18n-ignore: instructions for the model
        }
      }

      case "get_groups": {
        const view = buildStructureView(projectId, now, viewDeps)
        const state = loadGroups(projectId, deps.sqlite)
        const sets = Object.entries(state.sets).map(([key, set]) => {
          const unit = key || null
          const stats = groupStats(view, unit, set.groups)
          return {
            unit, rev: set.rev, setAt: set.setAt,
            groups: set.groups.map((g) => ({ name: g.name, summary: g.summary, members: g.members.length, patterns: g.patterns, cards: stats.perGroup.find((p) => p.name === g.name)?.cards ?? 0 })),
            unmatched: stats.unmatched,
          }
        })
        return { ok: true, active: sets.length > 0, sets }
      }

      default:
        return fail(`Unknown action "${action}"`)
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}
