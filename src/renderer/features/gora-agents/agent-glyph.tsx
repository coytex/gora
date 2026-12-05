import type { ComponentType } from "react"
import * as GoraIcons from "../../icons/gora"
import { AGENT_ICON_IDS, DEFAULT_AGENT_ICON } from "../../../shared/gora-agents"
import { cn } from "../../lib/utils"

type IconComponent = ComponentType<{ className?: string; size?: number | string }>
const ICONS = GoraIcons as unknown as Record<string, IconComponent | undefined>

/** The icon component for a stored icon id; an unknown or empty one falls back to the default. */
export function agentIconComponent(icon: string | null | undefined): IconComponent {
  const id = (AGENT_ICON_IDS as readonly string[]).includes(icon ?? "") ? icon! : DEFAULT_AGENT_ICON
  return ICONS[id] ?? (ICONS[DEFAULT_AGENT_ICON] as IconComponent)
}

/** An agent's mark: its icon on a quiet tile in its own colour (a thin tint, no gradient). */
export function AgentGlyph({ icon, color, className, size = 16 }: { icon: string | null | undefined; color?: string | null; className?: string; size?: number }) {
  const Icon = agentIconComponent(icon)
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-[8px] bg-fill-2 text-foreground", className)}
      style={{ width: size + 12, height: size + 12, ...(color ? { color } : {}) }}
      aria-hidden="true"
    >
      <Icon size={size} />
    </span>
  )
}
