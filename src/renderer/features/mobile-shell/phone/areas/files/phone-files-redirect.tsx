import { useEffect } from "react"
import { phoneNav, usePhoneTop } from "../../index"
import { filesEntry, rememberedFilesPath } from "./files-steps"

/**
 * The legacy «Файлы» section page on a phone (`#/files`, `phoneNav.openSection("files")`): it turns its own stack entry into the
 * `files` screen, in place, so the screen is what Back and ‹ walk. Renders nothing.
 */
export function PhoneFilesRedirect() {
  const top = usePhoneTop()
  useEffect(() => {
    if (top.kind === "section" && top.section === "files") phoneNav.replace(filesEntry(top.tab, { path: rememberedFilesPath() }))
  }, [top])
  return null
}
