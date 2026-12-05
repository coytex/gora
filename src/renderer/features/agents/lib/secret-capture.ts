import { suggestName, type SecretDetection, type SecretKind } from "../../../../shared/secrets/detect"
import { isReservedName, isValidSecretName } from "../../../../shared/secrets/token"

/** What the owner types in the NAME field, forced into the allowed alphabet as they type. */
export function normalizeSecretName(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 64)
}

export type SecretNameProblem = "invalid" | "reserved" | null
export function secretNameProblem(name: string): SecretNameProblem {
  if (!isValidSecretName(name)) return "invalid"
  if (isReservedName(name)) return "reserved"
  return null
}

/** A free name for a detected key: the prefix name, then _2, _3 … against the names already taken. */
export function defaultSecretName(detection: SecretDetection, taken: Iterable<string>): string {
  return suggestName(detection.kind, new Set(taken), detection.suggestedName)
}

/** The key shape in plain words for the offer title (translation key suffix). */
export const SECRET_KIND_KEYS: Record<SecretKind, SecretKind> = {
  anthropic: "anthropic", openrouter: "openrouter", openai: "openai", github: "github", gitlab: "gitlab", slack: "slack",
  aws: "aws", google: "google", jwt: "jwt", pem: "pem", assignment: "assignment", generic: "generic",
}

/** Pasted text around the detected key: both parts are plain text and go into the editor as they are. */
export function splitAroundDetection(text: string, detection: SecretDetection): { before: string; after: string } {
  return { before: text.slice(0, detection.start), after: text.slice(detection.end) }
}
