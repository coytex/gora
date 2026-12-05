import { z } from "zod"
import {
  privateTaskSnapshotSchema,
  type PrivateExecutionOwnerApi,
} from "../../../../main/lib/private-execution/contracts"
import { trpcUntypedClient } from "../../../lib/trpc"

export const privateExecutionOwnerApi: PrivateExecutionOwnerApi = {
  list: async () =>
    z
      .array(privateTaskSnapshotSchema)
      .parse(await trpcUntypedClient.query("privateExecution.list")),
  catalog: async () =>
    z
      .array(
        z.object({
          providerId: z.enum(["claude-code", "codex"]),
          models: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              attested: z.boolean(),
              canAttest: z.boolean().optional(),
            }),
          ),
        }),
      )
      .parse(await trpcUntypedClient.query("privateExecution.catalog")),
  start: async (input) =>
    z
      .object({ runId: z.string(), deduplicated: z.boolean() })
      .parse(await trpcUntypedClient.mutation("privateExecution.start", input)),
  cancel: (runId) =>
    trpcUntypedClient.mutation("privateExecution.cancel", { runId }),
  forget: (runId) =>
    trpcUntypedClient.mutation("privateExecution.forget", { runId }),
  output: async (runId) =>
    z
      .string()
      .nullable()
      .parse(
        await trpcUntypedClient.query("privateExecution.output", { runId }),
      ),
  subscribe(listener) {
    const subscription = trpcUntypedClient.subscription(
      "privateExecution.changes",
      undefined,
      { onData: listener },
    )
    return () => subscription.unsubscribe()
  },
}
