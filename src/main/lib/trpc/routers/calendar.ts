import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { eq, asc, and, gte, lte } from "drizzle-orm"
import { router, publicProcedure } from "../index"
import { boardColumns, boardMembers, boardTasks, boards, calendarEvents } from "../../db/schema"
import { getDatabase } from "../../db"
import { calendarTaskConditions } from "../../boards/task-calendar"
import { tm } from "../../i18n"
import { moduleOn } from "../../modules/config"

type CalendarDatabase = {
  select: (...args: any[]) => any
  insert: (...args: any[]) => any
  update: (...args: any[]) => any
  delete: (...args: any[]) => any
}

function getProductionCalendarDatabase(): CalendarDatabase {
  return getDatabase()
}

// Messages are resolved when a check fails (the interface language can change at runtime).
const lazyMessage = (key: string) => () => ({ message: tm(key) })
const eventTitle = z.string().trim()
  .refine((value) => value.length >= 1, lazyMessage("srvConnection.calendar.titleRequired"))
  .refine((value) => value.length <= 500, lazyMessage("srvConnection.calendar.titleTooLong"))
const eventColor = z.string().refine((value) => /^#[0-9a-fA-F]{6}$/.test(value), lazyMessage("srvConnection.calendar.colorFormat"))
const alertMinutes = z.number().int().min(0).refine((value) => value <= 60 * 24 * 14, lazyMessage("srvConnection.calendar.alertTooEarly"))

function assertRange(startAt: number | undefined, endAt: number | null | undefined) {
  if (startAt !== undefined && !Number.isFinite(startAt)) throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvConnection.calendar.badStart") })
  if (endAt !== undefined && endAt !== null && !Number.isFinite(endAt)) throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvConnection.calendar.badEnd") })
  if (startAt !== undefined && endAt !== undefined && endAt !== null && endAt < startAt) {
    throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvConnection.calendar.endBeforeStart") })
  }
}

export function createCalendarRouter(options?: {
  getDatabase?: () => CalendarDatabase
}) {
  const database = options?.getDatabase ?? getProductionCalendarDatabase

  return router({
  eventsList: publicProcedure
    .input(
      z.object({
        from: z.number().optional(),
        to: z.number().optional(),
      }),
    )
    .query(({ input }) => {
      const db = database()
      const conditions = []

      if (input.from !== undefined) {
        conditions.push(gte(calendarEvents.startAt, new Date(input.from)))
      }
      if (input.to !== undefined) {
        conditions.push(lte(calendarEvents.startAt, new Date(input.to)))
      }

      if (conditions.length > 0) {
        return db
          .select()
          .from(calendarEvents)
          .where(and(...conditions))
          .orderBy(asc(calendarEvents.startAt))
          .all()
      }

      return db
        .select()
        .from(calendarEvents)
        .orderBy(asc(calendarEvents.startAt))
        .all()
    }),

  entriesList: publicProcedure
    .input(
      z.object({
        from: z.number().optional(),
        to: z.number().optional(),
      }),
    )
    .query(({ input }) => {
      const db = database()
      const eventConditions = []
      const taskConditions = calendarTaskConditions()

      if (input.from !== undefined) {
        const from = new Date(input.from)
        eventConditions.push(gte(calendarEvents.startAt, from))
        taskConditions.push(gte(boardTasks.dueDate, from))
      }
      if (input.to !== undefined) {
        const to = new Date(input.to)
        eventConditions.push(lte(calendarEvents.startAt, to))
        taskConditions.push(lte(boardTasks.dueDate, to))
      }

      // A module that is off adds nothing to the merge (its data stays).
      const events = !moduleOn("calendar") ? [] : db
        .select()
        .from(calendarEvents)
        .where(eventConditions.length ? and(...eventConditions) : undefined)
        .orderBy(asc(calendarEvents.startAt))
        .all()
        .map((event: typeof calendarEvents.$inferSelect) => ({
          kind: "event" as const,
          sourceId: event.id,
          ...event,
        }))

      const tasks = !moduleOn("boards") ? [] : db
        .select({
          sourceId: boardTasks.id,
          boardId: boardTasks.boardId,
          boardTitle: boards.title,
          boardColor: boards.color,
          columnId: boardTasks.columnId,
          columnTitle: boardColumns.title,
          title: boardTasks.title,
          description: boardTasks.description,
          startAt: boardTasks.dueDate,
          dueDate: boardTasks.dueDate,
          completed: boardTasks.completed,
        })
        .from(boardTasks)
        .innerJoin(boards, eq(boardTasks.boardId, boards.id))
        .innerJoin(boardColumns, eq(boardTasks.columnId, boardColumns.id))
        .leftJoin(boardMembers, eq(boardTasks.assigneeId, boardMembers.id))
        .where(and(...taskConditions))
        .orderBy(asc(boardTasks.dueDate))
        .all()
        .map((task: {
          sourceId: string
          boardId: string
          boardTitle: string
          boardColor: string | null
          columnId: string
          columnTitle: string
          title: string
          description: string | null
          startAt: Date | null
          dueDate: Date | null
          completed: number
        }) => ({
          kind: "boardTask" as const,
          ...task,
          // The conditions guarantee a due date; narrow the type for callers.
          startAt: task.startAt as Date,
          dueDate: task.dueDate as Date,
        }))

      return [...events, ...tasks].sort(
        (a, b) => a.startAt.getTime() - b.startAt.getTime(),
      )
    }),

  eventsCreate: publicProcedure
    .input(
      z.object({
        title: eventTitle,
        description: z.string().max(20_000).optional(),
        startAt: z.number(),
        endAt: z.number().optional(),
        allDay: z.boolean().optional().default(false),
        recurrence: z.string().max(500).optional(),
        color: eventColor.optional(),
        /** Notify this many minutes before the start (desktop + phone). */
        alertMinutes: alertMinutes.nullable().optional(),
      }),
    )
    .mutation(({ input }) => {
      assertRange(input.startAt, input.endAt)
      const db = database()
      return db
        .insert(calendarEvents)
        .values({
          title: input.title,
          description: input.description,
          startAt: new Date(input.startAt),
          endAt: input.endAt !== undefined ? new Date(input.endAt) : null,
          allDay: input.allDay ? 1 : 0,
          recurrence: input.recurrence,
          color: input.color,
          alertMinutes: input.alertMinutes ?? null,
        })
        .returning()
        .get()
    }),

  eventsUpdate: publicProcedure
    .input(
      z.object({
        id: z.string(),
        title: eventTitle.optional(),
        description: z.string().max(20_000).nullable().optional(),
        startAt: z.number().optional(),
        endAt: z.number().nullable().optional(),
        allDay: z.boolean().optional(),
        recurrence: z.string().max(500).nullable().optional(),
        color: eventColor.nullable().optional(),
        completed: z.boolean().optional(),
        alertMinutes: alertMinutes.nullable().optional(),
      }),
    )
    .mutation(({ input }) => {
      const db = database()
      const { id, startAt, endAt, allDay, completed, ...rest } = input
      const current = db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get() as typeof calendarEvents.$inferSelect | undefined
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvConnection.calendar.notFound") })
      assertRange(
        startAt ?? current.startAt.getTime(),
        endAt !== undefined ? endAt : current.endAt?.getTime() ?? null,
      )
      const patch: Record<string, unknown> = { updatedAt: new Date() }

      if (rest.title !== undefined) patch.title = rest.title
      if (rest.description !== undefined) patch.description = rest.description
      if (rest.recurrence !== undefined) patch.recurrence = rest.recurrence
      if (rest.color !== undefined) patch.color = rest.color
      if (rest.alertMinutes !== undefined) patch.alertMinutes = rest.alertMinutes
      if (startAt !== undefined) patch.startAt = new Date(startAt)
      if (endAt !== undefined) {
        patch.endAt = endAt === null ? null : new Date(endAt)
      }
      if (allDay !== undefined) patch.allDay = allDay ? 1 : 0
      if (completed !== undefined) patch.completed = completed ? 1 : 0

      return db
        .update(calendarEvents)
        .set(patch)
        .where(eq(calendarEvents.id, id))
        .returning()
        .get()
    }),

  eventsDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => {
      const db = database()
      db.delete(calendarEvents).where(eq(calendarEvents.id, input.id)).run()
      return { success: true }
    }),
  })
}

export const calendarRouter = createCalendarRouter()
