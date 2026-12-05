/**
 * What an agent asks of the preview window while its tab may be closed (src/main/lib/preview-tools): the chat view
 * that is on screen shows the Preview tab and puts the address and device size where the tab starts from. Once the
 * tab is mounted it navigates by itself (local-preview.tsx). A label from `preview_highlight` shows as a note.
 */
import { useSetAtom } from "jotai"
import { useRef } from "react"
import { toast } from "sonner"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { localPreviewUrlAtomFamily, previewViewportAtomFamily } from "../atoms"

export function useAgentPreviewRequests(chatId: string | null, openPreviewTab: () => void): void {
  const t = useT()
  const setUrl = useSetAtom(localPreviewUrlAtomFamily(chatId ?? ""))
  const setViewport = useSetAtom(previewViewportAtomFamily(chatId ?? ""))
  const openRef = useRef(openPreviewTab)
  openRef.current = openPreviewTab
  trpc.previewHost.agentEvents.useSubscription(undefined, {
    enabled: chatId !== null,
    onData: (event) => {
      if (!chatId || event.previewId !== chatId) return
      if (event.kind === "open") {
        if (event.url) setUrl(event.url)
        openRef.current()
      } else if (event.kind === "viewport") {
        setViewport(event.viewport)
      } else if (event.kind === "highlight" && event.label) {
        toast(t("chat.preview.agentNote", { label: event.label }), { duration: event.ms })
      }
    },
  })
}
