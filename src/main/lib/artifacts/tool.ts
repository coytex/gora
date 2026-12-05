/**
 * Agent tools `artifact_publish` and `artifact_list`: ONE definition for the Claude in-process MCP server, the
 * ACP and OpenAI-compatible tool maps and the Hub, like `send_file`.
 */
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { z } from "zod"
import {
  ARTIFACT_KINDS, MAX_ARTIFACT_BYTES, artifactKindFromName, artifactMarkdown, isArtifactKind, type ArtifactMeta,
} from "../../../shared/artifacts"
import { getChatFiles, type ChatFiles } from "../chat-files"
import { getArtifacts } from "./index"
import type { Artifacts } from "./store"

export const ARTIFACT_PUBLISH_DESCRIPTION =
  `Publish an artifact: a rich visualization that appears in this chat as a card and opens in a viewer (like Claude artifacts). kind html: a self-contained page with inline JS and CSS (Chart.js, D3, Plotly, mermaid, Tailwind from cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com; it runs sandboxed with no other network, no storage and no access to Gora; theme variables --gora-bg, --gora-fg, --gora-muted, --gora-border, --gora-accent and html[data-theme=light|dark] follow the app theme). kind svg: one <svg>. kind markdown: a formatted report (tables, code, mermaid blocks). kind mermaid: a diagram source. Pass content (text, up to ${MAX_ARTIFACT_BYTES / 1048576} MB) or path (a file of this chat's project or scratch folder). To change an artifact pass its artifactId: that adds a version of the same artifact. Returns markdown you MUST paste into your reply where the user should see the card.`
export const ARTIFACT_LIST_DESCRIPTION = "List the artifacts published in this chat (id, title, kind, versions), newest first."

export const artifactPublishShape = {
  title: z.string().min(1).max(200).optional().describe("Short title (required for a new artifact)"),
  kind: z.enum(ARTIFACT_KINDS).optional().describe("html | svg | markdown | mermaid (required for a new artifact unless path has a known extension)"),
  content: z.string().optional().describe("The artifact source"),
  path: z.string().min(1).max(4096).optional().describe("Absolute path of a file with the source, instead of content"),
  artifactId: z.string().min(1).max(60).optional().describe("Update this artifact (a new version) instead of creating one"),
}
export const artifactListShape = {}
const publishInput = z.object(artifactPublishShape)

export interface ArtifactToolDeps {
  artifacts?: Artifacts
  files?: Pick<ChatFiles, "locate">
}

function summary(artifact: ArtifactMeta) {
  const latest = artifact.versions[artifact.versions.length - 1]
  return { artifactId: artifact.id, title: artifact.title, kind: artifact.kind, versions: artifact.versions.length, version: latest?.n ?? 0, updatedAt: artifact.updatedAt }
}

/** Publish or update; never throws. */
export async function runArtifactPublishTool(rawArgs: unknown, context: { chatId: string }, deps: ArtifactToolDeps = {}): Promise<Record<string, unknown>> {
  const parsed = publishInput.safeParse(rawArgs ?? {})
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") }
  const args = parsed.data
  const artifacts = deps.artifacts ?? getArtifacts()
  let content = args.content
  let kind = args.kind
  if (content === undefined && args.path) {
    const found = (deps.files ?? getChatFiles()).locate(context.chatId, args.path, { maxBytes: MAX_ARTIFACT_BYTES })
    if (!found.ok) return { ok: false, error: `${args.path}: ${found.message}` }
    try { content = readFileSync(found.real, "utf8") } catch (error) { return { ok: false, error: `${args.path}: ${error instanceof Error ? error.message : String(error)}` } }
    kind ??= artifactKindFromName(basename(found.real)) ?? undefined
  }
  if (content === undefined) return { ok: false, error: "Pass content or path." }
  if (kind !== undefined && !isArtifactKind(kind)) return { ok: false, error: "kind must be html, svg, markdown or mermaid" }
  let result
  try {
    result = artifacts.publish(context.chatId, { title: args.title, kind, content, artifactId: args.artifactId })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!result.ok) return { ok: false, error: result.message }
  const { artifact } = result
  return {
    ok: true,
    artifactId: artifact.id,
    version: result.version,
    title: artifact.title,
    kind: artifact.kind,
    markdown: artifactMarkdown(artifact.title, result.assetId),
    instruction: "Paste the markdown above into your reply where the user should see the artifact. To change it later call artifact_publish with this artifactId.",
  }
}

export function runArtifactListTool(context: { chatId: string }, deps: ArtifactToolDeps = {}): Record<string, unknown> {
  try {
    return { ok: true, artifacts: (deps.artifacts ?? getArtifacts()).list(context.chatId).map(summary) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
