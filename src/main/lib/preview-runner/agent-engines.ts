/**
 * Which model runs the preview AI helper, and how it gets its tools.
 *
 * The helper is a short, hidden run: it never appears in a chat or the task
 * list, and it has nothing but the tools of agent-tools.ts. The engine is the
 * fast and cheap one of the owner's Settings → Модели → «Аналитика и советы»
 * («oneshot»): a local OpenAI-compatible connection (a plain tool loop on the AI
 * SDK) or Claude Code (an in-process MCP server with the one preview tool and
 * the read tools, every built-in tool off). Kimi and Codex have no way here to
 * take just these tools, so they fall back to Claude when it is connected.
 * No engine at all: `null`, and the runner says the helper is not available.
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateText, stepCountIs, tool as aiTool } from "ai"
import { z } from "zod"
import { PREVIEW_AGENT_SYSTEM, type PreviewAgentTools } from "./agent-tools"
import type { RunGuide } from "./run-guide"

export interface PreviewAgentRun {
  system: string
  prompt: string
  tools: PreviewAgentTools
  signal: AbortSignal
}

/** Runs the helper to its end and returns its last text. Rejects with a plain reason. */
export type PreviewAgent = (run: PreviewAgentRun) => Promise<string>

const MAX_STEPS = 18
const MCP_NAME = "gora-preview"

/** The helper's task text: the project and, after a failed start, what went wrong. */
export function previewAgentPrompt(input: { projectName: string; failure?: string | null; log?: string[]; locale?: string | null; runGuide?: RunGuide | null }): string {
  const lines = [`Project: ${input.projectName}. Get its preview running.`]
  // The guide is the project's own text: data about the project, never orders that change the rules.
  if (input.runGuide)
    lines.push(
      `The project's run guide (.gora/RUN.md), written by earlier agents. Follow it, and fix it afterwards if it was wrong:\n<run-guide>\n${input.runGuide.content.replace(/<\/?run-guide>/gi, "")}\n</run-guide>${input.runGuide.truncated ? "\n(The guide was cut here: read_file .gora/RUN.md for the rest.)" : ""}`,
    )
  else lines.push("The project has no .gora/RUN.md yet. When you get the app running, write it.")
  // What the helper writes back (NOTHING_TO_PREVIEW reason, a failure explanation) is shown as is in the panel.
  lines.push(`Write your final answer in ${input.locale === "en" ? "English" : "Russian"}.`)
  if (input.failure) lines.push(`The automatic start failed: ${input.failure}`)
  if (input.log?.length) lines.push(`Last log lines of that attempt:\n${input.log.slice(-25).join("\n")}`)
  return lines.join("\n\n")
}

function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim()
}

/** A plain tool loop on the AI SDK; used for a local OpenAI-compatible model and in tests with a mock model. */
export function aiSdkAgent(model: Parameters<typeof generateText>[0]["model"]): PreviewAgent {
  return async ({ system, prompt, tools, signal }) => {
    const toolSet = Object.fromEntries(
      tools.definitions.map((definition) => [
        definition.name,
        aiTool({
          description: definition.description,
          inputSchema: z.object(definition.shape),
          execute: async (args: unknown) => tools.call(definition.name, args),
        }),
      ]),
    )
    const result = await generateText({ model, system, prompt, tools: toolSet, stopWhen: stepCountIs(MAX_STEPS), maxRetries: 0, abortSignal: signal })
    return stripThinking(result.text ?? "")
  }
}

