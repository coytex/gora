/**
 * Durable runs API (server-runtime slices S11–S12, plan §5.2).
 *
 * `start` accepts a turn as a run owned by the runtime (user message + run row
 * persisted before any provider call; same clientMessageId + payload → the
 * same run, no second execution; same id + changed payload → CONFLICT).
 * `attach` is a viewer: snapshot, then the persisted events after the cursor,
 * then live events; unsubscribing only detaches. `cancel` is the one explicit
 * way to abort a run. Engines behind the `provider` discriminator: Claude
 * (`claude-code`), Codex (`codex`), the ACP engines (`cursor`, `kimi`,
 * `opencode`, `qwen`, custom `acp:<id>` agents), and configured OpenAI-compatible
 * endpoints (`openai:<id>`, with an exact opaque model id).
 */
import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { getRunRegistry, type RunAttachment, type RunViewerEvent } from "../../runs/registry"
import { publicProcedure, router } from "../index"
import { acpChatInputSchema, acpEngineProviderSchema, startAcpRun } from "./acp-engine"
import { claudeChatInputSchema, startClaudeRun } from "./claude"
import { codexChatInputSchema, startCodexRun } from "./codex"
import { openAICompatibleIdSchema, isOpenAICompatibleProviderId } from "../../../../shared/openai-compatible"
import { openaiCompatibleChatInputSchema, startOpenAICompatibleRun } from "../../openai-compatible/chat"

const startClaudeSchema = z.object({
  provider: z.literal("claude-code"),
  clientMessageId: z.string().min(1),
  input: claudeChatInputSchema,
})

const startCodexSchema = z.object({
  provider: z.literal("codex"),
  clientMessageId: z.string().min(1),
  input: codexChatInputSchema,
})

/** ACP engines: `provider` is the engine id; `input.engine` is derived from it. */
const startAcpSchema = z.object({
  provider: acpEngineProviderSchema,
  clientMessageId: z.string().min(1),
  input: acpChatInputSchema.omit({ engine: true }),
})

const startOpenAICompatibleSchema = z.object({
  provider: openAICompatibleIdSchema,
  clientMessageId: z.string().min(1),
  input: openaiCompatibleChatInputSchema.omit({ providerId: true, userMessageId: true }),
})

export const runsStartInputSchema = z.union([startClaudeSchema, startCodexSchema, startAcpSchema, startOpenAICompatibleSchema])

export const runsRouter = router({
  /**
   * Accept a turn. `input.subChatId` / `input.chatId` identify the sub-chat;
   * `clientMessageId` is the renderer's stable user-message id (UIMessage.id).
   */
  start: publicProcedure.input(runsStartInputSchema).mutation(async ({ input }) => {
    if (isOpenAICompatibleProviderId(input.provider)) {
      const compatible = startOpenAICompatibleSchema.parse(input)
      return startOpenAICompatibleRun({ ...compatible.input, providerId: compatible.provider, userMessageId: compatible.clientMessageId },
        { clientMessageId: compatible.clientMessageId })
    }
    switch (input.provider) {
      case "claude-code":
        return startClaudeRun(startClaudeSchema.parse(input).input, { clientMessageId: input.clientMessageId })
      case "codex":
        return startCodexRun(startCodexSchema.parse(input).input, { clientMessageId: input.clientMessageId })
      default:
        const acp = startAcpSchema.parse(input)
        return startAcpRun(
          { ...acp.input, engine: acp.provider },
          { clientMessageId: input.clientMessageId },
        )
    }
  }),

  /**
   * View a run from `afterSeq` (0 = from the beginning). Emits
   * `{type:"snapshot", run, messageRevision}` first, then `{type:"event", seq, event}`
   * for every event after the cursor (persisted, then live), and completes after
   * the terminal `finish` event. Unsubscribing never aborts the run.
   */
  attach: publicProcedure
    .input(z.object({ runId: z.string(), afterSeq: z.number().int().min(0).default(0) }))
    .subscription(({ input }) =>
      observable<RunViewerEvent>((emit) => {
        let attachment: RunAttachment | null = null
        try {
          attachment = getRunRegistry().attach(input.runId, input.afterSeq, {
            next: (event) => emit.next(event),
            complete: () => emit.complete(),
          })
        } catch (error) {
          emit.error(
            error instanceof TRPCError
              ? error
              : new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: String(error), cause: error }),
          )
        }
        return () => {
          attachment?.detach()
        }
      }),
    ),

  /** Explicitly abort a run; its engine saves the partial response. */
  cancel: publicProcedure
    .input(z.object({ runId: z.string() }))
    .mutation(({ input }) => ({
      cancelled: getRunRegistry().cancel(input.runId, "Cancelled by user"),
    })),

  get: publicProcedure
    .input(z.object({ runId: z.string() }))
    .query(({ input }) => getRunRegistry().get(input.runId)),

  /**
   * The newest run of a sub-chat (subagent children excluded), active or not.
   * A reconnecting viewer uses it to tell "finished — the transcript has the
   * answer" from "interrupted/uncertain after a restart" (S13).
   */
  latestForSubChat: publicProcedure
    .input(z.object({ subChatId: z.string() }))
    .query(({ input }) => getRunRegistry().latestForSubChat(input.subChatId)),

  /**
   * Active (accepted/running) runs, optionally for one sub-chat, provider or
   * parent run (`parentRunId`: the subagent children a turn has in flight).
   */
  listActive: publicProcedure
    .input(
      z
        .object({
          subChatId: z.string().optional(),
          provider: z.string().optional(),
          parentRunId: z.string().optional(),
        })
        .optional(),
    )
    .query(({ input }) => getRunRegistry().listActive(input ?? {})),
})
