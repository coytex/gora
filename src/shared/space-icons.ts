/**
 * The identity of a space (icon and colour) and the icons of its folders. Ids are names of Gora's own icon set
 * (renderer/icons/gora). A space picks its mark from this list; none is reused by an interface function of the Spaces screen.
 */
export const SPACE_ICON_IDS = [
  "Box", "NotebookText", "StickyNote", "BookOpen", "Bookmark", "Lightbulb", "Target", "Flag", "Flame", "Rocket", "Sprout", "Globe",
  "Map", "Home", "Users", "Wallet", "Landmark", "Calendar", "Camera", "Image", "Code", "Wrench", "Brain", "Sparkles",
] as const
export type SpaceIconId = (typeof SPACE_ICON_IDS)[number]
export const DEFAULT_SPACE_ICON: SpaceIconId = "Box"

/** Eight quiet tints for the icon of a space (no gradients). */
export const SPACE_COLORS = ["#5b8def", "#3fa796", "#6aa84f", "#c9a227", "#d9783d", "#c9566b", "#9a6fd1", "#8a8f98"] as const

/** The marks of the two spaces Gora creates itself (the owner can change them). */
const SEEDED_ICONS: Record<string, SpaceIconId> = { "diary-default": "NotebookText", "notes-default": "StickyNote" }

export function spaceIconId(space: { id: string; icon?: string | null }): SpaceIconId {
  if (space.icon && (SPACE_ICON_IDS as readonly string[]).includes(space.icon)) return space.icon as SpaceIconId
  return SEEDED_ICONS[space.id] ?? DEFAULT_SPACE_ICON
}
