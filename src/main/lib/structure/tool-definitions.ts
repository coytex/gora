/** The single definitions module of the `structure` agent tool: both transports (MCP and ACP) are built from it. */
import { z } from "zod"
import {
  extraStepInputSchema, GROUP_LIMITS, groupInputSchema, planLinkInputSchema, planNodeInputSchema, planUnitInputSchema, processInputSchema, reportItemInputSchema, reportLinkInputSchema,
  STRUCTURE_KINDS, STRUCTURE_STATUSES,
} from "../../../shared/structure"

export const STRUCTURE_TOOL_NAME = "structure"
export const STRUCTURE_ACTIONS = ["get", "propose_plan", "update_plan", "report_code_items", "refresh", "claim", "release", "describe_process", "describe_steps", "set_groups", "get_groups", "branches"] as const
export type StructureAction = (typeof STRUCTURE_ACTIONS)[number]
export type StructureRole = "orchestrator" | "task"

export const STRUCTURE_ROLE_ACTIONS: Record<StructureRole, readonly StructureAction[]> = {
  orchestrator: ["get", "propose_plan", "update_plan", "report_code_items", "refresh", "claim", "release", "describe_process", "describe_steps", "set_groups", "get_groups", "branches"],
  task: ["get", "report_code_items", "refresh", "claim", "release", "describe_process", "describe_steps", "set_groups", "get_groups", "branches"],
}

// i18n-ignore: instructions for the model
export const STRUCTURE_TOOL_DESCRIPTION =
  "The project's backend blueprint (endpoints, tables, services, queues, links between them; the tool keeps the name structure) shown to the owner in the Схема (Blueprint) tab. " + // i18n-ignore: instructions for the model
  "A node of kind service is only an OUTSIDE dependency (a third-party API or SDK); the project's own modules are not services, and its separate own backends are units (a unit field on cards, units on propose_plan). " +
  "Cards start as drafts (the plan) and become working when code that matches is found. " +
  "Actions: get (filter?: status/kind/search) the current cards; " +
  "propose_plan (nodes, links, units?) and update_plan (nodes, links, units?, remove) draft or change the planned structure, orchestrator only; with several backends declare units first (key, name, dir), then give each card its unit; " +
  "refresh reads the code (Hono and Drizzle are recognised exactly) and updates the cards; " +
  "report_code_items (items, reportedLinks) reports what you built when refresh cannot read the stack, each with file and line evidence that is checked; " +
  "claim (keys, note?) marks cards you are building as in progress, release (keys? omitted = all of yours) ends it; " +
  "describe_process (processes, removeProcesses?) groups endpoints into business processes with a plain name and one-line summary; " +
  "describe_steps (flowKey, stepNotes?, extraSteps?, removeNotes?) adds one plain sentence per step of an endpoint's flow, or extra steps with file:line evidence (or planned); " +
  "set_groups (groups: [{name, summary?, members?, patterns?}], unit?) replaces the logical grouping the owner sees: members are card keys or refs, patterns are path globs such as \"/api/p2p/*\" so endpoints added later join the group; what no group takes shows under other; get_groups returns the current groups and how many cards each holds; " +
  "branches (read only) lists the project's git checkouts: its main branch, worktrees and clones, each with its role, the owner's label and purpose, commits ahead of or behind main, uncommitted changes and whether its structure was read; get with filter.branch (a branch id from branches) shows the cards of that branch instead of main, once it was read; " +
  "every card of get carries planState (approved or proposed) and the result carries plan.approvedRev: an approved card is a target to build, a proposed one is only a draft; " +
  "get with include [\"flow\"] and flowKey returns the step ids to describe, include [\"processes\"] the process list. " +
  "Orchestrator may use every action; a task agent: get, report_code_items, refresh, claim, release, describe_process, describe_steps, set_groups, get_groups, branches. The owner approves the plan in the tab; there is no approve action."

export const structureToolShape: z.ZodRawShape = {
  action: z.enum(STRUCTURE_ACTIONS),
  nodes: z.array(planNodeInputSchema).max(200).optional(),
  links: z.array(planLinkInputSchema).max(600).optional(),
  /** The project's own services (several backends, microservices); declared before the cards that name them. */
  units: z.array(planUnitInputSchema).max(40).optional(),
  remove: z.array(z.string().max(700)).max(200).optional(),
  items: z.array(reportItemInputSchema).max(200).optional(),
  reportedLinks: z.array(reportLinkInputSchema).max(600).optional(),
  keys: z.array(z.string().max(700)).max(100).optional(),
  note: z.string().max(200).optional(),
  processes: z.array(processInputSchema).max(20).optional(),
  removeProcesses: z.array(z.string().max(60)).max(20).optional(),
  /** set_groups: the logical groups; `unit` names the service they belong to (omit in a project of one backend). */
  groups: z.array(groupInputSchema).max(GROUP_LIMITS.groups).optional(),
  unit: z.string().max(80).optional(),
  /** Endpoint key or "METHOD /path". */
  flowKey: z.string().max(700).optional(),
  stepNotes: z.array(z.object({ stepId: z.string().max(40), text: z.string().max(200) }).strict()).max(150).optional(),
  extraSteps: z.array(extraStepInputSchema).max(40).optional(),
  removeNotes: z.array(z.string().max(40)).max(150).optional(),
  /** get only. */
  include: z.array(z.enum(["flow", "processes"])).max(2).optional(),
  filter: z.object({
    status: z.array(z.enum(STRUCTURE_STATUSES)).optional(),
    kind: z.array(z.enum(STRUCTURE_KINDS)).optional(),
    search: z.string().max(100).optional(),
    unit: z.string().max(80).optional(),
    /** A branch id from the branches action; default: the main checkout. */
    branch: z.string().max(80).optional(),
  }).strict().optional(),
}
