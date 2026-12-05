import { z } from "zod"
import type { CapabilityToolContext } from "../runtime-capability-tools/service"
import type { PrivateExecutionService } from "./service"

export const privateTaskToolInputSchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(200),
    providerId: z.enum(["claude-code", "codex"]),
    modelId: z.string().trim().min(1).max(500),
    instruction: z.string().trim().min(1).max(12000),
    durationMs: z
      .number()
      .int()
      .min(1000)
      .max(30 * 60 * 1000)
      .default(10 * 60 * 1000),
  })
  .strict()
export const privateTaskToolDefinition = {
  description:
    "Start one dedicated private file task using an exact available and canary-attested provider/model. The owner sees the request in the vault UI and selects exact file versions with native approval. This waits through owner approval and provider execution so the real parent remains active. Returns state only; private file bytes and final owner output never return to this ordinary conversation. No provider fallback. Revocation cannot erase copies already delivered to a provider.",
  schema: privateTaskToolInputSchema,
}
let configured: (() => PrivateExecutionService | undefined) | undefined
export function configurePrivateExecutionTools(
  getService: () => PrivateExecutionService | undefined,
) {
  configured = getService
}
/** Root's common Claude/ACP managed-tool factories call this after capturing
 * their actual parent context. There is no model-supplied parent/run identity. */
export async function executePrivateTaskTool(
  raw: unknown,
  context: CapabilityToolContext,
) {
  const service = configured?.()
  if (!service)
    return { available: false, reason: "PRIVATE_EXECUTION_UNAVAILABLE" }
  const input = privateTaskToolInputSchema.parse(raw)
  // The owner's routing policy covers this path too: an engine it forbids (or a tier above the ceiling) is refused, never replaced.
  const refused = await routingRefusal(input.providerId, input.modelId, context.parent?.chatId)
  if (refused) return { available: false, reason: "ROUTING_POLICY", message: refused }
  return service.startFromAgent(input, {
    ...context,
    parent: { ...context.parent },
  })
}

async function routingRefusal(provider: string, model: string, chatId: string | undefined): Promise<string | null> {
  try {
    const [{ getEffectiveRoutingPolicy, projectIdOfChat, readProfileOverrides }, { checkPolicy }, { resolveProfile }] = await Promise.all([
      import("../subagents/routing-store"), import("../subagents/routing-policy"), import("../../../shared/model-profiles"),
    ])
    const policy = getEffectiveRoutingPolicy(projectIdOfChat(chatId))
    const gate = checkPolicy(policy, provider, model, resolveProfile(provider, model, {}, readProfileOverrides()))
    return gate.ok ? null : `Refused by the owner's routing policy: ${gate.reason}. Nothing was started.`
  } catch {
    return null
  }
}
