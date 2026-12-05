/** Preview runner hooks: the project's secrets as env for the app it starts, and log-line redaction. */
import { resolveEntries } from "./resolve"
import { getRedactorForProject } from "./redactor"
import { touch } from "./store"

/** NAME -> value of every secret visible to the project; marks each as used (`preview_env`). */
export function secretsEnvForProject(projectId: string | null): Record<string, string> {
  if (!projectId) return {}
  try {
    const effective = new Map(resolveEntries(projectId).map(e => [e.name, e]))
    touch([...effective.values()].map(e => e.id), "preview_env", { tool: "preview" })
    return Object.fromEntries([...effective.values()].map(e => [e.name, e.value]))
  } catch {
    return {}
  }
}

export function redactPreviewLine(projectId: string | null, line: string): string {
  return getRedactorForProject(projectId).redact(line)
}
