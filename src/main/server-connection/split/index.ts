/**
 * Registry of the desktop halves (S16). `buildSplitProcedures(deps)` returns
 * the procedure objects the facade mounts under the split paths of the route
 * manifest; `IMPLEMENTED_SPLIT_PROCEDURES` lets `runtimeTarget.
 * getCapabilities` report which split paths (if any) are still pending.
 */
import type { AnyProcedure } from "@trpc/server/unstable-core-do-not-import"
import type { RouteManifest } from "../../../shared/route-manifest"
import { attachmentsSplit } from "./attachments"
import { changesSplit } from "./changes"
import { chatsExportSplit } from "./chats-export"
import { diaryPortableSplit } from "./diary-portable"
import { fileManagerSplit } from "./file-manager"
import { macMirrorSplit } from "./mac-mirror"
import { mcpOAuthSplit } from "./mcp-oauth"
import { projectsSplit } from "./projects"
import { providerLoginSplit } from "./provider-login"
import { spaceLibrarySplit } from "./space-library"
import { studioSplit } from "./studio"
import type { SplitDeps, SplitProcedureFactories } from "./types"

export type { ServerResourceFetch, SplitDeps, SplitProcedureFactory } from "./types"
export { relayMcpOAuthCallback } from "./mcp-oauth"
export { uploadFileAsset, UploadClientError } from "./upload-client"
export { downloadAssetTo, downloadAssetToCache, DownloadError } from "./download"

export const SPLIT_PROCEDURE_FACTORIES: SplitProcedureFactories = {
  ...projectsSplit,
  ...macMirrorSplit,
  ...attachmentsSplit,
  ...spaceLibrarySplit,
  ...diaryPortableSplit,
  ...providerLoginSplit,
  ...mcpOAuthSplit,
  ...chatsExportSplit,
  ...changesSplit,
  ...fileManagerSplit,
  ...studioSplit,
}

export const IMPLEMENTED_SPLIT_PROCEDURES: ReadonlySet<string> = new Set(Object.keys(SPLIT_PROCEDURE_FACTORIES))

/** Split paths of `manifest` that have no desktop half here (expected: none). */
export function pendingSplitProcedures(manifest: RouteManifest): string[] {
  return Object.entries(manifest)
    .filter(([path, classification]) => classification === "split" && !IMPLEMENTED_SPLIT_PROCEDURES.has(path))
    .map(([path]) => path)
}

export function buildSplitProcedures(deps: SplitDeps): Record<string, AnyProcedure> {
  const built: Record<string, AnyProcedure> = Object.create(null)
  for (const [path, factory] of Object.entries(SPLIT_PROCEDURE_FACTORIES)) built[path] = factory(deps)
  return built
}
