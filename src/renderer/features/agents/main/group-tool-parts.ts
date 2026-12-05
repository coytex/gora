import { isHiddenToolPart } from "../ui/agent-tool-utils"

// Exploring tools - these get grouped when 3+ consecutive
export const EXPLORING_TOOLS = new Set([
  "tool-Read",
  "tool-Grep",
  "tool-Glob",
  "tool-WebSearch",
  "tool-WebFetch",
  "tool-ToolSearch",
  "tool-Skill",
])

// Task management tools - these get grouped when consecutive
export const TASK_TOOLS = new Set([
  "tool-TaskCreate",
  "tool-TaskUpdate",
  "tool-TaskGet",
  "tool-TaskList",
])

// Group consecutive exploring tools into exploring-group
export function groupExploringTools(parts: any[], nestedToolIds: Set<string>): any[] {
  const result: any[] = []
  let currentGroup: any[] = []

  for (const part of parts) {
    // A hidden step (an approval review) sits between two reads without ending the run of them.
    if (isHiddenToolPart(part)) continue
    const isNested = part.toolCallId && nestedToolIds.has(part.toolCallId)

    if (EXPLORING_TOOLS.has(part.type) && !isNested) {
      currentGroup.push(part)
    } else {
      if (currentGroup.length >= 2) {
        result.push({ type: "exploring-group", parts: currentGroup })
      } else {
        result.push(...currentGroup)
      }
      currentGroup = []
      result.push(part)
    }
  }
  if (currentGroup.length >= 2) {
    result.push({ type: "exploring-group", parts: currentGroup })
  } else {
    result.push(...currentGroup)
  }
  return result
}

// Group consecutive task tools into task-group
export function groupTaskTools(parts: any[], nestedToolIds: Set<string>): any[] {
  const result: any[] = []
  let currentGroup: any[] = []

  for (const part of parts) {
    if (isHiddenToolPart(part)) continue
    const isNested = part.toolCallId && nestedToolIds.has(part.toolCallId)

    if (TASK_TOOLS.has(part.type) && !isNested) {
      currentGroup.push(part)
    } else {
      if (currentGroup.length >= 1) {
        result.push({ type: "task-group", parts: currentGroup })
      }
      currentGroup = []
      result.push(part)
    }
  }
  if (currentGroup.length >= 1) {
    result.push({ type: "task-group", parts: currentGroup })
  }
  return result
}

