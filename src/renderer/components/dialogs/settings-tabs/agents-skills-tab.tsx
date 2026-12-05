import { SettingsCollectionFrame, CollectionDetail, CollectionEmpty, CollectionListEmpty, CollectionGroup, CollectionItem, CollectionList, findCollectionItem, useCollectionGuard, useGuardedCollectionSelection, useSettingsDraft, collectionRuntimeAccess, SettingsRuntimeBoundary, type CollectionSelection } from "../../../features/settings/settings-collection"
import { SettingsGroup, SettingsRow, SettingsSection, SettingsStatus } from "../../../features/settings/settings-layout"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { useEffect, useMemo, useRef, useState, useCallback } from "react"
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server"
import { useListKeyboardNav } from "./use-list-keyboard-nav"
import { useAtomValue } from "jotai"
import { selectedProjectAtom, settingsSkillsSidebarWidthAtom } from "../../../features/agents/atoms"
import { trpc, type RendererRouter } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { AgentCard, Plus, Trash2, Download, Loader2 } from "../../../icons/gora"
import { MarkdownIcon, CodeIcon } from "../../ui/icons"
import { Input } from "../../ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import { Textarea } from "../../ui/textarea"
import { Button, buttonVariants } from "../../ui/button"
import { IconAction } from "../../ui/icon-action"
import { ChatMarkdownRenderer } from "../../chat-markdown-renderer"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from "../../ui/alert-dialog"
import { confirmDialog, promptDialog } from "../../ui/confirm-dialog"
import { toast } from "sonner"
import { useT, useIntlLocale, translate } from "../../../lib/i18n"
import { AgentToolsCard, AgentToolsFooterRow } from "./agent-tools-card"

// --- Unified Item Type ---
interface UnifiedItem {
  id: string
  kind: "skill" | "command"
  name: string
  description: string
  source: "user" | "project" | "plugin"
  pluginName?: string
  path: string
  content: string
  argumentHint?: string
  aliases?: string[]
}

