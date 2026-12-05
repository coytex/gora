/**
 * Artifact storage. Every version is a `chat-artifact` asset (owner chat), so clients that know nothing about
 * artifacts still get a downloadable file through `gora-asset://`; the metadata (title, kind, version chain) of a
 * chat's artifacts is one small JSON file `<profile>/artifacts/chat-<id>.json`, written atomically.
 */
import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { AssetStore } from "../assets/service"
import { portableFileName } from "../chat-files/service"
import {
  ARTIFACT_ASSET_KIND, ARTIFACT_ASSET_OWNER, ARTIFACT_ID_PATTERN, ARTIFACT_KIND_INFO, MAX_ARTIFACTS_PER_CHAT, MAX_ARTIFACT_TITLE,
  MAX_ARTIFACT_VERSIONS, validateArtifactContent, type ArtifactKind, type ArtifactMeta,
} from "../../../shared/artifacts"

export interface ArtifactsDeps {
  store: () => AssetStore
  profileRoot: () => string
  now?: () => number
}

export type PublishResult =
  | { ok: true; artifact: ArtifactMeta; version: number; assetId: string; created: boolean }
  | { ok: false; message: string }

function chatKey(chatId: string): string {
  return /^[A-Za-z0-9_-]{1,80}$/.test(chatId) ? chatId : createHash("sha1").update(chatId).digest("hex").slice(0, 24)
}

function isMeta(value: unknown): value is ArtifactMeta {
  const v = value as ArtifactMeta
  return Boolean(v) && typeof v.id === "string" && ARTIFACT_ID_PATTERN.test(v.id) && typeof v.title === "string" && Array.isArray(v.versions)
}

export function createArtifacts(deps: ArtifactsDeps) {
  const now = deps.now ?? Date.now

  function metaPath(chatId: string): string {
    return join(deps.profileRoot(), "artifacts", `chat-${chatKey(chatId)}.json`)
  }

  function load(chatId: string): ArtifactMeta[] {
    try {
      const parsed = JSON.parse(readFileSync(metaPath(chatId), "utf8")) as { artifacts?: unknown }
      return Array.isArray(parsed.artifacts) ? parsed.artifacts.filter(isMeta) : []
    } catch { return [] }
  }

  function save(chatId: string, artifacts: ArtifactMeta[]): void {
    const path = metaPath(chatId)
    mkdirSync(join(deps.profileRoot(), "artifacts"), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ artifacts }), "utf8")
    renameSync(tmp, path)
  }

  /** The chat's artifacts, newest first. */
  function list(chatId: string): ArtifactMeta[] {
    return load(chatId).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  function get(chatId: string, artifactId: string): ArtifactMeta | null {
    return load(chatId).find((artifact) => artifact.id === artifactId) ?? null
  }

  /** The artifact a version asset belongs to (for the card of `[title](gora-asset://id)`). */
  function forAsset(assetId: string): { chatId: string; artifact: ArtifactMeta } | null {
    const record = deps.store().get(assetId)
    if (!record || record.kind !== ARTIFACT_ASSET_KIND || record.deletedAt !== null || !record.ownerId) return null
    const artifact = load(record.ownerId).find((candidate) => candidate.versions.some((version) => version.assetId === assetId))
    return artifact ? { chatId: record.ownerId, artifact } : null
  }

  /** Create an artifact, or add a version to `artifactId`. */
  function publish(chatId: string, input: { title?: string; kind?: ArtifactKind; content: string; artifactId?: string }): PublishResult {
    const all = load(chatId)
    const existing = input.artifactId ? all.find((artifact) => artifact.id === input.artifactId) : undefined
    if (input.artifactId && !existing) return { ok: false, message: `no artifact ${input.artifactId} in this chat (artifact_list shows them)` }
    const kind = input.kind ?? existing?.kind
    if (!kind) return { ok: false, message: "kind is required: html, svg, markdown or mermaid" }
    if (existing && kind !== existing.kind) return { ok: false, message: `artifact ${existing.id} is ${existing.kind}; a new kind needs a new artifact (omit artifactId)` }
    const title = (input.title ?? existing?.title ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_ARTIFACT_TITLE)
    if (!title) return { ok: false, message: "title is required" }
    const invalid = validateArtifactContent(kind, input.content)
    if (invalid) return { ok: false, message: invalid }
    if (!existing && all.length >= MAX_ARTIFACTS_PER_CHAT) return { ok: false, message: `this chat already has ${MAX_ARTIFACTS_PER_CHAT} artifacts; update one with artifactId` }

    const info = ARTIFACT_KIND_INFO[kind]
    const n = (existing?.versions.reduce((max, version) => Math.max(max, version.n), 0) ?? 0) + 1
    const slug = portableFileName(title).replace(/\.[A-Za-z0-9]{1,12}$/, "") || "artifact"
    const store = deps.store()
    const record = store.createFromBufferSync({
      kind: ARTIFACT_ASSET_KIND, ownerType: ARTIFACT_ASSET_OWNER, ownerId: chatId,
      name: `${slug}${n > 1 ? `-v${n}` : ""}.${info.ext}`, mime: info.mime, data: Buffer.from(input.content, "utf8"),
    })
    const stamp = now()
    const artifact: ArtifactMeta = existing
      ? { ...existing, title, updatedAt: stamp, versions: [...existing.versions] }
      : { id: `art_${randomBytes(6).toString("hex")}`, title, kind, createdAt: stamp, updatedAt: stamp, versions: [] }
    artifact.versions.push({ n, assetId: record.id, size: record.size, createdAt: stamp })
    while (artifact.versions.length > MAX_ARTIFACT_VERSIONS) {
      const dropped = artifact.versions.shift()!
      try { store.remove(dropped.assetId) } catch { /* dropped from the chain either way */ }
    }
    save(chatId, existing ? all.map((candidate) => (candidate.id === artifact.id ? artifact : candidate)) : [...all, artifact])
    return { ok: true, artifact, version: n, assetId: record.id, created: !existing }
  }

  return { list, get, forAsset, publish, metaPath }
}

export type Artifacts = ReturnType<typeof createArtifacts>
