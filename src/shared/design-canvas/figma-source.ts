/**
 * How a Figma file reaches the importer, behind interfaces (docs: PLAN.md section 6). The REST layer itself (the HTTP client, the
 * request queue) is phase 3; here only the contract and the pure helpers. The owner's personal access token is pasted by the OWNER
 * in Settings and kept on the server: no agent, log or tool result ever sees it, and nothing in the importer takes it.
 */
import type { GetFileResponse } from "@figma/rest-api-spec"

export interface FigmaFileRef { fileKey: string; /** `1:2` form; empty = the whole file. */ nodeIds: string[] }

/** Reads a Figma file. An implementation talks to api.figma.com with the owner's token; a test implementation reads fixtures. */
export interface FigmaSource {
  /** The file tree (`GET /v1/files/:key`, geometry=paths). `nodeIds` limits it to those nodes (`GET /v1/files/:key/nodes`). */
  getFile(ref: FigmaFileRef, options?: { version?: string }): Promise<GetFileResponse | FigmaNodesAsFile>
  /** Download URLs of the images a file uses, by `imageRef` (`GET /v1/files/:key/images`). */
  getImageFills(fileKey: string): Promise<Record<string, string>>
  /** Local variables (Enterprise only); null when the plan does not give them. */
  getVariables(fileKey: string): Promise<FigmaVariablesMeta | null>
  /** The raster of nodes as Figma draws it (`GET /v1/images/:key`), for the fidelity check. */
  getRenders(fileKey: string, nodeIds: string[], scale: number): Promise<Record<string, string | null>>
}

/** The owner's token store: write-only for the value. `status` says only whether it is set and its last four characters. */
export interface FigmaTokenStore {
  status(): Promise<{ configured: boolean; hint: string | null }>
  set(token: string): Promise<void>
  clear(): Promise<void>
}

/** What `/nodes` returns, shaped like a file for the importer (the node under a synthetic page). */
export type FigmaNodesAsFile = Pick<GetFileResponse, "document" | "components" | "componentSets" | "styles"> & { name?: string; version?: string }

export interface FigmaVariablesMeta {
  variableCollections: Record<string, { id: string; name: string; modes: Array<{ modeId: string; name: string }>; defaultModeId: string; variableIds?: string[] }>
  variables: Record<string, { id: string; name: string; variableCollectionId: string; resolvedType: "BOOLEAN" | "FLOAT" | "STRING" | "COLOR"; valuesByMode: Record<string, unknown> }>
}

/** A source for a build where no token is set: every read says so. */
export const unconfiguredSource: FigmaSource = {
  getFile: () => Promise.reject(new Error("Figma access is not set up: the owner pastes a personal access token in Settings")),
  getImageFills: () => Promise.reject(new Error("Figma access is not set up")),
  getVariables: () => Promise.resolve(null),
  getRenders: () => Promise.reject(new Error("Figma access is not set up")),
}

/** The file key and node id out of a Figma link (`/file/KEY/...`, `/design/KEY/...`, `?node-id=1-2`); null when it is not a Figma file link. */
export function parseFigmaUrl(url: string): { fileKey: string; nodeId: string | null } | null {
  let u: URL
  try { u = new URL(url.trim()) } catch { return null }
  if (u.protocol !== "https:" || !/^(?:www\.)?figma\.com$/i.test(u.hostname)) return null
  const m = /^\/(?:file|design|proto|board)\/([A-Za-z0-9]{10,40})(?:\/|$)/.exec(u.pathname)
  if (!m) return null
  const raw = u.searchParams.get("node-id")
  const nodeId = raw && /^[0-9]+[-:][0-9]+(?:[-:;][0-9]+)*$/.test(raw) ? raw.replace(/-/g, ":") : null
  return { fileKey: m[1]!, nodeId }
}
