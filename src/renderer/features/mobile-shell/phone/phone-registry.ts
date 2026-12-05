/**
 * Extension points of the phone shell. Areas never edit the shell: they register what they build, and the shell mounts it.
 * A later registration under the same key wins, so an area's component replaces the shell's placeholder.
 *
 * Registrations live in `phone/areas/<area>/register.tsx` files; `areas/index.ts` loads every one of them (import.meta.glob),
 * so adding an area adds no line to a shared file.
 */
import type { ComponentType } from "react"
import type { PhoneEntry, PhoneTab, ProjectSegment } from "./phone-model"

/** Tab roots: `registerPhoneTab("home", HomeScreen)`. Rendered under the bottom bar, no props. */
export type PhoneTabComponent = ComponentType
/** Project segments (tasks, preview, changes, project): rendered under the project header. «chat» is the legacy chat view. */
export interface PhoneSegmentProps { projectId: string; chatId: string | null; sub: string | null }
export type PhoneSegmentComponent = ComponentType<PhoneSegmentProps>
/** Pushed screens: `phoneNav.openScreen(id, params)`. `fullscreen` hides the bar (a viewer, a page); otherwise the bar stays. */
export interface PhoneScreenProps { params: Record<string, string>; entry: Extract<PhoneEntry, { kind: "screen" }> }
export interface PhoneScreenDef { component: ComponentType<PhoneScreenProps>; fullscreen?: boolean }
/** Sheets: `openPhoneSheet(id, params)`. The shell wraps the component in a PhoneSheet; `close()` dismisses it. */
export interface PhoneSheetProps { params: Record<string, unknown>; close: () => void }
export type PhoneSheetComponent = ComponentType<PhoneSheetProps>

/** The project screen's header (✕, segment row, title...). The stage renders it above the segment body. */
export interface PhoneProjectFrameProps { entry: Extract<PhoneEntry, { kind: "project" }> }
export type PhoneProjectFrameComponent = ComponentType<PhoneProjectFrameProps>

const tabs = new Map<PhoneTab, PhoneTabComponent>()
const segments = new Map<ProjectSegment, PhoneSegmentComponent>()
const screens = new Map<string, PhoneScreenDef>()
const sheets = new Map<string, PhoneSheetComponent>()
let projectFrame: PhoneProjectFrameComponent | null = null
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version += 1; for (const l of listeners) l() }

export function registerPhoneTab(tab: PhoneTab, component: PhoneTabComponent) { tabs.set(tab, component); changed() }
export function registerPhoneSegment(segment: ProjectSegment, component: PhoneSegmentComponent) { segments.set(segment, component); changed() }
export function registerPhoneScreen(id: string, def: PhoneScreenDef) { screens.set(id, def); changed() }
export function registerPhoneSheet(id: string, component: PhoneSheetComponent) { sheets.set(id, component); changed() }

export function registerPhoneProjectFrame(component: PhoneProjectFrameComponent) { projectFrame = component; changed() }

export const getPhoneProjectFrame = () => projectFrame
export const getPhoneTab = (tab: PhoneTab) => tabs.get(tab)
export const getPhoneSegment = (segment: ProjectSegment) => segments.get(segment)
export const getPhoneScreen = (id: string) => screens.get(id)
export const getPhoneSheet = (id: string) => sheets.get(id)
export const screenIsFullscreen = (id: string) => screens.get(id)?.fullscreen === true

export const subscribePhoneRegistry = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const phoneRegistryVersion = () => version
