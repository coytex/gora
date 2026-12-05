/**
 * All goal mutations in one place: invalidation (goals.list, goals.get,
 * diary.todayOverview), error toasts, delete-with-undo and the
 * «completedNow» celebration hook.
 */
import { useCallback } from "react"
import { toast } from "sonner"
import { translate } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { deleteWithUndo } from "../../../components/ui/undo-toast"
import type { GoalMutationResult, GoalSummary } from "./goal-types"

type Celebrate = (goal: GoalSummary, opts: { markDone: () => void }) => void

const errorToast = (err: { message?: string }, fallbackKey: string) => {
  toast.error(err.message || translate(fallbackKey))
}

export function useGoalMutations(celebrate: Celebrate, opts: { alsoInvalidate?: () => void } = {}) {
  const utils = trpc.useUtils()
  const also = opts.alsoInvalidate

  const invalidate = useCallback(() => {
    void utils.goals.list.invalidate()
    void utils.goals.get.invalidate()
    void utils.diary.todayOverview.invalidate()
    also?.()
  }, [utils, also])

  const update = trpc.goals.update.useMutation({
    onSuccess: (res) => { invalidate(); afterResult(res) },
    onError: (e) => errorToast(e, "goals.mutations.saveFailed"),
  })
  const create = trpc.goals.create.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.createFailed"),
  })
  const del = trpc.goals.delete.useMutation({ onSuccess: invalidate })
  const restore = trpc.goals.restore.useMutation({ onSuccess: invalidate })
  const reorder = trpc.goals.reorder.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.reorderFailed"),
  })
  const milestoneAdd = trpc.goals.milestoneAdd.useMutation({
    onSuccess: (res) => { invalidate(); afterResult(res) },
    onError: (e) => errorToast(e, "goals.mutations.stepAddFailed"),
  })
  const milestoneUpdate = trpc.goals.milestoneUpdate.useMutation({
    onSuccess: (res) => { invalidate(); afterResult(res) },
    onError: (e) => errorToast(e, "goals.mutations.stepUpdateFailed"),
  })
  const milestoneDelete = trpc.goals.milestoneDelete.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.stepDeleteFailed"),
  })
  const milestoneReorder = trpc.goals.milestoneReorder.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.stepReorderFailed"),
  })
  const link = trpc.goals.link.useMutation({
    onSuccess: (res) => { invalidate(); afterResult(res) },
    onError: (e) => errorToast(e, "goals.mutations.linkFailed"),
  })
  const unlink = trpc.goals.unlink.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.unlinkFailed"),
  })
  const noteAdd = trpc.goals.noteAdd.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.noteSaveFailed"),
  })
  const noteDelete = trpc.goals.noteDelete.useMutation({
    onSuccess: invalidate,
    onError: (e) => errorToast(e, "goals.mutations.noteDeleteFailed"),
  })

  function afterResult(res: GoalMutationResult) {
    if (!res?.completedNow) return
    celebrate(res.goal, {
      markDone: () => update.mutate({ id: res.goal.id, status: "done" }),
    })
  }

  const setStatus = useCallback(
    (goal: GoalSummary, status: "active" | "paused" | "done" | "cancelled") => {
      update.mutate(
        { id: goal.id, status },
        {
          onSuccess: (res) => {
            if (status === "done" && !res.completedNow) {
              // Already at 100% — the server doesn't flag it twice, celebrate anyway.
              celebrate(res.goal, { markDone: () => {} })
            } else if (status === "paused") toast(translate("goals.mutations.paused"), { duration: 1800 })
            else if (status === "active" && goal.status !== "active") toast(translate("goals.mutations.resumed"), { duration: 1800 })
          },
        },
      )
    },
    [update, celebrate],
  )

  const remove = useCallback(
    (goal: GoalSummary) =>
      deleteWithUndo({
        label: translate("goals.mutations.deleteLabel", { title: goal.title }),
        run: () => del.mutateAsync({ id: goal.id }).then(() => undefined),
        undo: () => restore.mutateAsync({ id: goal.id }).then(() => undefined),
        onUndone: invalidate,
      }),
    [del, restore, invalidate],
  )

  const busy =
    update.isPending || create.isPending || del.isPending || restore.isPending || reorder.isPending

  return {
    invalidate,
    update,
    create,
    reorder,
    milestoneAdd,
    milestoneUpdate,
    milestoneDelete,
    milestoneReorder,
    link,
    unlink,
    noteAdd,
    noteDelete,
    setStatus,
    remove,
    busy,
  }
}

export type GoalMutations = ReturnType<typeof useGoalMutations>
