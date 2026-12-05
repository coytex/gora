import type { PhoneSegmentProps } from "../../phone-registry"
import { Plus } from "../../../../../icons/gora"
import { useT } from "../../../../../lib/i18n"
import { phoneNav } from "../../phone-nav"
import { DockPanel } from "./dock-panel"

/** «Превью»: the dock's preview (address bar, device, picker, reload) over the whole screen. */
export function PreviewSegment({ projectId, chatId }: PhoneSegmentProps) {
  const t = useT()
  return (
    <div className="gora-pjb">
      <DockPanel tab="preview" projectId={projectId} chatId={chatId} />
      <button type="button" className="gora-pjb-newtask" onClick={() => phoneNav.setSegment("chat")}>
        <Plus size={20} aria-hidden="true" /><span>{t("phoneProject.preview.ask")}</span>
      </button>
    </div>
  )
}

/** «Изменения»: the dock's diff list, commit bar and PR actions over the whole screen. */
export function ChangesSegment({ projectId, chatId }: PhoneSegmentProps) {
  return <div className="gora-pjb"><DockPanel tab="changes" projectId={projectId} chatId={chatId} /></div>
}
