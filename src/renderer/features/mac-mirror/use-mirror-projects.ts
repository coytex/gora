"use client"

import { useMemo } from "react"
import type { MirrorProjectView } from "../../../shared/mac-mirror"
import { trpc } from "../../lib/trpc"

/** Every Mac mirror project by project id (one cheap query shared by the sidebar, the header and the cards). */
export function useMirrorProjects(): ReadonlyMap<string, MirrorProjectView> {
  const query = trpc.macMirror.projects.useQuery(undefined, { staleTime: 30_000, retry: false })
  return useMemo(() => new Map((query.data ?? []).map((view) => [view.projectId, view])), [query.data])
}

export function useMirrorProject(projectId: string | null | undefined): MirrorProjectView | null {
  const all = useMirrorProjects()
  return projectId ? (all.get(projectId) ?? null) : null
}
