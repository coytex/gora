"use client"

import { useAtomValue } from "jotai"
import { memo, useCallback, useRef, useState } from "react"
import { IconSpinner } from "../../../components/ui/icons"
import { Artifact, FileWarning } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import type { ArtifactMeta } from "../../../../shared/artifacts"
import { ArtifactPanel, ArtifactViewer } from "../../agents/ui/artifact-card"
import { useChatContent } from "./tab-state"
import { useFocusOnRequest } from "./use-focus-on-request"
import { useDock } from "../use-dock"
import { dockV2LayoutAtomFamily } from "../dock-v2-atoms"
import { applicableTabs, railTabs, reconcileTabs, treeTabs } from "../dock-layout-v2"

/**
 * «Артефакт»: the artifact an agent published, in its own tab beside the chat (like Claude's artifact panel). Which
 * one is the chat's record (`artifact` of `gora:dock:chat:v1`), set by the card's «Открыть» as an `artifact` reveal;
 * another card switches the panel. Full screen opens the dialog; × clears the record, which takes the tab away.
 */
export const ArtifactDockTab = memo(function ArtifactDockTab({ chatId, visible }: { chatId: string; visible: boolean }) {
  const t = useT()
  const rootRef = useRef<HTMLDivElement>(null)
  useFocusOnRequest("artifact", rootRef, { chatId })
  const [content, updateContent] = useChatContent(chatId)
  const closePanelTab = useCloseArtifact(chatId)
  const assetId = content.artifact?.assetId ?? null
  const [full, setFull] = useState(false)
  // A new version arrives with its chat card, which makes this query look again at once (artifact-card); the interval is the slow fallback.
  const query = trpc.artifacts.forAsset.useQuery(
    { assetId: assetId ?? "" },
    { enabled: !!assetId, staleTime: 4_000, retry: 1, refetchInterval: visible ? 60_000 : false },
  )
  const artifact = query.data?.artifact as ArtifactMeta | null | undefined
  const close = useCallback(() => {
    updateContent((prev) => ({ ...prev, artifact: { assetId: null } }))
    closePanelTab()
  }, [updateContent, closePanelTab])

  let body
  if (!assetId) {
    body = <Empty text={t("macDock.artifact.empty")} />
  } else if (query.isLoading) {
    body = <div className="flex h-full items-center justify-center"><IconSpinner className="size-4 text-muted-foreground" /></div>
  } else if (artifact === undefined) {
    // The request failed (offline, server restarting): not «gone», and one press tries again
    body = <Empty text={t("macDock.artifact.loadFailed")} warn action={{ label: t("macDock.artifact.retry"), run: () => void query.refetch() }} />
  } else if (!artifact || artifact.versions.length === 0) {
    body = <Empty text={t("macDock.artifact.missing")} warn />
  } else if (full) {
    // The dialog runs the page while it is full screen; the panel's choices (version, source) are shared, so coming back changes nothing
    body = <ArtifactViewer artifact={artifact} initialFull onClose={() => setFull(false)} />
  } else {
    body = <ArtifactPanel key={artifact.id} artifact={artifact} onClose={close} full={false} onToggleFull={() => setFull(true)} />
  }
  return (
    <div ref={rootRef} tabIndex={-1} className="h-full min-h-0 min-w-0 outline-none" data-artifact-tab>
      {body}
    </div>
  )
})

function Empty({ text, warn, action }: { text: string; warn?: boolean; action?: { label: string; run: () => void } }) {
  const Icon = warn ? FileWarning : Artifact
  return (
    <div className="flex h-full items-center justify-center p-4">
      <div className="flex max-w-[260px] flex-col items-center gap-2 text-center text-meta text-muted-foreground">
        <Icon className="size-7" />
        <p>{text}</p>
        {action && (
          <button type="button" onClick={action.run} className="h-6 rounded-md px-2 text-meta text-foreground transition-colors hover:bg-foreground/[0.06]" data-artifact-retry>
            {action.label}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * × of the panel. The tab leaves by itself once the chat's record is cleared (it no longer applies to the chat), so this only
 * decides what happens to the dock: when nothing else is left on screen (judged on the layout the engine draws, folded groups
 * included) the dock is hidden instead of leaving an empty frame.
 */
function useCloseArtifact(chatId: string): () => void {
  const { projectKey, ctx, closeDock } = useDock({ chatId })
  const layout = useAtomValue(dockV2LayoutAtomFamily(projectKey))
  return useCallback(() => {
    const effective = reconcileTabs(layout, applicableTabs({ ...ctx, hasArtifact: true }))
    const remaining = applicableTabs({ ...ctx, hasArtifact: false })
    const left = [...treeTabs(effective.tree), ...effective.rails.flatMap((entry) => railTabs(entry, remaining))].filter((tab) => tab !== "artifact" && remaining.includes(tab))
    if (left.length === 0) closeDock("right")
  }, [ctx, layout, closeDock])
}
