/**
 * Data layer of the Growth page: the `goals.growth` query, the habit
 * mutations (optimistic today-toggle, create-and-link, move, pause, archive,
 * delete with undo) and one invalidation set for all of them.
 *
 * `goals.growth` / `goals.linkHabit` are reached through the narrow typed
 * accessors below so the query can run its payload through `normalizeGrowth`
 * (defensive against older servers that lack the newer habit fields).
 */
import { useCallback, useMemo, useRef } from "react"
import { toast } from "sonner"
import { translate } from "../../../lib/i18n"
import { trpc, trpcClient } from "../../../lib/trpc"
import { useDeferredDelete } from "../life-actions"
import { isLastDueHabitJustChecked } from "../today/today-helpers"
import { allHabits, applyGrowthToggle, normalizeGrowth } from "./growth-helpers"
import type { GrowthData } from "./growth-types"

export type GrowthInput = { today: string; startMs: number; endMs: number }

type QueryOpts = { staleTime?: number; refetchOnWindowFocus?: boolean; select?: (raw: unknown) => GrowthData }
type GrowthQueryResult = { data: GrowthData | undefined; isLoading: boolean; isError: boolean; error: { message?: string } | null; refetch: () => unknown }
type GrowthProcedure = { useQuery: (input: GrowthInput, opts?: QueryOpts) => GrowthQueryResult }
type GrowthUtils = {
  cancel: (input?: GrowthInput) => Promise<unknown>
  getData: (input: GrowthInput) => unknown
  setData: (input: GrowthInput, data: unknown) => void
  invalidate: () => Promise<unknown>
}
type LinkHabitInput = { habitId: string; goalId: string | null }
type MutationOpts<TInput> = { onSuccess?: (data: unknown, vars: TInput) => void; onError?: (err: { message: string }, vars: TInput) => void }
type LinkHabitProcedure = {
  useMutation: (opts?: MutationOpts<LinkHabitInput>) => { mutate: (input: LinkHabitInput, opts?: MutationOpts<LinkHabitInput>) => void; mutateAsync: (input: LinkHabitInput) => Promise<unknown>; isPending: boolean }
}

function growthProcedure(): GrowthProcedure {
  return (trpc.goals as unknown as { growth: GrowthProcedure }).growth
}
function linkHabitProcedure(): LinkHabitProcedure {
  return (trpc.goals as unknown as { linkHabit: LinkHabitProcedure }).linkHabit
}
function growthUtils(utils: ReturnType<typeof trpc.useUtils>): GrowthUtils | null {
  return (utils.goals as unknown as { growth?: GrowthUtils }).growth ?? null
}

export function useGrowthQuery(input: GrowthInput) {
  return growthProcedure().useQuery(input, { staleTime: 15_000, refetchOnWindowFocus: true, select: normalizeGrowth })
}

/** Everything that changes goals or habits refreshes the same set of queries. */
export function useGrowthInvalidate() {
  const utils = trpc.useUtils()
  return useCallback(() => {
    void growthUtils(utils)?.invalidate()
    void utils.goals.list.invalidate()
    void utils.goals.get.invalidate()
    void utils.diary.todayOverview.invalidate()
    void utils.habits.invalidate()
  }, [utils])
}

const fail = (fallbackKey: string) => (err: { message?: string }) => toast.error(err.message || translate(fallbackKey))

export function useGrowthMutations(input: GrowthInput, opts: { onAllDone: () => void }) {
  const utils = trpc.useUtils()
  const invalidate = useGrowthInvalidate()
  const celebratedRef = useRef<string | null>(null)
  const onAllDoneRef = useRef(opts.onAllDone)
  onAllDoneRef.current = opts.onAllDone

  const logToggle = trpc.habits.logToggle.useMutation({
    onMutate: async ({ habitId }) => {
      const cache = growthUtils(utils)
      if (!cache) return { previous: undefined }
      await cache.cancel(input)
      const raw = cache.getData(input)
      const previous = raw ? normalizeGrowth(raw) : undefined
      if (previous) {
        const celebrate = isLastDueHabitJustChecked(allHabits(previous), habitId) && celebratedRef.current !== input.today
        cache.setData(input, applyGrowthToggle(previous, habitId))
        if (celebrate) {
          celebratedRef.current = input.today
          onAllDoneRef.current()
        }
      }
      return { previous }
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) growthUtils(utils)?.setData(input, ctx.previous)
      toast.error(err.message || translate("goals.useGrowth.checkFailed"))
    },
    onSettled: invalidate,
  })

  const linkHabit = linkHabitProcedure().useMutation({ onSuccess: invalidate, onError: fail("goals.useGrowth.moveFailed") })
  const create = trpc.habits.create.useMutation({ onError: fail("goals.useGrowth.addFailed") })
  const update = trpc.habits.update.useMutation({ onSuccess: invalidate, onError: fail("goals.useGrowth.saveFailed") })
  const setPaused = trpc.habits.setPaused.useMutation({
    onSuccess: (_d, v) => { invalidate(); toast(v.paused ? translate("goals.useGrowth.paused") : translate("goals.useGrowth.resumed"), { duration: 1800 }) },
    onError: fail("goals.useGrowth.updateFailed"),
  })
  const archive = trpc.habits.archive.useMutation({
    onSuccess: () => { invalidate(); toast(translate("goals.useGrowth.archived"), { duration: 1800 }) },
    onError: fail("goals.useGrowth.archiveFailed"),
  })
  const reorder = trpc.habits.reorder.useMutation({ onSuccess: invalidate, onError: fail("goals.useGrowth.reorderFailed") })
  const { hiddenIds, remove } = useDeferredDelete("habits")

  /** Create a habit and, when a goal is given, link it there. */
  const createHabit = useCallback(
    async (name: string, goalId: string | null) => {
      const created = (await create.mutateAsync({ name, type: "good", frequency: "daily" })) as { id?: string } | undefined
      if (goalId && created?.id) await linkHabit.mutateAsync({ habitId: created.id, goalId })
      invalidate()
    },
    [create, linkHabit, invalidate],
  )

  const removeHabit = useCallback(
    (habit: { id: string; name: string }) =>
      remove({
        id: habit.id,
        label: translate("goals.useGrowth.deleteLabel", { name: habit.name }),
        description: translate("goals.useGrowth.deleteDescription"),
        run: () => trpcClient.habits.delete.mutate({ id: habit.id }).then(() => undefined),
        onDone: invalidate,
      }),
    [remove, invalidate],
  )

  return useMemo(
    () => ({
      invalidate,
      toggle: (habitId: string) => logToggle.mutate({ habitId, date: input.today }),
      createHabit,
      creating: create.isPending || linkHabit.isPending,
      update,
      setPaused,
      archive,
      reorder,
      linkHabit,
      removeHabit,
      hiddenIds,
    }),
    [invalidate, logToggle, input.today, createHabit, create.isPending, linkHabit, update, setPaused, archive, reorder, removeHabit, hiddenIds],
  )
}

export type GrowthMutations = ReturnType<typeof useGrowthMutations>
