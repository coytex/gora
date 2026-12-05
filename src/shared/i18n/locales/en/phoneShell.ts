/** English strings of the phone shell. */
import type { Messages } from "../../index"
import type { phoneShell as ru } from "../ru/phoneShell"

export const phoneShell: Messages<typeof ru> = {
  tabs: { label: "Sections", home: "Home", chats: "Chats", spaces: "Spaces", services: "Services" },
  close: "Close",
  back: "Back",
  sheetLabel: "Panel",
  hubChat: "Gora",
  missing: "The \"{what}\" screen is not ready yet",
  segmentSoon: "This part of the project arrives in the next update",
  pill: { working: "Agents working", waiting: "Waiting for you" },
  agentsSheet: { empty: "No agent is working right now", waiting: "Waiting for you", running: "Working" },
  project: {
    close: "Close project",
    segments: "Project sections",
    segment: { chat: "Chat", tasks: "Tasks", preview: "Preview", changes: "Changes", project: "Project" },
  },
}
