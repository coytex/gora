import type { ReactNode } from "react"
import { ContentErrorBoundary } from "../../agents/ui/content-error-boundary"
import { isLegacyEntry, useLegacyBridge } from "./legacy-bridge"
import type { PhoneEntry } from "./phone-model"
import { usePhoneTop } from "./phone-nav"
import { getPhoneProjectFrame, getPhoneScreen, getPhoneSegment, getPhoneTab } from "./phone-registry"
import { useT } from "../../../lib/i18n"
import { usePhoneRegistry } from "./use-phone-registry"

function Missing({ what }: { what: string }) {
  const t = useT()
  return <div className="gora-phone-missing" role="status">{t("phoneShell.missing", { what })}</div>
}

function Native({ entry }: { entry: PhoneEntry }) {
  if (entry.kind === "tab") {
    const Tab = getPhoneTab(entry.tab)
    return Tab ? <Tab /> : <Missing what={entry.tab} />
  }
  if (entry.kind === "screen") {
    const def = getPhoneScreen(entry.id)
    return def ? <def.component params={entry.params ?? {}} entry={entry} /> : <Missing what={entry.id} />
  }
  if (entry.kind === "project" && entry.segment !== "chat") {
    const Segment = getPhoneSegment(entry.segment)
    return Segment ? <Segment projectId={entry.projectId} chatId={entry.chatId} sub={entry.sub ?? null} /> : <Missing what={entry.segment} />
  }
  return null
}

/**
 * The phone's content area. The unchanged desktop content (`legacy`: AgentsContent) stays mounted the whole time and is only
 * hidden while a tab root, a registered screen or a non-chat project segment is on top, so a streaming chat is never torn down.
 * What is on top comes from the nav stack (phone-nav.ts); useLegacyBridge keeps the old atoms in step with it.
 */
export function PhoneStage({ legacy }: { legacy: ReactNode }) {
  useLegacyBridge()
  usePhoneRegistry()
  const top = usePhoneTop()
  const legacyVisible = isLegacyEntry(top) && !(top.kind === "project" && top.segment !== "chat")
  const Frame = top.kind === "project" ? getPhoneProjectFrame() : null
  return (
    <div className="gora-phone-stage" data-phone-stage="" data-top={top.kind}>
      {top.kind === "project" && Frame && <Frame entry={top} />}
      <div className="gora-phone-body">
        <div className="gora-phone-legacy" hidden={!legacyVisible}>{legacy}</div>
        {!legacyVisible && (
          <div className="gora-phone-screen" data-screen={top.kind === "tab" ? top.tab : top.kind === "screen" ? top.id : top.kind === "project" ? top.segment : top.kind}>
            <ContentErrorBoundary resetKey={JSON.stringify(top)}><Native entry={top} /></ContentErrorBoundary>
          </div>
        )}
      </div>
    </div>
  )
}
