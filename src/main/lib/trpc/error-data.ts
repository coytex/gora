/**
 * A TRPCError that carries allow-listed extra data to the client's `error.data`
 * (`cause`, `reason`, `role`, `area`, ... see PROCEDURE_ERROR_DATA_KEYS in ./index.ts).
 * The phone reads `data.cause` / `data.code` instead of parsing the Russian message.
 */
import { TRPCError } from "@trpc/server"

/** Carries the allow-listed error data (see `procedureErrorDataFromError` in ./index.ts). */
export class ProcedureErrorData extends Error {
  readonly procedureErrorData: Readonly<Record<string, unknown>>
  constructor(data: Record<string, unknown>, message: string) {
    super(message)
    this.name = "ProcedureErrorData"
    this.procedureErrorData = data
  }
}

export function trpcErrorWithData(
  code: ConstructorParameters<typeof TRPCError>[0]["code"],
  message: string,
  data: { cause: string; reason?: string },
): TRPCError {
  return new TRPCError({ code, message, cause: new ProcedureErrorData(data, message) })
}
