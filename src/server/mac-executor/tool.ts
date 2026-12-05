import type { AccessRequest } from "../../shared/executor-protocol"
import type { ExecutorCommandInput } from "./client"
import type { ExecutorDelegationSigner, TrustedMacAccessContext } from "./delegation-signer"

/** Agent adapters supply trusted run context separately from model arguments. */
export function requestMacAccess<Result>(
  client: { requestAccess(request: AccessRequest): Promise<Result> },
  signer: Pick<ExecutorDelegationSigner, "signAccessRequest">,
  context: TrustedMacAccessContext,
  modelInput: unknown,
): Promise<Result> {
  return client.requestAccess(signer.signAccessRequest(context, modelInput))
}

/** Pure client facade; agent-framework registration is intentionally separate. */
export function runMacCommand<Result>(
  client: { runCommand(input: ExecutorCommandInput): Promise<Result> },
  input: ExecutorCommandInput,
): Promise<Result> {
  return client.runCommand(input)
}
