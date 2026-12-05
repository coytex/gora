"use client"

import type { MirrorProjectView } from "../../../shared/mac-mirror"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { useMirrorProject } from "./use-mirror-projects"

/** The tooltip of a mirror project: the Mac folder it copies, and when finished work last reached it. */
export function mirrorTitle(view: MirrorProjectView, t: (key: string, params?: Record<string, string | number>) => string, formatWhen: (ms: number) => string = (ms) => new Date(ms).toLocaleString()): string {
  const last = view.lastAppliedAt ? t("chat.macMirror.lastApplied", { when: formatWhen(view.lastAppliedAt) }) : t("chat.macMirror.neverApplied")
  return `${t("chat.macMirror.badgeTitle", { root: view.macRoot })}\n${last}`
}

/** «Зеркало Mac»: a quiet label on a project that is a copy of a Mac folder (nothing for any other project). */
export function MacMirrorBadge({ projectId, className }: { projectId: string; className?: string }) {
  const t = useT()
  const mirror = useMirrorProject(projectId)
  if (!mirror) return null
  return (
    <span
      className={cn("inline-flex flex-shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-meta font-normal text-muted-foreground", className)}
      title={mirrorTitle(mirror, t)}
      data-testid="mac-mirror-badge"
    >
      {t("chat.macMirror.badge")}
    </span>
  )
}
