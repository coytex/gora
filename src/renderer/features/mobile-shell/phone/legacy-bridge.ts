/**
 * The phone stack is the source of truth; the unchanged desktop views (the hub chat, project chats, section pages, Settings)
 * still read jotai atoms. This bridge keeps the two in step:
 *   stack -> atoms: the top entry writes `rootView`, `dashboardSection`, `desktopView`, `selectedProject`, `selectedChatId`...
 *   atoms -> stack: a legacy component that moves itself (opens a created chat, an «open memory» link, archives the open chat)
 *                   becomes a push/replace/close on the stack, so Back still walks it.
 */
import { useEffect } from "react"
import {
  dashboardSectionAtom,
  desktopViewAtom,
  rootViewAtom,
  selectedAgentChatIdAtom,
  selectedDraftIdAtom,
  selectedProjectAtom,
  showNewChatFormAtom,
} from "../../agents/atoms"
import { appStore } from "../../../lib/jotai-store"
import { phoneNav, phoneNavAtom } from "./phone-nav"
import { sameRoute, sectionTab, topOf, type PhoneEntry } from "./phone-model"

type SelectedProjectValue = ReturnType<typeof readProject>
const readProject = () => appStore.get(selectedProjectAtom)

const projectCache = new Map<string, NonNullable<SelectedProjectValue>>()
let applying = false

async function resolveProject(id: string): Promise<NonNullable<SelectedProjectValue> | null> {
  const cached = projectCache.get(id)
  if (cached) return cached
  const current = readProject()
  if (current && current.id === id) { projectCache.set(id, current); return current }
  try {
    const { trpcClient } = await import("../../../lib/trpc")
    const rows = (await trpcClient.projects.list.query()) as Array<{ id: string; name: string; path: string; gitRemoteUrl?: string | null; gitProvider?: string | null; gitOwner?: string | null; gitRepo?: string | null }>
    const row = rows.find((r) => r.id === id)
    if (!row) return null
    const project = { id: row.id, name: row.name, path: row.path, gitRemoteUrl: row.gitRemoteUrl ?? null, gitProvider: row.gitProvider ?? null, gitOwner: row.gitOwner ?? null, gitRepo: row.gitRepo ?? null } as NonNullable<SelectedProjectValue>
    projectCache.set(id, project)
    return project
  } catch {
    return null
  }
}

/** The project of a project entry, from the atoms or the server list. */
export const resolvePhoneProject = resolveProject

function writeAtoms(entry: PhoneEntry, project?: NonNullable<SelectedProjectValue>) {
  applying = true
  try {
    switch (entry.kind) {
      case "chat":
        appStore.set(desktopViewAtom, null)
        appStore.set(rootViewAtom, "dashboard")
        appStore.set(dashboardSectionAtom, "chat")
        break
      case "section":
        appStore.set(desktopViewAtom, null)
        appStore.set(rootViewAtom, "dashboard")
        appStore.set(dashboardSectionAtom, entry.section)
        break
      case "view":
        appStore.set(desktopViewAtom, entry.view)
        break
      case "project":
        if (!project) break
        appStore.set(desktopViewAtom, null)
        appStore.set(rootViewAtom, "workspace")
        appStore.set(selectedProjectAtom, project)
        appStore.set(selectedAgentChatIdAtom, entry.chatId)
        appStore.set(selectedDraftIdAtom, null)
        appStore.set(showNewChatFormAtom, entry.chatId === null)
        break
      default:
        break
    }
  } finally {
    applying = false
  }
}

/** What the atoms say the legacy views show now, as a stack entry; "list" is the old projects page (no phone place). */
export function deriveEntry(tab: PhoneEntry["tab"]): PhoneEntry | "list" {
  const view = appStore.get(desktopViewAtom)
  if (view) return { kind: "view", tab, view }
  if (appStore.get(rootViewAtom) === "dashboard") {
    const section = appStore.get(dashboardSectionAtom)
    return section === "chat" ? { kind: "chat", tab } : { kind: "section", tab: sectionTab(section), section }
  }
  const project = readProject()
  const chatId = appStore.get(selectedAgentChatIdAtom)
  if (project && chatId) return { kind: "project", tab, projectId: project.id, chatId, segment: "chat", sub: null }
  if (project && (appStore.get(selectedDraftIdAtom) || appStore.get(showNewChatFormAtom))) return { kind: "project", tab, projectId: project.id, chatId: null, segment: "chat", sub: null }
  return "list"
}

const LEGACY_KINDS = new Set(["chat", "section", "view", "project"])
export const isLegacyEntry = (entry: PhoneEntry) => LEGACY_KINDS.has(entry.kind)

/** Mount once inside the phone stage. */
export function useLegacyBridge() {
  // stack -> atoms
  useEffect(() => {
    let disposed = false
    let lastKey = ""
    const sync = () => {
      const entry = topOf(appStore.get(phoneNavAtom))
      if (!isLegacyEntry(entry)) return
      const key = JSON.stringify(entry.kind === "project" ? { ...entry, segment: "chat", sub: null } : entry)
      if (key === lastKey) return
      lastKey = key
      if (entry.kind === "project") {
        const known = readProject()
        if (known && known.id === entry.projectId) { projectCache.set(known.id, known); writeAtoms(entry, known) }
        else void resolveProject(entry.projectId).then((project) => {
          if (disposed) return
          const still = topOf(appStore.get(phoneNavAtom))
          if (project && still.kind === "project" && still.projectId === entry.projectId) writeAtoms(entry, project)
          else if (!project) phoneNav.close()
        })
      } else writeAtoms(entry)
    }
    sync()
    const off = appStore.sub(phoneNavAtom, sync)
    return () => { disposed = true; off() }
  }, [])

  // atoms -> stack
  useEffect(() => {
    const onAtoms = () => {
      if (applying) return
      const top = topOf(appStore.get(phoneNavAtom))
      const derived = deriveEntry(top.tab)
      if (derived === "list") {
        // The project's last chat went away (archived): there is no phone screen for the old projects page
        if (top.kind === "project") phoneNav.close()
        return
      }
      if (sameRoute(top, derived)) return
      if (top.kind === "project" && derived.kind === "project" && top.projectId === derived.projectId) phoneNav.replace({ ...derived, segment: top.segment })
      else phoneNav.push(derived)
    }
    const offs = [rootViewAtom, dashboardSectionAtom, desktopViewAtom, selectedProjectAtom, selectedAgentChatIdAtom, selectedDraftIdAtom, showNewChatFormAtom].map((a) => appStore.sub(a as never, onAtoms))
    return () => { for (const off of offs) off() }
  }, [])
}
