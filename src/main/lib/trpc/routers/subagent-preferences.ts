import { TRPCError } from "@trpc/server"
import { z } from "zod"
import {
  resolveSubagentSelection,
  saveSubagentDefaultsSchema,
  type SaveSubagentDefaultsInput,
  type SaveSubagentDefaultsResult,
  type SubagentCatalog,
  type SubagentDefaultPolicy,
} from "../../../../shared/subagent-selection"
import {
  profileOverridesSchema,
  type ProfileOverrides,
} from "../../../../shared/model-profiles"
import {
  routingPolicyQuerySchema,
  saveRoutingPolicySchema,
  type EffectiveRoutingPolicy,
  type ProjectRoutingOverride,
  type SubagentRoutingPolicy,
} from "../../../../shared/subagent-routing"
import {
  getEffectiveRoutingPolicy,
  readGlobalRouting,
  readProfileOverrides,
  readProjectRouting,
  saveProfileOverrides,
  saveRoutingPolicy,
  type SaveRoutingResult,
} from "../../subagents/routing-store"
import { getSqlite } from "../../db"
import { annotateCatalog } from "../../subagents/routing-policy"
import { getSubagentCatalog, type SubagentCatalogInput } from "../../subagents/catalog"
import { assertSubagentPreferencesRuntime, getSubagentDefaults, saveSubagentDefaults } from "../../subagents/preferences"
import { getSubagentProfileKey, validateSubagentCatalogSelection } from "../../subagents/selection"
import { publicProcedure } from "../index"

export interface SubagentPreferencesProcedureDependencies {
  assertRuntime(): void
  scope(): { database: object; profileKey: string }
  defaults(): SubagentDefaultPolicy | null
  save(input: SaveSubagentDefaultsInput): SaveSubagentDefaultsResult
  catalog(input?: SubagentCatalogInput): Promise<SubagentCatalog>
}

const runtimeDependencies: SubagentPreferencesProcedureDependencies = {
  assertRuntime: assertSubagentPreferencesRuntime,
  scope: () => ({ database: getSqlite(), profileKey: getSubagentProfileKey() }),
  defaults: getSubagentDefaults,
  save: saveSubagentDefaults,
  catalog: getSubagentCatalog,
}

/** Spread these procedures into the existing subagents router; no parallel router. */
export function createSubagentPreferencesProcedures(deps: SubagentPreferencesProcedureDependencies = runtimeDependencies) {
  return {
    defaults: publicProcedure.query(() => {
      deps.assertRuntime()
      return deps.defaults()
    }),
    // `policy`: every engine and model also carries the owner's routing rules (`state: "forbidden"`, `policy: "forbidden: why"`) for the pickers to mark.
    catalog: publicProcedure.input(z.object({ provider: z.string().min(1).max(200).optional(), policy: z.boolean().optional(), projectId: z.string().min(1).max(200).optional() }).optional())
      .query(async ({ input }) => {
        deps.assertRuntime()
        const catalog = await deps.catalog(input?.provider ? { provider: input.provider } : undefined)
        if (!input?.policy) return catalog
        return annotateCatalog(catalog, getEffectiveRoutingPolicy(input.projectId ?? null), readProfileOverrides())
      }),
    saveDefaults: publicProcedure.input(saveSubagentDefaultsSchema).mutation(async ({ input, ctx }): Promise<SaveSubagentDefaultsResult> => {
      if (ctx.identity.kind === "internal") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner's Settings action may change subagent defaults." })
      deps.assertRuntime()
      const scope = deps.scope()
      if (input.profileKey !== undefined && input.profileKey !== scope.profileKey) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The preference belongs to a different execution profile. Reload the current Settings." })
      }
      const current = deps.defaults()
      if ((current?.revision ?? 0) !== input.expectedRevision) return { ok: false, reason: "conflict", current }
      const selected = resolveSubagentSelection({ explicit: { provider: input.provider, model: input.model } })
      const catalog = await deps.catalog({ provider: input.provider })
      deps.assertRuntime()
      const after = deps.scope()
      if (scope.database !== after.database || scope.profileKey !== after.profileKey) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Execution profile changed during model discovery. Save from the current Settings." })
      }
      validateSubagentCatalogSelection(selected, catalog.providers.find(entry => entry.id === selected.provider))
      // Preserve null's explicit provider-default meaning rather than saving a discovered ID.
      return deps.save(input)
    }),
  }
}

export interface RoutingPolicyView {
  global: SubagentRoutingPolicy
  /** The project's override (null: none stored); present when a project was asked for. */
  project: ProjectRoutingOverride | null
  /** What the gate applies for that project: the global policy with the override merged in. */
  effective: EffectiveRoutingPolicy
  profiles: ProfileOverrides
}

/**
 * The owner's subagent routing policy (allow / forbid / priorities / ceiling), global and per project, and the profile overrides.
 * Only the owner's Settings actions change them: an agent's internal identity is refused.
 */
export function createRoutingPolicyProcedures(deps: { assertRuntime(): void } = { assertRuntime: assertSubagentPreferencesRuntime }) {
  const owner = (kind: string) => {
    if (kind === "internal") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner's Settings action may change the routing policy." })
  }
  return {
    routingPolicy: publicProcedure.input(routingPolicyQuerySchema).query(({ input }): RoutingPolicyView => {
      deps.assertRuntime()
      const projectId = input?.projectId
      return {
        global: readGlobalRouting(),
        project: projectId ? readProjectRouting(projectId) : null,
        effective: getEffectiveRoutingPolicy(projectId ?? null),
        profiles: readProfileOverrides() ?? { revision: 0, overrides: [] },
      }
    }),
    saveRoutingPolicy: publicProcedure.input(saveRoutingPolicySchema).mutation(({ input, ctx }): SaveRoutingResult => {
      owner(ctx.identity.kind)
      deps.assertRuntime()
      return saveRoutingPolicy(input)
    }),
    saveProfileOverrides: publicProcedure.input(profileOverridesSchema).mutation(({ input, ctx }) => {
      owner(ctx.identity.kind)
      deps.assertRuntime()
      return saveProfileOverrides({ expectedRevision: input.revision, overrides: input.overrides })
    }),
  }
}

export const subagentPreferencesProcedures = { ...createSubagentPreferencesProcedures(), ...createRoutingPolicyProcedures() }
