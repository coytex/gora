import type { ComponentType } from "react"
import * as GoraIcons from "../../icons/gora"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { Folder, FolderOpen } from "../../icons/gora"
import { SPACE_COLORS, SPACE_ICON_IDS, spaceIconId } from "../../../shared/space-icons"

type IconComponent = ComponentType<{ className?: string; size?: number | string }>
const ICONS = GoraIcons as unknown as Record<string, IconComponent | undefined>

export function spaceIconComponent(space: { id: string; icon?: string | null }): IconComponent {
  return ICONS[spaceIconId(space)] ?? (ICONS.Box as IconComponent)
}

/** A space's mark: its icon on a quiet tile in its own colour (no gradient). */
export function SpaceGlyph({ space, size = 14, className }: { space: { id: string; icon?: string | null; color?: string | null }; size?: number; className?: string }) {
  const Icon = spaceIconComponent(space)
  return <span className={cn("inline-flex shrink-0 items-center justify-center rounded-[6px] bg-fill-2", className)}
    style={{ width: size + 6, height: size + 6, color: space.color || undefined }} aria-hidden="true"><Icon size={size} /></span>
}

/** Icon and colour pickers of a space (the same tiles the Агенты page uses). */
export function SpaceIdentityPicker({ icon, color, onIcon, onColor, hideColors, onClear }: { icon: string | null; color: string | null; onIcon: (id: string) => void; onColor: (color: string | null) => void; hideColors?: boolean; onClear?: () => void }) {
  const t = useT()
  return <div className="space-y-2">
    <div role="radiogroup" aria-label={t("notesSpaces.identity.icon")} className="grid grid-cols-8 gap-1">
      {SPACE_ICON_IDS.map(id => {
        const Icon = ICONS[id] ?? (ICONS.Box as IconComponent)
        const on = (icon ?? (onClear ? "" : "Box")) === id
        return <button key={id} type="button" role="radio" aria-checked={on} aria-label={id} title={id} onClick={() => onIcon(id)} style={on && color ? { color } : undefined}
          className={cn("flex aspect-square w-full max-w-8 items-center justify-center rounded-[8px] transition-colors", on ? "bg-fill-3 text-foreground" : "text-ink-secondary hover:bg-fill-1 hover:text-foreground")}><Icon size={16} /></button>
      })}
    </div>
    {onClear && icon && <button type="button" className="text-meta text-muted-foreground underline" onClick={onClear}>{t("notesSpaces.identity.noIcon")}</button>}
    {!hideColors && <div role="radiogroup" aria-label={t("notesSpaces.identity.color")} className="flex flex-wrap items-center gap-2">
      <button type="button" role="radio" aria-checked={!color} aria-label={t("notesSpaces.identity.noColor")} title={t("notesSpaces.identity.noColor")} onClick={() => onColor(null)}
        className={cn("size-5 rounded-full border border-border bg-fill-2", !color && "ring-2 ring-foreground/40 ring-offset-1 ring-offset-background")} />
      {SPACE_COLORS.map(value => <button key={value} type="button" role="radio" aria-checked={color === value} aria-label={value} onClick={() => onColor(value)} style={{ backgroundColor: value }}
        className={cn("size-5 rounded-full", color === value && "ring-2 ring-foreground/40 ring-offset-1 ring-offset-background")} />)}
    </div>}
  </div>
}

/** The mark of a folder in the tree: the icon the owner set (an id of the icon set, or the character stored with older folders), else a folder. */
export function FolderMark({ icon, open, size = 16 }: { icon?: string | null; open?: boolean; size?: number }) {
  const known = icon && (SPACE_ICON_IDS as readonly string[]).includes(icon) ? ICONS[icon] : undefined
  if (known) { const Icon = known; return <Icon size={size} /> }
  // Folders created before the picker carry a single character as their icon; it is the owner's mark, shown as it is.
  if (icon && [...icon].length <= 2 && !/^[\w-]+$/.test(icon)) return <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center leading-none" style={{ width: size, height: size, fontSize: size - 3 }}>{icon}</span>
  return open ? <FolderOpen size={size} strokeWidth={1.65} /> : <Folder size={size} strokeWidth={1.65} />
}
