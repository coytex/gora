import type { ReactNode } from "react"
import { Check } from "../../../../../icons/gora"
import { PhoneSheetRow } from "../../index"

/** One 52px row of an action sheet. `keep` leaves the sheet open after the tap (a toggle). */
export interface SheetAction {
  key: string
  label: string
  icon?: ReactNode
  onSelect: () => void
  danger?: boolean
  selected?: boolean
  disabled?: boolean
  keep?: boolean
  trailing?: ReactNode
}
export interface SheetGroup { key: string; heading?: string; actions: SheetAction[] }

/**
 * The rows of a menu rendered as a sheet body (the PhoneSheet itself is mounted by the workspace, so switching between the row
 * menu, the details and the other sheets never closes and re-opens a sheet: one sheet owns one history entry).
 * The action runs FIRST, then the sheet closes: a navigation made by the action replaces the sheet's history entry.
 */
export function PhoneActionList({ groups, onDone }: { groups: SheetGroup[]; onDone: () => void }) {
  return (
    <div className="gora-pf-actions">
      {groups.filter((g) => g.actions.length > 0).map((group, index) => (
        <div key={group.key} className="gora-pf-group" role="group" aria-label={group.heading} data-first={index === 0 || undefined}>
          {group.heading && <p className="gora-pf-heading">{group.heading}</p>}
          {group.actions.map((action) => (
            <PhoneSheetRow key={action.key} icon={action.icon} danger={action.danger} selected={action.selected} disabled={action.disabled}
              trailing={action.trailing ?? (action.selected ? <Check size={18} /> : undefined)}
              onClick={() => { action.onSelect(); if (!action.keep) onDone() }}>{action.label}</PhoneSheetRow>
          ))}
        </div>
      ))}
    </div>
  )
}
