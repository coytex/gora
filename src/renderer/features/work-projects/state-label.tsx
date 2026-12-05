import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import type { ChatState } from "./work-projects-model"

/** Quiet state of a project or a chat: «ждёт вас» in the warning colour with a dot, «агент работает» muted. */
export function StateLabel({ state, className }: { state: ChatState; className?: string }) {
  const t = useT()
  if (state === "idle") return null
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-meta", state === "wait" ? "text-warning" : "text-muted-foreground", className)}>
      {state === "wait" && <i aria-hidden className="inline-block h-[5px] w-[5px] rounded-full bg-warning" />}
      {state === "wait" ? t("macDock.workProjects.stateWaiting") : t("macDock.workProjects.stateWorking")}
    </span>
  )
}
