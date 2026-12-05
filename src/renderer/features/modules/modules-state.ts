import { atom, useAtomValue, useSetAtom } from "jotai"
import { useCallback } from "react"
import { isSectionOn, type ModulesConfig } from "../../../shared/modules"
import { dashboardSectionAtom, type DashboardSection } from "../agents/atoms"

/**
 * The owner's modules and rail as the window last learned them (kept up to date by `useModulesConfigSync`).
 * null until the first answer: everything counts as on, so nothing flickers away while loading.
 */
export const modulesConfigAtom = atom<ModulesConfig | null>(null)

/** The section to show: the asked one, or chat when its module is off. */
export function guardSection(config: Pick<ModulesConfig, "modules"> | null | undefined, section: DashboardSection): DashboardSection {
  return isSectionOn(config, section) ? section : "chat"
}

/** Whether a rail section may be shown and linked to right now. */
export function useSectionOn(section: DashboardSection): boolean {
  return isSectionOn(useAtomValue(modulesConfigAtom), section)
}

/** `setSection` for jumps from other pages: a section whose module is off is not opened (returns false). */
export function useGuardedSetSection(): (section: DashboardSection) => boolean {
  const setSection = useSetAtom(dashboardSectionAtom)
  const config = useAtomValue(modulesConfigAtom)
  return useCallback((section: DashboardSection) => {
    if (!isSectionOn(config, section)) return false
    setSection(section)
    return true
  }, [config, setSection])
}
