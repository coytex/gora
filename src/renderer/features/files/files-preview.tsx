"use client"

import { memo, useEffect, useState } from "react"
import { FileText, Folder, ImageOff } from "../../icons/gora"
import { ChatMarkdownRenderer } from "../../components/chat-markdown-renderer"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { isMarkdownName, previewKind, rawUrl, thumbUrl, type FileEntryLike } from "./files-format"

const TEXT_PREVIEW_BYTES = 1024 * 1024
const SVG_MAX_BYTES = 2 * 1024 * 1024

/**
 * What a file looks like: images (TIFF and HEIC converted by the server),
 * SVG as an image (never as a page: no scripts run), video, audio, PDF,
 * text and code (markdown rendered). Folders and other files show a quiet
 * placeholder.
 */
export const FilePreviewMedia = memo(function FilePreviewMedia({ entry }: { entry: FileEntryLike }) {
  const t = useT()
  const kind = previewKind(entry)
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [entry.path, entry.mtimeMs])
  const wantsText = kind === "text" || (kind === "svg" && entry.size <= SVG_MAX_BYTES)
  const text = trpc.fileManager.readText.useQuery(
    { path: entry.path, maxBytes: kind === "svg" ? SVG_MAX_BYTES : TEXT_PREVIEW_BYTES },
    { enabled: wantsText, staleTime: 10_000 },
  )
  const [svgUrl, setSvgUrl] = useState<string | null>(null)
  useEffect(() => {
    if (kind !== "svg" || !text.data || text.data.binary || text.data.truncated) { setSvgUrl(null); return }
    const url = URL.createObjectURL(new Blob([text.data.text], { type: "image/svg+xml" }))
    setSvgUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [kind, text.data])

  if (entry.kind === "dir") return <Placeholder title={t("files.typeName.folder")} body={t("files.preview.folderBody")} icon={Folder} />
  if (broken) return <Placeholder title={t("files.preview.unavailable")} body={t("files.preview.brokenBody")} icon={ImageOff} />
  switch (kind) {
    case "image": return <img src={rawUrl(entry.path)} alt={entry.name} className="files-preview-media" onError={() => setBroken(true)} />
    case "serverImage": return <img src={thumbUrl(entry.path, 2048)} alt={entry.name} className="files-preview-media" onError={() => setBroken(true)} />
    case "svg":
      if (entry.size > SVG_MAX_BYTES) return <Placeholder title={t("files.preview.svgTooLarge")} body={t("files.preview.svgTooLargeBody")} />
      return svgUrl ? <img src={svgUrl} alt={entry.name} className="files-preview-media is-svg" onError={() => setBroken(true)} /> : <p className="files-muted">{t("common.loading")}</p>
    case "video": return <video src={rawUrl(entry.path)} controls className="files-preview-media" onError={() => setBroken(true)} />
    case "audio": return <audio src={rawUrl(entry.path)} controls className="w-full" />
    case "model": return <Placeholder title={t("files.viewer.model3dTitle")} body={t("files.preview.modelBody")} />
    case "blend": return <Placeholder title={t("files.viewer.blendTitle")} body={t("files.preview.blendBody")} />
    case "pdf": return <embed src={rawUrl(entry.path)} type="application/pdf" className="files-preview-pdf" />
    case "text":
      if (text.isLoading) return <p className="files-muted">{t("common.loading")}</p>
      if (text.error) return <p className="files-muted">{text.error.message}</p>
      if (text.data?.binary) return <Placeholder title={t("files.preview.unavailable")} body={t("files.preview.binaryBody")} />
      if (isMarkdownName(entry.name)) return <div className="files-preview-text"><ChatMarkdownRenderer content={text.data?.text ?? ""} size="sm" /></div>
      return <pre className="files-preview-code">{text.data?.text}{text.data?.truncated ? "\n…" : ""}</pre>
    default: return <Placeholder title={t("files.preview.unavailable")} body={t("files.preview.defaultBody")} />
  }
})

export function Placeholder({ title, body, icon: Icon = FileText }: { title: string; body: string; icon?: typeof FileText }) {
  return (
    <div className="files-empty">
      <Icon className="h-5 w-5 text-muted-foreground" />
      <p className="files-empty-title">{title}</p>
      <p className="text-caption text-ink-secondary">{body}</p>
    </div>
  )
}
