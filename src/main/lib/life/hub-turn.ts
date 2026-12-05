import { lte } from "drizzle-orm"
import { getDatabase } from "../db"
import { people } from "../db/schema"
import { chatModes } from "./chat-modes"
import { evoMemory } from "./evo-memory"
import { buildTodayDigest } from "./habits"
import type { DeviceContext } from "../../../shared/device-context"
import { buildHubSystemPrompt } from "./hub-prompt"
import { isLockedTurn, LOCKED_PROMPT_BLOCK } from "./locked-turn"
import { memoryGraph } from "./memory-graph"
import { moduleOn } from "../modules/config"

/**
 * Hub memory is the local SQLite graph (`memory_nodes` / `memory_edges`) plus
 * the agent experiences (`agent_experiences`). Every Hub turn recalls from
 * both here and writes back to both in `runHubPostTurn`; there is no other
 * memory backend.
 */

function followUpsDue() {
  if (!moduleOn("people")) return []
  try {
    const db = getDatabase()
    return db
      .select({ name: people.name })
      .from(people)
      .where(lte(people.nextFollowUpAt, new Date()))
      .all()
  } catch {
    return []
  }
}

/**
 * Locked phone: no digest, memory recall or graph hints (people, pages and
 * habits must not leak over the lock screen) + the lock-screen rules.
 */
function prepareLockedHubContext(input: { modeId?: string | null; deviceContext?: DeviceContext | null }) {
  chatModes.ensureSchema()
  const mode = (input.modeId ? chatModes.get(input.modeId) : null) ?? chatModes.getActive()
  const digest = { habitsDue: [], diaryStreak: 0, followUpsDue: [] as Array<{ name: string }> }
  const systemPrompt = `${buildHubSystemPrompt({ mode, digest, evoBlock: "", graphHints: "", deviceContext: input.deviceContext })}\n\n${LOCKED_PROMPT_BLOCK}`
  return { mode, digest, evoBlock: "", graphHints: "", systemPrompt }
}

export function prepareHubContext(input?: {
  userMessage?: string
  modeId?: string | null
  deviceContext?: DeviceContext | null
}) {
  if (isLockedTurn(input?.deviceContext)) return prepareLockedHubContext(input!)
  chatModes.ensureSchema()

  const mode =
    (input?.modeId ? chatModes.get(input.modeId) : null) ?? chatModes.getActive()

  let digest: ReturnType<typeof buildTodayDigest> & {
    followUpsDue: Array<{ name: string }>
  }
  try {
    digest = { ...buildTodayDigest(), followUpsDue: followUpsDue() }
  } catch {
    digest = {
      habitsDue: [],
      diaryStreak: 0,
      followUpsDue: [],
    }
  }

  const query = (input?.userMessage ?? "").trim()
  // Recall is advisory: a failing recall must never abort the Hub turn.
  let evoBlock = ""
  try {
    evoBlock = evoMemory.synthesizeContextBlock(query || "recent", {
      modeId: mode?.id ?? null,
    })
  } catch (err) {
    // Soft-fail: missing FTS / transient schema issues must not abort Hub stream
    console.warn("[hub] synthesizeContextBlock failed:", err)
  }

  let graphHints = ""
  try {
    const graphHits = query
      ? memoryGraph.search(query, 6)
      : memoryGraph.list({ limit: 6 })
    if (graphHits.length > 0) {
      graphHints = graphHits.map((n) => `- [${n.kind}] ${n.title}`).join("\n")
    }
  } catch (err) {
    console.warn("[hub] graph hints failed:", err)
  }

  const systemPrompt = buildHubSystemPrompt({
    mode,
    digest,
    evoBlock,
    graphHints,
    deviceContext: input?.deviceContext,
  })

  return { mode, digest, evoBlock, graphHints, systemPrompt }
}

/**
 * Async entry point kept for the engine routers: recall is local and
 * synchronous now, so this is `prepareHubContext` behind a promise.
 */
export async function prepareHubContextAsync(input: {
  chatId: string
  userMessage?: string
  modeId?: string | null
  memoryMaxChars?: number
  deviceContext?: DeviceContext | null
}) {
  return prepareHubContext(input)
}

export function runHubPostTurn(input: {
  turnId: string
  userMessage: string
  assistantText: string
  chatId: string
  modeId?: string | null
}) {
  const modeId = input.modeId ?? chatModes.getActive()?.id ?? null
  try {
    evoMemory.evolveAfterTurn({
      userText: input.userMessage,
      assistantText: input.assistantText,
      modeId,
      sourceChatId: input.chatId ?? null,
    })
  } catch (err) {
    console.warn("[hub] evolveAfterTurn failed:", err)
  }
  try {
    memoryGraph.captureFactsFromTurn({
      userText: input.userMessage,
      assistantText: input.assistantText,
      modeId,
    })
  } catch (err) {
    console.warn("[hub] captureFactsFromTurn failed:", err)
  }
}

export function extractAssistantText(
  parts: Array<{ type?: string; text?: string }>,
): string {
  return parts
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text!)
    .join("\n")
    .trim()
}

export function getHubModeForChat(_chatId?: string) {
  return chatModes.getActive()
}
