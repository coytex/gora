import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as memoryGraph from "../../life/memory-graph"
import { tm } from "../../i18n"

const kindSchema = z.enum([
  "fact",
  "person",
  "project",
  "concept",
  "memory",
  "note",
  "task",
  "entity",
  "source",
])

const relationSchema = z.enum([
  "related",
  "depends_on",
  "part_of",
  "contradicts",
  "supports",
  "mentions",
  "derived_from",
  "same_as",
  "parent_of",
  "child_of",
])

export const memoryRouter = router({
  list: publicProcedure
    .input(
      z
        .object({
          kind: z.string().optional(),
          modeId: z.string().nullable().optional(),
          limit: z.number().optional(),
        })
        .optional(),
    )
    .query(({ input }) => memoryGraph.listNodes(input)),

  /** Nodes + edges for the visual graph canvas */
  graph: publicProcedure
    .input(
      z
        .object({
          kind: z.string().optional(),
          limit: z.number().optional(),
        })
        .optional(),
    )
    .query(({ input }) => memoryGraph.listGraph(input)),

  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ input }) => memoryGraph.getNode(input.id)),

  upsert: publicProcedure
    .input(
      z.object({
        id: z.string().optional(),
        modeId: z.string().nullable().optional(),
        kind: kindSchema.or(z.string()).optional(),
        title: z.string().trim()
          .refine((value) => value.length >= 1, () => ({ message: tm("srvConnection.memory.titleRequired") }))
          .refine((value) => value.length <= 500, () => ({ message: tm("srvConnection.memory.titleTooLong") })),
        content: z.string().optional(),
        summary: z.string().nullable().optional(),
        tags: z.array(z.string()).optional(),
        meta: z.record(z.string(), z.unknown()).optional(),
        importance: z.number().int().min(0).max(5).optional(),
      }),
    )
    .mutation(({ input }) => memoryGraph.upsertNode(input)),

  search: publicProcedure
    .input(
      z.object({
        query: z.string(),
        kind: z.string().optional(),
        modeId: z.string().nullable().optional(),
        limit: z.number().optional(),
      }),
    )
    .query(({ input }) => memoryGraph.searchNodes(input)),

  link: publicProcedure
    .input(
      z.object({
        fromNodeId: z.string(),
        toNodeId: z.string(),
        relation: relationSchema.or(z.string()).optional(),
        weight: z.number().nullable().optional(),
        note: z.string().nullable().optional(),
      }),
    )
    .mutation(({ input }) => memoryGraph.link(input)),

  linkMany: publicProcedure
    .input(
      z.object({
        edges: z.array(
          z.object({
            fromNodeId: z.string(),
            toNodeId: z.string(),
            relation: relationSchema.or(z.string()).optional(),
            weight: z.number().nullable().optional(),
            note: z.string().nullable().optional(),
          }),
        ),
      }),
    )
    .mutation(({ input }) => memoryGraph.linkMany(input.edges)),

  neighborhood: publicProcedure
    .input(
      z.object({
        nodeId: z.string(),
        depth: z.number().optional(),
        limit: z.number().optional(),
      }),
    )
    .query(({ input }) => memoryGraph.neighborhood(input)),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => memoryGraph.deleteNode(input.id)),

  deleteEdge: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => memoryGraph.deleteEdge(input.id)),
})
