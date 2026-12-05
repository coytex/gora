import { and, eq, isNotNull, isNull, or, type SQL } from "drizzle-orm"
import { boardColumns, boardMembers, boardTasks, boards } from "../db/schema"

/**
 * Which board tasks belong in the owner's calendar, Today and week ahead:
 * a task with a due date on a live board (not deleted, not archived) in a live
 * column, that is either unassigned or assigned to the owner. Tasks assigned to
 * someone else on a shared CRM board stay on the board only.
 *
 * Callers join `boards` and `boardColumns` (inner) and `boardMembers` on the
 * assignee (left join, so unassigned tasks survive the join).
 */
export function calendarTaskConditions(): SQL[] {
  return [
    isNull(boardTasks.deletedAt),
    isNull(boards.deletedAt),
    isNull(boards.archivedAt),
    isNull(boardColumns.deletedAt),
    isNotNull(boardTasks.dueDate),
    or(
      isNull(boardTasks.assigneeId),
      and(eq(boardMembers.isMe, 1), eq(boardMembers.archived, 0)),
    )!,
  ]
}
