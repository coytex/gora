/** The agents' guide lines of the installed default tools ('' when none is installed on this machine). */
import { existsSync } from "node:fs"
import { join } from "node:path"
import { serverToolPaths } from "./paths"
import { AGENT_TOOLS } from "./registry"

export function buildAgentToolsGuide(home?: string, exists: (path: string) => boolean = existsSync): string {
  const paths = serverToolPaths(home)
  const lines = AGENT_TOOLS.filter((tool) => tool.pypi.binaries.every((binary) => exists(join(paths.bin, binary)))).map((tool) => `- ${tool.guide}`)
  // i18n-ignore: instruction for the model
  return lines.length ? ["# Инструменты по умолчанию", ...lines].join("\n") : ""
}
