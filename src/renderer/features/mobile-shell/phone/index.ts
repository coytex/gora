/**
 * Public surface of the phone shell for the areas: navigation, registry, sheets, menu adapter, gate.
 * Import from here, never from the shell's internals.
 */
export { phoneNav, usePhoneNavState, usePhoneTop, useOpenSheetCount } from "./phone-nav"
export {
  PHONE_TABS,
  PROJECT_SEGMENTS,
  type PhoneEntry,
  type PhoneTab,
  type PhoneView,
  type ProjectSegment,
} from "./phone-model"
export {
  registerPhoneTab,
  registerPhoneSegment,
  registerPhoneScreen,
  registerPhoneSheet,
  registerPhoneProjectFrame,
  type PhoneSegmentProps,
  type PhoneScreenProps,
  type PhoneSheetProps as PhoneRegisteredSheetProps,
  type PhoneProjectFrameProps,
} from "./phone-registry"
export { openPhoneSheet } from "./phone-sheet-host"
export { PhoneSheet, PhoneSheetRow, type PhoneSheetProps } from "./phone-sheet"
export { usePhoneMenuProps, PhoneMenuChrome } from "./phone-menu"
export { usePhoneAgents } from "./use-phone-agents"
export { resolvePhoneProject } from "./legacy-bridge"
export { usePhoneShell, isPhoneShell } from "../viewport"