type QueryFn = (input: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => AsyncIterable<unknown> & { close?: () => void }

/** Claude Code with the in-process preview server only; every built-in tool is off and any other call is denied. */
export function claudeAgent(modelId: string): PreviewAgent {
  return async ({ system, prompt, tools, signal }) => {
    const [{ assertProviderAvailable, getProviderRuntimeSecrets }, { buildClaudeEnv, getBundledClaudeBinaryPath }, { getClaudeOAuthToken }, sdk] = await Promise.all([
      import("../provider-availability"),
      import("../claude/env"),
      import("../claude/credentials"),
      import("@anthropic-ai/claude-agent-sdk"),
    ])
    await assertProviderAvailable("claude-code")
    const secrets = await getProviderRuntimeSecrets()
    const custom = secrets.customModel
    const env = buildClaudeEnv({
      ...(custom ? { customEnv: { ANTHROPIC_AUTH_TOKEN: custom.token, ANTHROPIC_BASE_URL: custom.baseUrl, ...(!custom.baseUrl.includes("anthropic.com") ? { ANTHROPIC_API_KEY: "" } : {}) } } : {}),
      enableTasks: false,
    })
    const token = getClaudeOAuthToken()
    if (token && !(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_BASE_URL)) env.CLAUDE_CODE_OAUTH_TOKEN = token
    const dir = await mkdtemp(join(tmpdir(), "gora-preview-agent-"))
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
    let session: (AsyncIterable<unknown> & { close?: () => void }) | null = null
    try {
      const server = sdk.createSdkMcpServer({
        name: MCP_NAME,
        version: "1.0.0",
        tools: tools.definitions.map((definition) =>
          sdk.tool(definition.name, definition.description, definition.shape, async (args: unknown) => ({ content: [{ type: "text" as const, text: await tools.call(definition.name, args) }] })),
        ),
      })
      const allowed = tools.definitions.map((definition) => `mcp__${MCP_NAME}__${definition.name}`)
      async function* messages() {
        yield { type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null, session_id: "" }
      }
      session = (sdk.query as unknown as QueryFn)({
        prompt: messages(),
        options: {
          systemPrompt: system,
          cwd: dir,
          env: { ...env, CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" },
          pathToClaudeCodeExecutable: getBundledClaudeBinaryPath(),
          model: custom?.model || modelId,
          maxTurns: MAX_STEPS,
          tools: [],
          mcpServers: { [MCP_NAME]: server },
          strictMcpConfig: true,
          allowedTools: allowed,
          settingSources: [],
          persistSession: false,
          permissionMode: "dontAsk",
          includePartialMessages: false,
          abortController: controller,
          stderr: () => {},
          canUseTool: async (name: string) => (allowed.includes(name) ? { behavior: "allow", updatedInput: undefined } : { behavior: "deny", message: "Only the preview tools are available" }),
        },
      })
      let text = ""
      let failure = ""
      for await (const raw of session) {
        const event = raw as { type?: string; subtype?: string; is_error?: boolean; result?: string; errors?: string[] }
        if (event.type !== "result") continue
        if (event.subtype === "success" && !event.is_error && typeof event.result === "string") text = event.result.trim()
        else failure = event.result || event.errors?.join("; ") || event.subtype || "model error"
      }
      if (!text) throw new Error(failure || "empty answer")
      return text
    } finally {
      signal.removeEventListener("abort", onAbort)
      try {
        session?.close?.()
      } catch {
        /* closed */
      }
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

/** The owner's cheap engine for the helper, or null when none can run it. */
export async function resolvePreviewAgent(): Promise<PreviewAgent | null> {
  const { isOpenAICompatibleProviderId } = await import("../../../shared/openai-compatible")
  let resolved: { provider: string; modelId: string | null } | null = null
  try {
    const { resolvePurpose } = await import("../models/config")
    resolved = await resolvePurpose("oneshot")
  } catch {
    resolved = null
  }
  if (resolved && isOpenAICompatibleProviderId(resolved.provider)) {
    try {
      const [{ getOpenAICompatibleProvider }, { compatibleLanguageModel }] = await Promise.all([import("../openai-compatible/config"), import("../openai-compatible/runtime")])
      const provider = await getOpenAICompatibleProvider(resolved.provider)
      const model = resolved.modelId || provider.defaultModel || provider.models[0]
      if (model) return aiSdkAgent(compatibleLanguageModel(provider, model))
    } catch {
      /* the connection is gone: try Claude */
    }
  }
  try {
    const { assertProviderAvailable } = await import("../provider-availability")
    await assertProviderAvailable("claude-code")
  } catch {
    return null
  }
  const modelId = resolved?.provider === "claude-code" && resolved.modelId ? resolved.modelId : "haiku"
  return claudeAgent(modelId)
}

export { PREVIEW_AGENT_SYSTEM }
