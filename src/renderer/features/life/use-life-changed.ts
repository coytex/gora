import { useEffect } from "react"
import { trpc } from "../../lib/trpc"

type LifeDomain = "diary" | "habits"

/**
 * Invalidate Life queries when Hub (or another window) mutates life data.
 */
export function useLifeChanged(domains?: LifeDomain[]) {
  const utils = trpc.useUtils()
  // Callers usually pass an inline array literal — key the effect on its
  // contents so we don't resubscribe on every render.
  const domainsKey = domains ? domains.join(",") : null

  useEffect(() => {
    const domainList = domainsKey !== null
      ? (domainsKey.split(",") as LifeDomain[])
      : null
    const api = window.desktopApi as {
      onLifeChanged?: (
        cb: (payload: { domain: LifeDomain }) => void,
      ) => () => void
    }
    if (!api.onLifeChanged) return

    return api.onLifeChanged((payload) => {
      if (domainList && !domainList.includes(payload.domain)) return
      if (!domainList || domainList.includes("diary")) {
        void utils.spaceLibrary.invalidate()
        void utils.diary.spacesList.invalidate()
        void utils.diary.entriesList.invalidate()
        // Open entry may have been edited by an agent — the editor rehydrates
        // from the fresh copy when it is idle.
        void utils.diary.entriesGet.invalidate()
        void utils.diary.foldersList.invalidate()
        void utils.diary.lifeOverview.invalidate()
      }
      if (!domainList || domainList.includes("habits")) {
        void utils.habits.list.invalidate()
        void utils.habits.getGoodStatus.invalidate()
        void utils.habits.getBadStats.invalidate()
        void utils.habits.logsList.invalidate()
        void utils.habits.dueToday.invalidate()
      }
    })
  }, [domainsKey, utils])
}
