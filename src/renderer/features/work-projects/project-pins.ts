/**
 * Pinned projects, read from the runtime (`projects.pinned`, kept in its key/value store) so they follow the owner
 * across devices. A change shows at once and is rolled back if the runtime refuses it.
 */
import { useCallback } from "react"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"

const NONE: readonly string[] = []

export interface ProjectPins {
  /** Pinned project ids in pin order. */
  ids: readonly string[]
  setPinned: (projectId: string, pinned: boolean) => void
}

export function useProjectPins(): ProjectPins {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.projects.pinned.useQuery(undefined, { staleTime: 30_000, retry: false })
  const mutation = trpc.projects.setPinned.useMutation({
    onMutate: async ({ id, pinned }) => {
      await utils.projects.pinned.cancel()
      const previous = utils.projects.pinned.getData()
      utils.projects.pinned.setData(undefined, (old) => {
        const rest = (old?.ids ?? []).filter((item) => item !== id)
        if (!pinned) return { ids: rest }
        return { ids: old?.ids.includes(id) ? old.ids : [...rest, id] }
      })
      return { previous }
    },
    onError: (_error, _input, context) => {
      utils.projects.pinned.setData(undefined, context?.previous)
      toast.error(t("shell.mainSidebar.pinFailed"))
    },
    onSuccess: (data) => { utils.projects.pinned.setData(undefined, data) },
  })
  const { mutate } = mutation
  const setPinned = useCallback((projectId: string, pinned: boolean) => mutate({ id: projectId, pinned }), [mutate])
  return { ids: query.data?.ids ?? NONE, setPinned }
}