// --- Detail Panel (Editable) ---
function ItemDetail({ item, onSave, onDelete, isSaving }: {
  item: UnifiedItem
  onSave: (data: { description: string; content: string }) => void
  onDelete?: () => void
  isSaving: boolean
}) {
  const t = useT()
  const [description, setDescription] = useState(item.description)
  const [content, setContent] = useState(item.content)
  const [viewMode, setViewMode] = useState<"rendered" | "editor">("rendered")

  const isReadOnly = item.source === "plugin"
  const agentsOfSkill = useSkillAgents()

  // Reset local state when item changes
  useEffect(() => {
    setDescription(item.description)
    setContent(item.content)
    setViewMode("rendered")
  }, [item.id])

  const hasChanges = description !== item.description || content !== item.content

  const handleSave = useCallback(() => {
    if (description !== item.description || content !== item.content) onSave({ description, content })
  }, [description, content, item.description, item.content, onSave])

  useSettingsDraft(`skills:${item.id}`, !isReadOnly && hasChanges)

  const handleToggleViewMode = useCallback(() => {
    setViewMode((prev) => prev === "rendered" ? "editor" : "rendered")
  }, [])

  const markdownToggleLabel = viewMode === "rendered" ? t("settingsAgents.skills.editMarkdown") : t("settingsAgents.skills.previewMarkdown")
  const deleteLabel = item.kind === "skill" ? t("settingsAgents.skills.deleteSkill") : t("settingsAgents.skills.deleteCommand")
  const kindLabel = item.kind === "skill" ? t("settingsAgents.skills.kindSkill") : t("settingsAgents.skills.kindCommand")
  const sourceLabel = item.source === "plugin" ? (item.pluginName ? t("settingsAgents.skills.sourcePluginNamed", { name: item.pluginName }) : t("settingsAgents.skills.sourcePlugin")) : item.source === "project" ? t("settingsAgents.shared.project") : t("settingsAgents.shared.user")

  return (
    <CollectionDetail
      dirty={!isReadOnly && hasChanges}
      title={item.name}
      badge={kindLabel}
      description={sourceLabel}
      actions={!isReadOnly && hasChanges ? <Button size="sm" onClick={handleSave} disabled={isSaving}>{isSaving ? t("settingsAgents.shared.saving") : t("common.save")}</Button> : undefined}
    >
      <SettingsSection title={t("settingsAgents.shared.params")}>
        <SettingsGroup>
          <SettingsRow label={t("settingsAgents.shared.description")} description={t("settingsAgents.skills.descriptionHint")} htmlFor="skill-description">
            {isReadOnly
              ? <span className="text-caption text-foreground">{item.description || <span className="text-muted-foreground">{t("settingsAgents.skills.noDescription")}</span>}</span>
              : <Input id="skill-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={item.kind === "skill" ? t("settingsAgents.skills.descriptionPlaceholderSkill") : t("settingsAgents.skills.descriptionPlaceholderCommand")} />}
          </SettingsRow>
          {item.kind === "skill" && (agentsOfSkill[item.name]?.length ?? 0) > 0 && (
            <SettingsRow label={t("goraAgents.usedBy")}>
              <span className="text-caption text-foreground" data-skill-agents="">{agentsOfSkill[item.name]!.map((agent) => agent.name).join(", ")}</span>
            </SettingsRow>
          )}
          <SettingsRow label={t("settingsAgents.skills.usage")} description={item.kind === "skill" ? t("settingsAgents.skills.usageSkill") : t("settingsAgents.skills.usageCommand")}>
            <code className="settings-collection-mono">{item.kind === "skill" ? `@${item.name}` : `/${item.name}`}</code>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title={t("settingsAgents.shared.instructions")}
        description={isReadOnly ? t("settingsAgents.skills.instructionsReadOnly") : t("settingsAgents.skills.instructionsHint")}
        actions={!isReadOnly ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={handleToggleViewMode} aria-label={markdownToggleLabel}>
                {viewMode === "rendered" ? <CodeIcon className="h-4 w-4" /> : <MarkdownIcon className="h-4 w-4" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{markdownToggleLabel}</TooltipContent>
          </Tooltip>
        ) : undefined}
      >
        {viewMode === "rendered" || isReadOnly ? (
          <div className={cn("settings-card", !isReadOnly && "settings-collection-preview")} onClick={isReadOnly ? undefined : handleToggleViewMode}>
            {content ? <ChatMarkdownRenderer content={content} size="sm" /> : <p className="text-caption text-muted-foreground">{t("settingsAgents.skills.noInstructions")}</p>}
          </div>
        ) : (
          <Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={16} className="font-mono resize-y" placeholder={item.kind === "skill" ? t("settingsAgents.skills.instructionsPlaceholderSkill") : t("settingsAgents.skills.instructionsPlaceholderCommand")} autoFocus />
        )}
      </SettingsSection>

      {!isReadOnly && onDelete && (
        <SettingsSection title={t("settingsAgents.skills.deleteSection")}>
          <SettingsGroup>
            <SettingsRow label={deleteLabel} description={t("settingsAgents.skills.deleteFileNote")}>
              <IconAction label={deleteLabel} danger onClick={onDelete}><Trash2 aria-hidden="true" className="h-4 w-4" /></IconAction>
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>
      )}
    </CollectionDetail>
  )
}

// --- Create Form ---
function CreateItemForm({ onCreated, onCancel, isSaving, hasProject, projectName }: {
  onCreated: (data: { name: string; description: string; content: string; source: "user" | "project"; kind: "skill" | "command" }) => void
  onCancel: () => void
  isSaving: boolean
  hasProject: boolean
  projectName?: string
}) {
  const t = useT()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [content, setContent] = useState("")
  const [source, setSource] = useState<"user" | "project">("user")
  const [kind, setKind] = useState<"skill" | "command">("skill")

  const dirty = Boolean(name || description || content)
  useSettingsDraft("skills:create", dirty)

  const canSave = name.trim().length > 0

  return (
    <CollectionDetail
      dirty={dirty}
      title={kind === "skill" ? t("settingsAgents.skills.newSkill") : t("settingsAgents.skills.newCommand")}
      description={kind === "skill" ? t("settingsAgents.skills.newSkillHint") : t("settingsAgents.skills.newCommandHint")}
      actions={<>
        <Button variant="ghost" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button size="sm" onClick={() => onCreated({ name, description, content, source, kind })} disabled={!canSave || isSaving}>{isSaving ? t("settingsAgents.shared.creating") : t("common.create")}</Button>
      </>}
    >
      <SettingsGroup>
        <SettingsRow label={t("settingsAgents.skills.type")}>
          <Select value={kind} onValueChange={(v) => setKind(v as "skill" | "command")}>
            <SelectTrigger aria-label={t("settingsAgents.skills.type")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="skill">{t("settingsAgents.skills.typeSkillOption")}</SelectItem>
              <SelectItem value="command">{t("settingsAgents.skills.typeCommandOption")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={t("settingsAgents.shared.name")} description={t("settingsAgents.shared.nameHint")} htmlFor="skill-create-name">
          <Input id="skill-create-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "skill" ? "my-skill" : "my-command"} autoFocus />
        </SettingsRow>
        <SettingsRow label={t("settingsAgents.shared.description")} htmlFor="skill-create-description">
          <Input id="skill-create-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={kind === "skill" ? t("settingsAgents.skills.purposeSkill") : t("settingsAgents.skills.purposeCommand")} />
        </SettingsRow>
        {hasProject && (
          <SettingsRow label={t("settingsAgents.shared.scope")} description={source === "user" ? t("settingsAgents.shared.scopeUser") : (kind === "skill" ? t("settingsAgents.skills.scopeProjectSkills") : t("settingsAgents.skills.scopeProjectCommands"))}>
            <Select value={source} onValueChange={(v) => setSource(v as "user" | "project")}>
              <SelectTrigger aria-label={t("settingsAgents.shared.scope")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="user">{t("settingsAgents.shared.user")}</SelectItem>
                <SelectItem value="project">{projectName ? t("settingsAgents.skills.projectNamed", { name: projectName }) : t("settingsAgents.shared.project")}</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
        )}
        <SettingsRow label={t("settingsAgents.shared.instructions")} description={t("settingsAgents.skills.instructionsHintShort")} stacked htmlFor="skill-create-content">
          <Textarea id="skill-create-content" value={content} onChange={(e) => setContent(e.target.value)} rows={12} className="font-mono resize-y" placeholder={kind === "skill" ? t("settingsAgents.skills.instructionsPlaceholderSkill") : t("settingsAgents.skills.instructionsPlaceholderCommand")} />
        </SettingsRow>
      </SettingsGroup>
    </CollectionDetail>
  )
}

// --- Sidebar List Item ---
/** The system agents that attach each skill (name → agents), for the badge «Используется агентами». */
function useSkillAgents(): Record<string, Array<{ id: string; slug: string; name: string }>> {
  return trpc.goraAgents.skillUsage.useQuery(undefined, { staleTime: 30_000, retry: false }).data ?? {}
}

function SidebarListItem({ item, isSelected, onSelect }: { item: UnifiedItem; isSelected: boolean; onSelect: (id: string) => void }) {
  const t = useT()
  const agents = useSkillAgents()
  const used = item.kind === "skill" ? agents[item.name] : undefined
  return (
    <CollectionItem
      id={item.id}
      selected={isSelected}
      onSelect={onSelect}
      leading={<span className={item.kind === "command" ? "text-orange-500/80" : "text-blue-500/80"}>{item.kind === "command" ? "/" : "@"}</span>}
      title={item.name}
      subtitle={item.description || undefined}
      trailing={used?.length ? <span className="inline-flex text-muted-foreground" title={`${t("goraAgents.usedBy")}: ${used.map((agent) => agent.name).join(", ")}`} data-skill-used-by-agents=""><AgentCard className="h-3.5 w-3.5" aria-label={t("goraAgents.usedBy")} /></span> : undefined}
    />
  )
}

// --- Install a skill from a GitHub link: a pinned row under the list ---
type InstallSkillInput = inferRouterInputs<RendererRouter>["skills"]["installFromUrl"]
type InstallSkillResult = inferRouterOutputs<RendererRouter>["skills"]["installFromUrl"]

const GITHUB_OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/
const GITHUB_REPO = /^[A-Za-z0-9._-]{1,100}$/
const GITHUB_REF = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/

/**
 * The links the installer reads: owner/repo, github.com/<o>/<r> (with .git, a
 * trailing slash, …/tree/<ref>/<path> or …/blob/<ref>/<path>/SKILL.md) and
 * raw.githubusercontent.com SKILL.md links. A mirror of parseSkillSource in
 * src/main/lib/agent-skills/install-skill.ts, which the renderer cannot import.
 */
export function isSkillLink(link: string): boolean {
  const text = link.trim().replace(/\/+$/, "")
  const short = /^([^/\s:]+)\/([^/\s:]+)$/.exec(text)
  if (short) return isSkillSource(short[1], short[2])
  let url: URL
  let parts: string[]
  try {
    url = new URL(/^(www\.)?github\.com\//i.test(text) ? `https://${text}` : text)
    parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent)
  } catch {
    return false
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false
  if (url.hostname === "github.com" || url.hostname === "www.github.com") {
    const [owner, repo, kind, ref, ...path] = parts
    if (kind === undefined) return isSkillSource(owner, repo)
    if (kind === "tree" && ref) return isSkillSource(owner, repo, ref, path)
    if (kind === "blob" && ref) return isSkillMd(path) && isSkillSource(owner, repo, ref, path.slice(0, -1))
  } else if (url.hostname === "raw.githubusercontent.com") {
    // Raw links name the branch directly or as refs/heads/<branch> (refs/tags/<tag>).
    const [owner, repo, ...rest] = parts
    const at = rest[0] === "refs" && (rest[1] === "heads" || rest[1] === "tags") ? 2 : 0
    const path = rest.slice(at + 1)
    if (rest[at]) return isSkillMd(path) && isSkillSource(owner, repo, rest[at], path.slice(0, -1))
  }
  return false
}

function isSkillMd(path: string[]): boolean {
  return path.at(-1)?.toLowerCase() === "skill.md"
}

function isSkillSource(owner?: string, repo?: string, ref?: string, path: string[] = []): boolean {
  const name = repo?.replace(/\.git$/i, "")
  if (!owner || !name || !GITHUB_OWNER.test(owner) || !GITHUB_REPO.test(name) || /^\.+$/.test(name)) return false
  if (ref !== undefined && !GITHUB_REF.test(ref)) return false
  return !path.some((part) => part === "." || part === ".." || /[\\/\0]/.test(part))
}

/**
 * Ask for a link, then for the skill when the link holds several and before
 * replacing an installed one. Null when the owner cancels; install errors throw.
 */
export async function installSkillFromLink(
  install: (input: InstallSkillInput) => Promise<InstallSkillResult>,
): Promise<Extract<InstallSkillResult, { status: "installed" }> | null> {
  const url = await promptDialog({
    title: translate("settingsAgents.skills.install.title"),
    description: translate("settingsAgents.skills.install.description"),
    placeholder: "https://github.com/…",
    confirmText: translate("settingsAgents.skills.install.confirm"),
    validate: (value) => isSkillLink(value) ? null : translate("settingsAgents.skills.install.invalidLink"),
  })
  if (!url) return null
  let input: InstallSkillInput = { url: url.trim() }
  let result = await install(input)
  if (result.status === "choose") {
    const names = result.candidates.map((candidate) => candidate.name)
    const name = await promptDialog({
      title: translate("settingsAgents.skills.install.chooseTitle"),
      description: translate("settingsAgents.skills.install.chooseDescription", { names: names.join(", ") }),
      placeholder: names[0],
      confirmText: translate("settingsAgents.skills.install.confirm"),
      validate: (value) => names.includes(value.trim().toLowerCase()) ? null : translate("settingsAgents.skills.install.chooseInvalid", { names: names.join(", ") }),
    })
    if (!name) return null
    input = { ...input, name: name.trim() }
    result = await install(input)
  }
  if (result.status === "exists") {
    const replace = await confirmDialog({
      title: translate("settingsAgents.skills.install.replaceTitle", { name: result.name }),
      description: translate("settingsAgents.skills.install.replaceDescription"),
      confirmText: translate("settingsAgents.skills.install.replaceConfirm"),
      destructive: true,
    })
    if (!replace) return null
    result = await install({ ...input, replace: true })
  }
  return result.status === "installed" ? result : null
}

function InstallSkillFooter() {
  const t = useT()
  const utils = trpc.useUtils()
  const installMutation = trpc.skills.installFromUrl.useMutation()

  const handleInstall = async () => {
    try {
      const result = await installSkillFromLink((input) => installMutation.mutateAsync(input))
      if (!result) return
      toast.success(t("settingsAgents.skills.install.done"), { description: result.name })
      // This list and the @-mention list of the chat input.
      await Promise.all([utils.skills.list.invalidate(), utils.skills.listEnabled.invalidate()])
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.skills.install.failed")
      toast.error(t("settingsAgents.skills.install.failed"), { description: message })
    }
  }

  return (
    <SettingsRow label={t("settingsAgents.skills.install.rowLabel")} description={t("settingsAgents.skills.install.rowDescription")}>
      <Button size="sm" variant="outline" onClick={handleInstall} disabled={installMutation.isPending}>
        {installMutation.isPending ? t("settingsAgents.skills.install.installing") : t("settingsAgents.skills.install.button")}
      </Button>
    </SettingsRow>
  )
}

// --- Superpowers install/update: a pinned row under the list ---
function SuperpowersFooter() {
  const t = useT()
  const intlLocale = useIntlLocale()
  const { target } = useRuntimeTarget()
  const utils = trpc.useUtils()
  const { data: status } = trpc.superpowers.status.useQuery(undefined, {
    staleTime: 60_000,
    enabled: collectionRuntimeAccess(target) === "ready",
  })
  const updateMutation = trpc.superpowers.update.useMutation({
    onSuccess: (res) => {
      if (res.success) toast.success(res.action === "cloned" ? t("settingsAgents.skills.superpowers.installed") : t("settingsAgents.skills.superpowers.updated"))
      else toast.error(t("settingsAgents.skills.superpowers.updateFailed"), { description: res.message })
      utils.superpowers.status.invalidate()
    },
    onError: (e) => toast.error(t("settingsAgents.skills.superpowers.updateFailed"), { description: e.message }),
  })

  const installed = !!status?.installed
  // Offered only once it is installed (to update it); nobody is asked to install it.
  if (!installed) return null
  const updatedAt = status?.updatedAt ? new Date(status.updatedAt).toLocaleDateString(intlLocale) : null

  return (
    <SettingsRow label="Superpowers" description={installed ? (updatedAt ? t("settingsAgents.skills.superpowers.installedUpdated", { date: updatedAt }) : t("settingsAgents.skills.superpowers.installedOnly")) : t("settingsAgents.skills.superpowers.notInstalled")}>
      <IconAction label={installed ? t("settingsAgents.skills.superpowers.update") : t("settingsAgents.skills.superpowers.install")} onClick={() => updateMutation.mutate()} disabled={updateMutation.isPending}>
        {updateMutation.isPending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
      </IconAction>
    </SettingsRow>
  )
}

// --- Main Component ---
export function AgentsSkillsTab(props: { embedded?: boolean; initialSelection?: CollectionSelection } = {}) {
  const { target } = useRuntimeTarget()
  const access = collectionRuntimeAccess(target)
  return <SettingsRuntimeBoundary access={access}><AgentsSkillsTabContent {...props} /></SettingsRuntimeBoundary>
}

function AgentsSkillsTabContent({ initialSelection: requestedSelection }: { embedded?: boolean; initialSelection?: CollectionSelection }) {
  const t = useT()
  const { rootRef, confirmDiscard } = useCollectionGuard()
  const initialSelection = useGuardedCollectionSelection(requestedSelection, confirmDiscard)
  const { target } = useRuntimeTarget()
  const runtimeReady = collectionRuntimeAccess(target) === "ready"
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const selectItem = useCallback(async (id: string) => {
    if (id === selectedItemId || await confirmDiscard()) { setSelectedItemId(id); setShowAddForm(false); setShowAgentTools(false) }
  }, [selectedItemId, confirmDiscard])
  const [searchQuery, setSearchQuery] = useState("")
  const [showAddForm, setShowAddForm] = useState(false)
  const [showAgentTools, setShowAgentTools] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Focus search on "/" hotkey
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
        if (!searchInputRef.current?.getClientRects().length) return
        e.preventDefault()
        searchInputRef.current.focus()
      }
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [])

  const currentProject = useAtomValue(selectedProjectAtom)
  const routedProject = trpc.projects.get.useQuery(
    { id: initialSelection?.projectId ?? "" },
    { enabled: runtimeReady && Boolean(initialSelection?.projectId && initialSelection.projectId !== currentProject?.id) },
  )
  const selectedProject = initialSelection?.projectId && initialSelection.projectId !== currentProject?.id
    ? routedProject.data ?? undefined
    : currentProject

  // Fetch skills
  const { data: skills = [], isLoading: isLoadingSkills, refetch: refetchSkills } = trpc.skills.list.useQuery(
    selectedProject?.path ? { cwd: selectedProject.path } : undefined,
    { enabled: runtimeReady && (!initialSelection?.projectId || Boolean(selectedProject)) },
  )

  // Fetch commands
  const { data: commands = [], isLoading: isLoadingCommands, refetch: refetchCommands } = trpc.commands.list.useQuery(
    selectedProject?.path ? { projectPath: selectedProject.path } : undefined,
    { enabled: runtimeReady && (!initialSelection?.projectId || Boolean(selectedProject)) },
  )

  const isLoading = isLoadingSkills || isLoadingCommands

  const refetchAll = useCallback(() => Promise.all([refetchSkills(), refetchCommands()]), [refetchSkills, refetchCommands])

  // Delete confirmation dialog state
  const [deletingItem, setDeletingItem] = useState<UnifiedItem | null>(null)

  // Mutations
  const updateSkillMutation = trpc.skills.update.useMutation()
  const createSkillMutation = trpc.skills.create.useMutation()
  const deleteSkillMutation = trpc.skills.delete.useMutation()
  const updateCommandMutation = trpc.commands.update.useMutation()
  const createCommandMutation = trpc.commands.create.useMutation()
  const deleteCommandMutation = trpc.commands.delete.useMutation()

  // Build unified items
  const allItems = useMemo<UnifiedItem[]>(() => {
    const skillItems: UnifiedItem[] = skills.map((s) => ({
      id: `skill:${s.source}:${s.source === "project" ? `${selectedProject?.id}:` : ""}${s.path}`,
      aliases: [`skill:${s.source}:${s.pluginName ? `${s.pluginName}:` : ""}${s.name}`],
      kind: "skill" as const,
      name: s.name,
      description: s.description,
      source: s.source,
      pluginName: s.pluginName,
      path: s.path,
      content: s.content,
    }))
    const cmdItems: UnifiedItem[] = commands.map((c) => ({
      id: `cmd:${c.source}:${c.source === "project" ? `${selectedProject?.id}:` : ""}${c.path}`,
      aliases: [`cmd:${c.source}:${c.pluginName ? `${c.pluginName}:` : ""}${c.name}`],
      kind: "command" as const,
      name: c.name,
      description: c.description,
      source: c.source,
      pluginName: c.pluginName,
      path: c.path,
      content: c.content,
      argumentHint: c.argumentHint,
    }))
    return [...skillItems, ...cmdItems]
  }, [skills, commands, selectedProject?.id])

  // Filter by search
  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return allItems
    const q = searchQuery.toLowerCase()
    return allItems.filter((i) =>
      i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)
    )
  }, [allItems, searchQuery])

  // Group by source
  const userItems = filteredItems.filter((i) => i.source === "user")
  const projectItems = filteredItems.filter((i) => i.source === "project")
  const pluginItems = filteredItems.filter((i) => i.source === "plugin")

  const allItemIds = useMemo(
    () => [...userItems, ...projectItems, ...pluginItems].map((i) => i.id),
    [userItems, projectItems, pluginItems]
  )

  const { containerRef: listRef, onKeyDown: listKeyDown } = useListKeyboardNav({
    items: allItemIds,
    selectedItem: selectedItemId,
    onSelect: selectItem,
  })

  const selectedItem = allItems.find((i) => i.id === selectedItemId) || null

  const selectionRequest = JSON.stringify(initialSelection ?? {})
  const appliedSelection = useRef<string | null>(null)
  useEffect(() => {
    if (isLoading || (initialSelection?.projectId && !selectedProject) || appliedSelection.current === selectionRequest) return
    const target = findCollectionItem(allItems.map((item) => ({ ...item, provider: "claude-code", scope: item.source, projectId: item.source === "project" ? selectedProject?.id : undefined })), initialSelection)
    if (appliedSelection.current !== null) setShowAddForm(false)
    setSelectedItemId(initialSelection?.itemId ? target?.id ?? null : allItems[0]?.id ?? null)
    appliedSelection.current = selectionRequest
  }, [allItems, isLoading, selectionRequest, initialSelection, selectedProject, confirmDiscard])

  const handleCreate = useCallback(async (data: {
    name: string; description: string; content: string; source: "user" | "project"; kind: "skill" | "command"
  }) => {
    try {
      if (data.kind === "skill") {
        const result = await createSkillMutation.mutateAsync({
          name: data.name,
          description: data.description,
          content: data.content,
          source: data.source,
          cwd: selectedProject?.path,
        })
        toast.success(t("settingsAgents.skills.toast.skillCreated"), { description: result.name })
        setShowAddForm(false)
        const [freshSkills] = await refetchAll()
        const created = freshSkills.data?.find((item) => item.name === result.name && item.source === data.source)
        setSelectedItemId(created ? `skill:${data.source}:${data.source === "project" ? `${selectedProject?.id}:` : ""}${created.path}` : null)
      } else {
        const result = await createCommandMutation.mutateAsync({
          name: data.name,
          description: data.description,
          content: data.content,
          source: data.source,
          projectPath: selectedProject?.path,
        })
        toast.success(t("settingsAgents.skills.toast.commandCreated"), { description: result.name })
        setShowAddForm(false)
        const [, freshCommands] = await refetchAll()
        const created = freshCommands.data?.find((item) => item.name === result.name && item.source === data.source)
        setSelectedItemId(created ? `cmd:${data.source}:${data.source === "project" ? `${selectedProject?.id}:` : ""}${created.path}` : null)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.shared.createFailed")
      toast.error(t("settingsAgents.shared.createFailed"), { description: message })
    }
  }, [createSkillMutation, createCommandMutation, selectedProject?.path, refetchAll, t])

  const handleSave = useCallback(async (
    item: UnifiedItem,
    data: { description: string; content: string },
  ) => {
    try {
      if (item.kind === "skill") {
        await updateSkillMutation.mutateAsync({
          path: item.path,
          name: item.name,
          description: data.description,
          content: data.content,
          cwd: selectedProject?.path,
        })
      } else {
        await updateCommandMutation.mutateAsync({
          path: item.path,
          name: item.name,
          description: data.description,
          content: data.content,
          argumentHint: item.argumentHint,
          projectPath: selectedProject?.path,
        })
      }
      toast.success(item.kind === "skill" ? t("settingsAgents.skills.toast.skillSaved") : t("settingsAgents.skills.toast.commandSaved"), { description: item.name })
      await refetchAll()
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.shared.saveFailed")
      toast.error(t("settingsAgents.shared.saveFailed"), { description: message })
    }
  }, [updateSkillMutation, updateCommandMutation, selectedProject?.path, refetchAll, t])

  const handleDelete = useCallback(async () => {
    if (!deletingItem) return
    try {
      if (deletingItem.kind === "skill") {
        await deleteSkillMutation.mutateAsync({
          path: deletingItem.path,
          cwd: selectedProject?.path,
        })
      } else {
        await deleteCommandMutation.mutateAsync({
          path: deletingItem.path,
          projectPath: selectedProject?.path,
        })
      }
      toast.success(deletingItem.kind === "skill" ? t("settingsAgents.skills.toast.skillDeleted") : t("settingsAgents.skills.toast.commandDeleted"), { description: deletingItem.name })
      setDeletingItem(null)
      setSelectedItemId(null)
      await refetchAll()
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settingsAgents.shared.deleteFailed")
      toast.error(t("settingsAgents.shared.deleteFailed"), { description: message })
    }
  }, [deletingItem, deleteSkillMutation, deleteCommandMutation, selectedProject?.path, refetchAll, t])

  const isSaving = updateSkillMutation.isPending || updateCommandMutation.isPending
  const isCreating = createSkillMutation.isPending || createCommandMutation.isPending
  const isDeleting = deleteSkillMutation.isPending || deleteCommandMutation.isPending
  const totalCount = allItems.length

  const deleteParts = t("settingsAgents.skills.deleteQuestion", { name: "\u0000" }).split("\u0000")
  const openCreate = async () => { if (await confirmDiscard()) { setShowAddForm(true); setShowAgentTools(false); setSelectedItemId(null) } }
  const openAgentTools = async () => { if (await confirmDiscard()) { setShowAgentTools(true); setShowAddForm(false); setSelectedItemId(null) } }

  return (
    <SettingsCollectionFrame rootRef={rootRef} selectionKey={selectedItemId} selected={!!selectedItemId || showAddForm || showAgentTools} list={
      <CollectionList
        widthAtom={settingsSkillsSidebarWidthAtom}
        search={{ inputRef: searchInputRef, value: searchQuery, onChange: setSearchQuery, placeholder: t("settingsAgents.skills.searchPlaceholder"), label: t("settingsAgents.skills.searchLabel"), onKeyDown: listKeyDown }}
        actions={totalCount > 0 ? <Button variant="ghost" size="icon" onClick={openCreate} aria-label={t("settingsAgents.skills.createLabel")} title={t("settingsAgents.skills.createLabel")}><Plus /></Button> : undefined}
        listRef={listRef}
        onKeyDown={listKeyDown}
        footer={<div className="flex flex-col gap-3"><InstallSkillFooter /><SuperpowersFooter /><AgentToolsFooterRow onOpen={openAgentTools} /></div>}
      >
        {isLoading ? (
          <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>
        ) : totalCount === 0 ? (
          <CollectionListEmpty>{t("settingsAgents.shared.listEmpty")}</CollectionListEmpty>
        ) : filteredItems.length === 0 ? (
          <CollectionEmpty title={t("settingsAgents.shared.nothingFound")} description={t("settingsAgents.shared.tryOther")} />
        ) : (<>
          {userItems.length > 0 && <CollectionGroup title={t("settingsAgents.shared.user")}>{userItems.map((item) => <SidebarListItem key={item.id} item={item} isSelected={selectedItemId === item.id} onSelect={selectItem} />)}</CollectionGroup>}
          {projectItems.length > 0 && <CollectionGroup title={t("settingsAgents.shared.project")}>{projectItems.map((item) => <SidebarListItem key={item.id} item={item} isSelected={selectedItemId === item.id} onSelect={selectItem} />)}</CollectionGroup>}
          {pluginItems.length > 0 && <CollectionGroup title={t("settingsAgents.shared.plugins")}>{pluginItems.map((item) => <SidebarListItem key={item.id} item={item} isSelected={selectedItemId === item.id} onSelect={selectItem} />)}</CollectionGroup>}
        </>)}
      </CollectionList>
    }>
      {showAgentTools ? (
        <CollectionDetail><AgentToolsCard serverReady={runtimeReady} /></CollectionDetail>
      ) : showAddForm ? (
        <CreateItemForm
          onCreated={handleCreate}
          onCancel={async () => { if (await confirmDiscard()) setShowAddForm(false) }}
          isSaving={isCreating}
          hasProject={!!selectedProject?.path}
          projectName={selectedProject?.name}
        />
      ) : selectedItem ? (
        <ItemDetail
          key={selectedItem.id}
          item={selectedItem}
          onSave={(data) => handleSave(selectedItem, data)}
          onDelete={selectedItem.source !== "plugin" ? () => setDeletingItem(selectedItem) : undefined}
          isSaving={isSaving}
        />
      ) : (
        <CollectionDetail>
          <CollectionEmpty title={totalCount > 0 ? t("settingsAgents.skills.selectTitle") : t("settingsAgents.skills.noneFoundTitle")} description={totalCount > 0 ? t("settingsAgents.skills.selectDescription") : t("settingsAgents.skills.noneFoundDescription")}>
            {totalCount === 0 && <Button variant="outline" size="sm" onClick={openCreate}><Plus aria-hidden="true" className="h-4 w-4 mr-2" />{t("common.create")}</Button>}
          </CollectionEmpty>
        </CollectionDetail>
      )}

      <AlertDialog open={!!deletingItem} onOpenChange={(open) => { if (!open) setDeletingItem(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deletingItem?.kind === "skill" ? t("settingsAgents.skills.deleteSkillTitle") : t("settingsAgents.skills.deleteCommandTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteParts[0]}<strong>{deletingItem?.name}</strong>{deleteParts[1]}{" "}{t("settingsAgents.skills.deleteDialogNote")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={isDeleting}
              className={buttonVariants({ variant: "destructive" })}
            >
              {isDeleting ? t("settingsAgents.shared.deleting") : t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCollectionFrame>
  )
}
