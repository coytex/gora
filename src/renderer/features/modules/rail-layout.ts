import { effectiveRail, type ModulesConfig, type RailLayout } from "../../../shared/modules"

/** The most groups a rail may have (railLayoutSchema). */
export const MAX_RAIL_GROUPS = 8

/** Every section in the owner's order and groups, including the off and the hidden ones: what settings edits. */
export function editableGroups(config: Pick<ModulesConfig, "rail"> | null | undefined): string[][] {
  return effectiveRail({ modules: {}, rail: config?.rail ? { groups: config.rail.groups, hidden: [] } : null })
}

/** Moves a section to `index` of group `toGroup` (both as drawn now); a group left empty disappears. */
export function moveSection(groups: string[][], section: string, toGroup: number, index: number): string[][] {
  const target = groups[toGroup]
  if (!target) return groups
  const from = target.indexOf(section)
  const next = groups.map((group) => group.filter((item) => item !== section))
  // Dropping below its own old place in the same group: the removal moved everything up one.
  const at = from !== -1 && from < index ? index - 1 : index
  next[toGroup]!.splice(Math.max(0, Math.min(at, next[toGroup]!.length)), 0, section)
  return next.filter((group) => group.length > 0)
}

/** Starts a new group at `index` of group `groupIndex` (a separator before that section). */
export function addSeparator(groups: string[][], groupIndex: number, index: number): string[][] {
  const group = groups[groupIndex]
  if (!group || index <= 0 || index >= group.length || groups.length >= MAX_RAIL_GROUPS) return groups
  return [...groups.slice(0, groupIndex), group.slice(0, index), group.slice(index), ...groups.slice(groupIndex + 1)]
}

/** Removes the separator above group `groupIndex`: it joins the group before it. */
export function removeSeparator(groups: string[][], groupIndex: number): string[][] {
  if (groupIndex <= 0 || groupIndex >= groups.length) return groups
  return [...groups.slice(0, groupIndex - 1), [...groups[groupIndex - 1]!, ...groups[groupIndex]!], ...groups.slice(groupIndex + 1)]
}

export function toggleHidden(hidden: readonly string[], section: string): string[] {
  return hidden.includes(section) ? hidden.filter((item) => item !== section) : [...hidden, section]
}

export function layoutOf(groups: string[][], hidden: readonly string[]): RailLayout {
  return { groups, hidden: hidden.filter((section) => section !== "chat") }
}
