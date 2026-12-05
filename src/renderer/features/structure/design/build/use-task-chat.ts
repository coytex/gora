import { useSetAtom } from "jotai"
import { useCallback, useState } from "react"
import { toast } from "sonner"
import { useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { selectedAgentChatIdAtom } from "../../../agents/atoms"

/** Opens the chat of a build task (the link on a card whose screen is being built): the task's chat id comes from the orchestrator. */
export function useOpenTaskChat() {
  const t = useT()
  const utils = trpc.useUtils()
  const select = useSetAtom(selectedAgentChatIdAtom)
  const [busy, setBusy] = useState(false)
  const open = useCallback(async (taskId: string) => {
    setBusy(true)
    try {
      const task = (await utils.projectOrchestrator.taskDetail.fetch({ taskId })) as { taskChatId?: string } | null
      if (task?.taskChatId) select(task.taskChatId)
      else toast.error(t("structure.designBuild.task.gone"))
    } catch {
      toast.error(t("structure.designBuild.task.gone"))
    } finally {
      setBusy(false)
    }
  }, [select, t, utils])
  return { open, busy }
}
