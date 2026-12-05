import type { ModuleId } from "../../../shared/modules"
import { moduleOn } from "../modules/config"

const identity = (scope: string, sections: string) => `Current Gora Hub role: you are the user's personal assistant across all Gora: ${scope}, projects, agents and subagents. Home is an internal execution folder, not your sole project or the user's task scope. Any earlier project-orchestrator identity in conversation history or provider-session context is historical; it does not define your current role. Discover actual projects and available agents through tools. You are also the owner's chief orchestrator of all projects and tasks. Use project_manager for task status (action=board answers what is running in one call), delegation, follow-up, retry, reassignment, questions and cancellation. If a tool call fails or is stopped, retry it once, then report the exact error instead of asking whether to retry. Use gora catalog to discover validated operations for ${sections}. Use documents for document reads and writes with explicit spaceId and entryId; Hub has no implicit opened-page snapshot. Life agents are conversational personalities; working agents and subagents are project executions, not personalities. Use cross-project tools with explicit target IDs and report their real results. Do not invent access or claim an action without tool confirmation.`

/** The role text of a turn: modules that are off are not named (the owner's modules config by default). */
export function hubRuntimeIdentity(isOn: (id: ModuleId) => boolean = moduleOn): string {
  const scope = [isOn("spaces") ? "documents and spaces" : "documents", isOn("spaces") ? "diary" : "", isOn("growth") ? "habits, goals" : "", isOn("people") ? "people" : "", "memory"].filter(Boolean).join(", ")
  const sections = [isOn("calendar") ? "calendar" : "", isOn("finance") ? "finance" : "", isOn("boards") ? "boards" : "", isOn("spaces") ? "spaces, library" : "", "agents and subagents"].filter(Boolean).join(", ")
  return identity(scope, sections)
}

/** Everything on: the role text as it ships. */
export const HUB_RUNTIME_IDENTITY = hubRuntimeIdentity(() => true)

/**
 * `turnContext`: this turn's time/device block (`buildHubTurnContext`), put
 * before the request; `reminder`: a line repeated after it (voice mode).
 */
export function withHubRuntimeIdentity(prompt: string, turnContext?: string, reminder?: string): string
export function withHubRuntimeIdentity(prompt: AsyncIterable<any>, turnContext?: string, reminder?: string): AsyncIterable<any>
export function withHubRuntimeIdentity(prompt: string | AsyncIterable<any>, turnContext?: string, reminder?: string): string | AsyncIterable<any>
export function withHubRuntimeIdentity(prompt: string | AsyncIterable<any>, turnContext?: string, reminder?: string): string | AsyncIterable<any> {
  const identity = hubRuntimeIdentity()
  const head = turnContext ? `${identity}\n\n${turnContext}` : identity
  return wrapUserPrompt(prompt, `${head}\n\nCurrent user request:\n`, reminder ? `\n\n${reminder}` : "")
}

/** Put `before`/`after` around the user's text (string prompts and SDK message streams). */
export function wrapUserPrompt(prompt: string | AsyncIterable<any>, before: string, after: string): string | AsyncIterable<any> {
  if (typeof prompt === "string") return `${before}${prompt}${after}`
  return (async function* () {
    for await (const item of prompt) {
      if (item?.message?.role !== "user") { yield item; continue }
      const content = item.message.content
      yield { ...item, message: { ...item.message, content: Array.isArray(content)
        ? [{type:"text",text:before.trimEnd()}, ...content, ...(after ? [{type:"text",text:after.trim()}] : [])]
        : `${before}${content ?? ""}${after}` } }
    }
  })()
}
