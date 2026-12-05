import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "../../components/ui/select"

/** Radix Select takes no empty value: the "nothing chosen" option travels under this one. */
const EMPTY = "__studio-empty"

export interface StudioSelectOption { value: string; label: string }
export interface StudioSelectGroup { label: string; options: StudioSelectOption[] }

/** The shared Select for Студия forms: flat options or groups, "" is a valid option value. */
export function StudioSelect({ value, onChange, options, groups, label, id }: {
  value: string
  onChange: (value: string) => void
  options?: StudioSelectOption[]
  groups?: StudioSelectGroup[]
  /** The accessible name. */
  label: string
  id?: string
}) {
  const item = (option: StudioSelectOption) => <SelectItem key={option.value || EMPTY} value={option.value || EMPTY}>{option.label}</SelectItem>
  return (
    <Select value={value || EMPTY} onValueChange={(next) => onChange(next === EMPTY ? "" : next)}>
      <SelectTrigger id={id} aria-label={label} className="studio-select-trigger" data-studio-select>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {groups
          ? groups.map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.options.map(item)}
            </SelectGroup>
          ))
          : options?.map(item)}
      </SelectContent>
    </Select>
  )
}
