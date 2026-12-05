import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from "../../../ui/alert-dialog"
import { useT } from "../../../../lib/i18n"

interface DeleteServerConfirmProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  serverName: string
  onConfirm: () => void
  isDeleting?: boolean
}

export function DeleteServerConfirm({
  open,
  onOpenChange,
  serverName,
  onConfirm,
  isDeleting = false,
}: DeleteServerConfirmProps) {
  const t = useT()
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("uiMisc.mcpServer.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("uiMisc.mcpServer.deleteBody", { name: serverName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>{t("uiMisc.mcpServer.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={onConfirm}
            disabled={isDeleting}
            className="bg-red-600 hover:bg-red-700 text-white"
          >
            {isDeleting ? t("uiMisc.mcpServer.deleting") : t("uiMisc.mcpServer.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
