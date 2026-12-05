/** «Попросить Гору составить»: one model call that writes an agent's system prompt from its name and purpose. */
import { oneShotLlm } from "../life/hub-llm"

// i18n-ignore: instructions for the model
const DRAFT_SYSTEM = `You write system prompts for AI agent roles used in a software and knowledge-work tool.
Write one prompt in English, second person ("You are ..."), 120 to 260 words, in plain prose with a short numbered method.
It must say: who the agent is, how it works step by step, what a finished result looks like, what it must not do, and how it reports.
Be concrete and generic: no product names, no filler, no markdown headings, no code fences. Output only the prompt text.`

export async function draftAgentPrompt(input: { name: string; description: string; current?: string }): Promise<string> {
  // i18n-ignore: model-facing request
  const user = [
    `Role name: ${input.name || "(unnamed)"}`,
    input.description ? `Purpose: ${input.description}` : "",
    input.current?.trim() ? `Current draft to improve:\n${input.current.trim()}` : "",
  ].filter(Boolean).join("\n")
  const text = await oneShotLlm({ system: DRAFT_SYSTEM, user, timeoutMs: 60_000 })
  return text.trim().replace(/^```[a-z]*\n?|\n?```$/g, "").trim()
}
