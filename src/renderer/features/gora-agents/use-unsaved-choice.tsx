import { useCallback, useRef, useState, type ReactNode } from "react"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../components/ui/alert-dialog"
import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"

export type UnsavedChoice = "save" | "discard" | "cancel"

/** «Сохранить изменения?» with three ways out. `ask()` resolves with the choice; render `dialog` once. */
export function useUnsavedChoice(): { ask: () => Promise<UnsavedChoice>; dialog: ReactNode } {
  const t = useT()
  const [open, setOpen] = useState(false)
  const resolver = useRef<((choice: UnsavedChoice) => void) | null>(null)
  const ask = useCallback(() => new Promise<UnsavedChoice>((resolve) => { resolver.current = resolve; setOpen(true) }), [])
  const settle = (choice: UnsavedChoice) => {
    setOpen(false)
    resolver.current?.(choice)
    resolver.current = null
  }
  const dialog = (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && resolver.current) settle("cancel") }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("goraAgents.editor.unsavedTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="mt-2">{t("goraAgents.editor.unsavedDescription")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => settle("cancel")}>{t("common.cancel")}</AlertDialogCancel>
          <Button variant="outline" onClick={() => settle("discard")}>{t("goraAgents.editor.unsavedDiscard")}</Button>
          <AlertDialogAction autoFocus onClick={() => settle("save")}>{t("goraAgents.page.save")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { ask, dialog }
}
