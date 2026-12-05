/**
 * The owner's routing rules as a short block for the system prompt of an
 * agent that delegates (Task children, project tasks): what it may not use,
 * what is preferred, the ceiling. Empty when the owner set nothing, so an
 * unconfigured profile prompt is unchanged. Cached by the policy revision.
 */
import { describeRoutingPolicy, isPolicyActive } from "../../../shared/subagent-routing"
import { getEffectiveRoutingPolicy, projectIdOfChat } from "./routing-store"

const cache = new Map<string, string>()

/** The block for a project (null: the global policy only), as lines; "" when nothing is set. */
export function routingGuideForProject(projectId: string | null): string {
  try {
    const policy = getEffectiveRoutingPolicy(projectId)
    if (!isPolicyActive(policy)) return ""
    const key = `${projectId ?? ""}|${policy.revisionKey}`
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    // i18n-ignore: instructions for the model
    const text = [
      `# Owner routing rules for engines (revision ${policy.revisionKey})`,
      ...describeRoutingPolicy(policy).map((line) => `- ${line}`),
      "These rules are enforced by Gora: a Task or project task that breaks them is refused, and an unnamed engine is chosen inside them. " +
        "Pass taskKind (implement, review, bulk, ...) on Task and project_tasks create so the choice fits the work; subagent_recommend {taskKind} shows the best allowed engines with reasons.",
    ].join("\n")
    if (cache.size > 50) cache.clear()
    cache.set(key, text)
    return text
  } catch {
    return ""
  }
}

/** The block, with its leading blank line, for the chat's project; "" when there is none. */
export function routingGuideForChat(chatId: string | null | undefined): string {
  const block = routingGuideForProject(projectIdOfChat(chatId))
  return block ? `\n\n${block}` : ""
}
