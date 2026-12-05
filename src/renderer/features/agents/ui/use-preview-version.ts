"use client"

import { useCallback, useState } from "react"
import { toast } from "sonner"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import type { VersionStatusLike } from "./preview-version-lib"

export type VersionConflict = { fingerprint: string; files: string[] } | null

export interface PreviewVersionHandle {
  /** null until the first answer (and for a role without the projects area). */
  status: VersionStatusLike | null
  pending: boolean
  /** The last «Принять» ran into the main site's changes (cleared by the next change of the chat's files). */
  conflict: VersionConflict
  accept: () => void
  reject: () => void
  reopen: () => void
}

/**
 * The open chat's version of the site: what its own copy changed against the main site (polled while the preview is
 * open, so the label and the automatic refresh follow the agent) and the «Принять / Отклонить» actions.
 */
export function usePreviewVersion(chatId: string, options: { onAccepted?: () => void } = {}): PreviewVersionHandle {
  const t = useT()
  const utils = trpc.useUtils()
  const [conflict, setConflict] = useState<VersionConflict>(null)
  const query = trpc.previewVersion.status.useQuery(
    { chatId },
    {
      retry: false,
      // A chat without its own copy never changes: ask rarely. A copy is polled while the agent may be working on it.
      refetchInterval: (state) => (state.state.status === "error" ? 15_000 : state.state.data && !state.state.data.hasCopy ? 15_000 : 3_000),
    },
  )
  const refresh = useCallback(() => utils.previewVersion.status.invalidate({ chatId }), [utils, chatId])
  const status = query.data ?? null

  const acceptMutation = trpc.previewVersion.accept.useMutation({
    onSuccess: (result) => {
      if (result.ok) {
        void refresh()
        setConflict(null)
        toast.success(t("chat.preview.version.acceptedToast"))
        options.onAccepted?.()
        return
      }
      if (result.code === "conflict") {
        void refresh()
        setConflict({ fingerprint: status?.fingerprint ?? "", files: result.conflicts ?? [] })
        return
      }
      void refresh()
      if (result.code === "made-up") toast.error(t("chat.preview.results.acceptBlocked"))
      else if (result.code === "main-dirty") toast.error(t("chat.preview.version.mainDirty"))
      else if (result.code === "nothing") toast.message(t("chat.preview.version.nothingToAccept"))
      else toast.error(t("chat.preview.version.acceptFailed"))
    },
    onError: (error) => toast.error(error.message),
  })
  const rejectMutation = trpc.previewVersion.reject.useMutation({ onSuccess: () => void refresh(), onError: (error) => toast.error(error.message) })
  const reopenMutation = trpc.previewVersion.reopen.useMutation({ onSuccess: () => void refresh(), onError: (error) => toast.error(error.message) })

  // A conflict stands while the chat's version has not taken in the main site's changes (the agent's merge does that);
  // it is not tied to the file fingerprint, which moves when the accept saves the chat's loose files and when a merge is tried.
  const liveConflict = conflict && status && status.state === "version" && status.behind > 0 ? conflict : null

  return {
    status,
    pending: acceptMutation.isPending || rejectMutation.isPending || reopenMutation.isPending,
    conflict: liveConflict,
    accept: () => acceptMutation.mutate({ chatId }),
    reject: () => rejectMutation.mutate({ chatId }),
    reopen: () => reopenMutation.mutate({ chatId }),
  }
}
