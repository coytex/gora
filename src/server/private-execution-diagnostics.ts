import { getPrivateCodexFailureDiagnostic } from "../main/lib/private-execution/provider-diagnostics"

/** Trusted server log only. Native text and provider errors never enter it. */
export async function observePrivateAttestation<T>(operation: Promise<T>, report: (line: string) => void): Promise<T> {
  try {
    return await operation
  } catch (error) {
    try {
      const diagnostic = getPrivateCodexFailureDiagnostic(error)
      if (diagnostic) report(`[private-execution:codex-failure] ${JSON.stringify(diagnostic)}`)
    } catch {
      // A diagnostic failure must never replace the provider result.
    }
    throw error
  }
}
