import { atom } from "jotai"
import type { AutomationForm } from "./automations-model"

/** The sheet that is open: a new automation (maybe prefilled from a template) or an existing one. */
export type AutomationSheetState = { form: AutomationForm } | null
export const automationSheetAtom = atom<AutomationSheetState>(null)

/** «Автоматизации» opened for one project (from the project's quick settings): the list shows only that project's. */
export const automationsProjectFilterAtom = atom<string | null>(null)
