/** English strings of the phone area «project». */
import type { Messages } from "../../index"
import type { phoneProject as ru } from "../ru/phoneProject"

export const phoneProject: Messages<typeof ru> = {
  title: "Project",
  loading: "Loading",
  mainChat: "Main chat",
  working: "{n} working",
  waiting: "{n} waiting for you",
  branch: "branch {name}",
  more: "More",
  back: "Back",
  noChat: "This project has no open chat yet.",
  openChat: "Open chat",
  noWorktree: "This chat has no working copy: nothing to show here.",
  sessions: "{n} sessions",
  settings: "Project settings",
  group: { work: "Work", about: "About the project", manage: "Manage" },
  sub: {
    files: "Project files",
    terminal: "Terminal",
    tasks: "Background tasks",
    automations: "Automations",
    goal: "Goal",
    plan: "Plan",
    structure: "Structure",
    results: "Results",
    verify: "Checks",
    details: "Details",
  },
  preview: { ask: "Ask the agent to change…" },
  tasks: {
    wait: "Waiting for you",
    work: "Working",
    idle: "Done",
    answer: "Answer",
    more: "{n} more",
    empty: "No agent tasks yet.",
    new: "New task for an agent",
  },
}
