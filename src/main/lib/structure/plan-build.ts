/**
 * «Поручить агенту построить недостающее»: the plan cards that have no code yet, grouped by part, and the tasks that
 * build them. It is its own, explicit action (approving the plan only marks it): the owner sees the preview first, one
 * task is made per part and no more than MAX_BUILD_TASKS in one go, and pressing it again creates nothing twice
 * (the task keys carry the plan revision). Pure parts are exported for tests; the task creation takes its dependencies.
 */
import { slug, type PlanBuildGroup, type PlanBuildPreview, type PlanBuildResult, type StructureItemView, type StructureView } from "../../../shared/structure"

export const MAX_BUILD_TASKS = 12
const SAMPLE = 5
const BRIEF_ITEMS = 40

/** Cards still to build: in the plan AND approved by the owner, not in code, not claimed by an agent, links left out. A card only proposed is a draft, not a target. */
export function missingItems(view: Pick<StructureView, "items">): StructureItemView[] {
  return view.items.filter((i) => i.kind !== "link" && i.planned && i.planState === "approved" && !i.inCode && i.status === "draft")
}

const labelOf = (i: StructureItemView) => (i.kind === "endpoint" ? `${i.method ?? ""} ${i.path ?? i.name}`.trim() : i.name)

export function planBuildGroups(view: Pick<StructureView, "items"> & { resources?: StructureView["resources"] }): { groups: PlanBuildGroup[]; members: Map<string, StructureItemView[]> } {
  const raw = new Map<string, StructureItemView[]>()
  for (const item of missingItems(view)) {
    const id = `${item.unit ?? ""}/${item.resource ?? ""}`
    const list = raw.get(id) ?? []
    list.push(item)
    raw.set(id, list)
  }
  // the largest parts first; a stable order within equal sizes
  const ordered = [...raw].map(([id, list]) => ({ id: slug(id) || "part", list })).sort((a, b) => b.list.length - a.list.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const seen = new Map<string, number>()
  const groups: PlanBuildGroup[] = []
  const members = new Map<string, StructureItemView[]>()
  for (const { id: base, list } of ordered) {
    // two parts can slug to one id: each keeps its own task
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const id = n > 1 ? `${base}-${n}` : base
    members.set(id, list)
    groups.push({
      id, unit: list[0]!.unit ?? null, part: list[0]!.resource ?? null, label: list[0]!.resource ? (view.resources?.find((r) => r.key === list[0]!.resource)?.label ?? list[0]!.resource) : null, count: list.length,
      endpoints: list.filter((i) => i.kind === "endpoint").length,
      tables: list.filter((i) => i.kind === "table").length,
      other: list.filter((i) => i.kind !== "endpoint" && i.kind !== "table").length,
      sample: list.slice(0, SAMPLE).map(labelOf),
    })
  }
  return { groups, members }
}

export function planBuildPreview(view: Pick<StructureView, "items" | "plan"> & { resources?: StructureView["resources"] }, branch: PlanBuildPreview["branch"]): PlanBuildPreview {
  const { groups } = planBuildGroups(view)
  const shown = groups.slice(0, MAX_BUILD_TASKS)
  const deferred = groups.slice(MAX_BUILD_TASKS).reduce((n, g) => n + g.count, 0)
  return { missing: groups.reduce((n, g) => n + g.count, 0), groups: shown, deferred, branch, approvedRev: view.plan.approvedRev }
}

export interface BuildTaskSpec {
  idempotencyKey: string
  title: string
  objective: string
  context: string
  constraints: string[]
  successCriteria: string[]
}

/** The task of one part. Model-facing text. */
export function buildTaskSpec(group: PlanBuildGroup, items: StructureItemView[], rev: number, branchNote: string, partTitle: string): BuildTaskSpec {
  const lines = items.slice(0, BRIEF_ITEMS).map((i) => `- ${i.kind}: ${labelOf(i)}${i.summary ? ` — ${i.summary}` : ""} (key ${i.key})`) // i18n-ignore
  const more = items.length > BRIEF_ITEMS ? `\n…and ${items.length - BRIEF_ITEMS} more cards of this part; read them with the structure tool (action get, filter status draft).` : "" // i18n-ignore
  return {
    idempotencyKey: `structure-build:${group.id}:r${rev}`.slice(0, 120),
    title: partTitle.slice(0, 120),
    objective: `Build the part "${group.label ?? "other"}" of the approved backend plan: ${items.length} planned cards have no code yet.`, // i18n-ignore
    context: `${lines.join("\n")}${more}\n${branchNote}`.slice(0, 7_900), // i18n-ignore
    constraints: [
      "Build only the cards listed for this part; do not change other parts.", // i18n-ignore
      "Before you start, call the structure tool with action claim for these card keys; when done, call refresh and release.", // i18n-ignore
    ],
    successCriteria: ["After structure refresh the listed cards are working (live), not drafts."], // i18n-ignore
  }
}

export interface BuildDeps {
  /** Creates one task of the project's main chat; returns its id and whether it is new. */
  createTask(spec: BuildTaskSpec): Promise<{ taskId: string; created: boolean }>
  /** Starts a created task. */
  start(taskId: string): void
}

/** One task per part (capped), idempotent per plan revision. A part whose task cannot be made is reported, the others go on. */
export async function buildMissing(
  view: Pick<StructureView, "items" | "plan"> & { resources?: StructureView["resources"] },
  names: { branchNote: string; title: (group: PlanBuildGroup) => string },
  deps: BuildDeps,
): Promise<PlanBuildResult> {
  const rev = view.plan.approvedRev ?? view.plan.rev
  const { groups, members } = planBuildGroups(view)
  const result: PlanBuildResult = { created: 0, existing: 0, failed: 0, tasks: [] }
  for (const group of groups.slice(0, MAX_BUILD_TASKS)) {
    const spec = buildTaskSpec(group, members.get(group.id) ?? [], rev, names.branchNote, names.title(group))
    try {
      const made = await deps.createTask(spec)
      if (made.created) { result.created++; deps.start(made.taskId) } else result.existing++
      result.tasks.push({ groupId: group.id, part: group.part, taskId: made.taskId, created: made.created })
    } catch (error) {
      result.failed++
      result.tasks.push({ groupId: group.id, part: group.part, taskId: null, created: false, error: error instanceof Error ? error.message.slice(0, 200) : String(error) })
    }
  }
  return result
}
