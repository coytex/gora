"use client"

import { useAtom } from "jotai"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { useT } from "../../lib/i18n"
import { PassportForm } from "./passport-form"
import { passportDialogProjectIdAtom } from "./passport-atoms"

/** «Паспорт» of the project, opened from a result card or the feed. */
export function PassportDialog() {
  const t = useT()
  const [projectId, setProjectId] = useAtom(passportDialogProjectIdAtom)
  return (
    <Dialog open={projectId !== null} onOpenChange={(open) => (open ? undefined : setProjectId(null))}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("chat.preview.passport.title")}</DialogTitle>
          <DialogDescription>{t("chat.preview.passport.subtitle")}</DialogDescription>
        </DialogHeader>
        {projectId ? <PassportForm projectId={projectId} onSaved={() => setProjectId(null)} /> : null}
      </DialogContent>
    </Dialog>
  )
}
