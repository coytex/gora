import { Plus } from "../../../../../icons/gora"
import { Logo } from "../../../../../components/ui/logo"
import { openNewProjectDialog } from "../../../../../components/new-project-dialog"
import { useT } from "../../../../../lib/i18n"
import { useWorkProjectsData } from "../../../../work-projects/use-work-projects-data"
import { compareWorkProjects } from "../../../../work-projects/work-projects-model"
import { phoneNav } from "../../phone-nav"
import type { PhoneSheetProps } from "../../phone-registry"
import { PhoneSheetRow } from "../../phone-sheet"
import { projectInitials } from "./format"
import "./home-chats.css"

/** «Новый чат» (the icon in the header of Чаты): with Gora, or in a project (its new-chat form). */
export function NewChatSheet({ close }: PhoneSheetProps) {
  const t = useT()
  const { projects } = useWorkProjectsData()
  const sorted = [...projects].sort(compareWorkProjects)
  return (
    <div className="gora-ps-flush">
      <h2 className="gora-ps-heading">{t("phoneHome.chats.newSheet.title")}</h2>
      <PhoneSheetRow icon={<span className="ghc-lead" data-round="" style={{ width: 32, height: 32 }}><Logo fill="hsl(var(--foreground))" /></span>} onClick={() => { phoneNav.openHubChat(); close() }}>{t("phoneHome.chats.newSheet.gora")}</PhoneSheetRow>
      {sorted.length > 0 && <p className="gora-ps-empty" style={{ textAlign: "left", padding: "12px 16px 4px" }}>{t("phoneHome.chats.newSheet.inProject")}</p>}
      {sorted.map((wp) => (
        <PhoneSheetRow key={wp.project.id} icon={<span className="ghc-lead" style={{ width: 32, height: 32, fontSize: 11 }}>{projectInitials(wp.project.name)}</span>} onClick={() => { phoneNav.openProject(wp.project.id, { chatId: null }); close() }}>{wp.project.name}</PhoneSheetRow>
      ))}
      <PhoneSheetRow icon={<span style={{ display: "inline-flex", width: 32, justifyContent: "center" }}><Plus size={22} /></span>} onClick={() => { close(); openNewProjectDialog() }}>{t("phoneHome.chats.newSheet.project")}</PhoneSheetRow>
    </div>
  )
}
