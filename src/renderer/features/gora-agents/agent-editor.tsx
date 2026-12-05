import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Switch } from "../../components/ui/switch"
import { Textarea } from "../../components/ui/textarea"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { Loader2 } from "../../icons/gora"
import { useSettingsDraft } from "../settings/settings-collection"
import { AGENT_ICON_IDS, AGENT_SLUG_RE, type AgentTools, type GoraAgentView } from "../../../shared/gora-agents"
import { AGENT_TOOLSET_IDS, type AgentToolsetId } from "../../../shared/agent-toolsets"
import { AgentGlyph, agentIconComponent } from "./agent-glyph"
import { AGENTS_ICONS } from "./agents-icons"

const DEFAULT = "__default__"

export interface Draft {
  name: string
  description: string
  icon: string
  systemPrompt: string
  skills: string[]
  engine: string
  model: string
  effort: string
  readonly: boolean
  /** null: no limit of its own (everything the owner's policy allows). */
  toolsets: AgentToolsetId[] | null
  slug: string
}

/** Pack keys per toolset: the labels Settings → «Инструменты агентов» already has. */
const TOOLSET_KEYS: Record<AgentToolsetId, string> = {
  "studio-image": "studioImage", "studio-video": "studioVideo", "studio-audio": "studioAudio", "studio-transcribe": "studioTranscribe",
  "studio-providers": "studioProviders", "media-process": "mediaProcess", blender: "blender", browser: "browser", decisions: "decisions",
}

export function draftOf(agent: GoraAgentView | null): Draft {
  return {
    name: agent?.name ?? "",
    description: agent?.description ?? "",
    icon: agent?.icon ?? "Bot",
    systemPrompt: agent?.systemPrompt ?? "",
    skills: agent?.skills ?? [],
    engine: agent?.engine ?? "",
    model: agent?.model ?? "",
    effort: agent?.effort ?? "",
    readonly: agent?.tools.readonly === true,
    toolsets: agent?.tools.toolsets ?? null,
    slug: agent?.slug ?? "",
  }
}

function toolsOf(draft: Draft): AgentTools {
  return { ...(draft.toolsets ? { toolsets: draft.toolsets } : {}), ...(draft.readonly ? { readonly: true } : {}) }
}

/** A draft the owner left unsaved when the editor closed (another section, another agent): it comes back when the editor opens again. */
const parkedDrafts = new Map<string, Draft>()

/** A textarea that grows with its text, so the page scrolls instead of a box inside the page. */
function AutoGrowTextarea(props: React.ComponentProps<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight}px`
  }, [props.value])
  return <Textarea ref={ref} {...props} />
}

function Field({ label, hint, error, action, children }: { label: string; hint?: ReactNode; error?: string | null; action?: ReactNode; children: (id: string, errorId: string | undefined) => ReactNode }) {
  const id = useId()
  const errorId = error ? `${id}-error` : undefined
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-[20px] items-center justify-between gap-2">
        <label htmlFor={id} className="text-meta font-medium text-ink-secondary">{label}</label>
        {action}
      </div>
      {children(id, errorId)}
      {error ? <p id={errorId} role="alert" className="text-meta text-negative">{error}</p> : hint ? <p className="text-meta text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

const TRIGGER = "h-8 whitespace-nowrap [&>span]:truncate"

/**
 * The form of one system agent, a view in the agent's right pane: a header row (back, name, save, copy, put away) and the
 * fields on a 640 px column. The save button lives in the header; the draft is guarded by the page through `registerGuard`.
 */
export function AgentEditor({ agent, takenSlugs = [], onSaved, onBack, onDuplicate, onToggleArchived, registerGuard }: {
  agent: GoraAgentView | null
  /** Handles of the other agents, to say «уже занято» before the server does. */
  takenSlugs?: string[]
  onSaved: (agent: GoraAgentView) => void
  onBack?: () => void
  onDuplicate?: () => void
  onToggleArchived?: () => void
  /** The page asks before it leaves: `dirty()` says whether there is something to lose, `save()` saves it (false when it cannot). */
  registerGuard?: (guard: { dirty: () => boolean; save: () => Promise<boolean>; discard: () => void } | null) => void
}) {
  const t = useT()
  const parkKey = agent?.id ?? "new"
  const [draft, setDraft] = useState<Draft>(() => parkedDrafts.get(parkKey) ?? draftOf(agent))
  const saved = useMemo(() => draftOf(agent), [agent])
  // Another save (or another device) changed the agent: take it unless the owner is mid-edit.
  const revision = agent?.revision
  useEffect(() => { setDraft((current) => (JSON.stringify(current) === JSON.stringify(saved) ? current : draftOf(agent))) }, [revision]) // eslint-disable-line react-hooks/exhaustive-deps
  const patch = (next: Partial<Draft>) => { setDraft((current) => ({ ...current, ...next })); setServerProblem(null) }
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  useSettingsDraft(`gora-agent:${parkKey}`, dirty)

  const catalog = trpc.models.catalog.useQuery(undefined, { staleTime: 60_000 })
  const skillsQuery = trpc.skills.list.useQuery(undefined, { staleTime: 30_000 })
  // Engines that run project work: Claude, Codex, Kimi, ACP agents and a local model's coding wrapper (`acp:local-…`, purposes «tasks»).
  // A chat-only local connection (`openai:…`, kind «local») has no tools and cannot be an agent's engine.
  const providers = (catalog.data?.providers ?? []).filter((provider) => provider.available && provider.kind !== "local" && provider.purposes.includes("tasks"))
  const provider = providers.find((entry) => entry.id === draft.engine) ?? null
  const model = provider?.models.find((entry) => entry.id === draft.model) ?? null
  const levels = model?.reasoning?.levels ?? []
  const allSkills = useMemo(() => (skillsQuery.data ?? []).map((skill) => skill.name).sort((a, b) => a.localeCompare(b)), [skillsQuery.data])

  const create = trpc.goraAgents.create.useMutation()
  const update = trpc.goraAgents.update.useMutation()
  const drafting = trpc.goraAgents.draftPrompt.useMutation()
  const busy = create.isPending || update.isPending
  const [serverProblem, setServerProblem] = useState<{ field: "slug" | "name"; text: string } | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const readonlyHandle = agent?.kind === "system"

  const slug = draft.slug.trim()
  const nameProblem = draft.name.trim() ? null : t("goraAgents.editor.problemName")
  const slugProblem = !slug || readonlyHandle || slug === agent?.slug
    ? null
    : !AGENT_SLUG_RE.test(slug) ? t("goraAgents.editor.problemHandle")
      : takenSlugs.includes(slug) ? t("goraAgents.editor.problemHandleTaken", { slug }) : null
  const problem = nameProblem ?? slugProblem
  // The name's problem shows once the field was touched or a save was tried, never on a fresh form.
  const [tried, setTried] = useState(false)
  const [nameTouched, setNameTouched] = useState(false)
  const showName = nameProblem && (tried || nameTouched) ? nameProblem : null

  const save = async (): Promise<boolean> => {
    if (problem) { setTried(true); return false }
    const fields = {
      name: draft.name.trim(),
      description: draft.description.trim(),
      icon: draft.icon,
      systemPrompt: draft.systemPrompt,
      skills: draft.skills,
      engine: draft.engine || null,
      model: draft.engine ? draft.model || null : null,
      effort: draft.engine ? draft.effort || null : null,
      tools: toolsOf(draft),
    }
    const handle = !readonlyHandle && slug && slug !== agent?.slug ? { slug } : {}
    try {
      const result = agent
        ? await update.mutateAsync({ id: agent.id, patch: { ...fields, ...handle } })
        : await create.mutateAsync({ ...fields, ...handle })
      parkedDrafts.delete(parkKey)
      setJustSaved(true)
      onSaved(result)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = (error as { data?: { code?: string } } | null)?.data?.code
      if (code === "CONFLICT" && slug) setServerProblem({ field: "slug", text: t("goraAgents.editor.problemHandleTaken", { slug }) })
      else toast.error(message)
      return false
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const draftRef = useRef(draft)
  draftRef.current = draft
  useEffect(() => {
    registerGuard?.({ dirty: () => dirtyRef.current, save: () => saveRef.current(), discard: () => { dirtyRef.current = false; parkedDrafts.delete(parkKey); setDraft(draftOf(agent)) } })
    return () => registerGuard?.(null)
  }, [registerGuard, parkKey, agent])
  // Leaving with unsaved changes (another section) parks the draft instead of losing it.
  useEffect(() => () => { if (dirtyRef.current) parkedDrafts.set(parkKey, draftRef.current) }, [parkKey])
  useEffect(() => {
    if (!justSaved) return
    const timer = setTimeout(() => setJustSaved(false), 2000)
    return () => clearTimeout(timer)
  }, [justSaved])

  const askGora = async () => {
    if (draft.systemPrompt.trim()) {
      const ok = await confirmDialog({ title: t("goraAgents.editor.draftReplace"), confirmText: t("goraAgents.editor.draftReplaceConfirm") })
      if (!ok) return
    }
    try {
      const result = await drafting.mutateAsync({ name: draft.name, description: draft.description, current: draft.systemPrompt || undefined })
      patch({ systemPrompt: result.prompt })
    } catch (error) {
      toast.error(t("goraAgents.editor.draftFailed"), { description: error instanceof Error ? error.message : undefined })
    }
  }

  const { back: BackIcon, save: SaveIcon, duplicate: CopyIcon, archive: ArchiveIcon, restore: RestoreIcon, draft: DraftIcon, addSkill: SkillIcon, toolsets: ToolsetsIcon, dismiss: DismissIcon } = AGENTS_ICONS
  const [skillQuery, setSkillQuery] = useState("")
  const freeSkills = allSkills.filter((name) => !draft.skills.includes(name) && name.toLowerCase().includes(skillQuery.trim().toLowerCase()))
  const handleError = serverProblem?.field === "slug" ? serverProblem.text : slugProblem

  return (
    <div className="flex h-full min-h-0 flex-col" data-gora-agent-editor="" onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void save() } }}>
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-hairline px-3">
        {onBack && <IconAction label={t("goraAgents.editor.back")} onClick={onBack}><BackIcon /></IconAction>}
        <AgentGlyph icon={draft.icon} color={agent?.color} size={14} />
        <span className="min-w-0 truncate text-body font-medium text-foreground">{draft.name.trim() || t("goraAgents.page.create")}</span>
        {agent?.kind === "system" && <span className="settings-collection-badge shrink-0">{t("goraAgents.page.system")}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {justSaved && <span className="mr-1 text-meta text-muted-foreground" role="status">{t("goraAgents.page.saved")}</span>}
          <IconAction label={t("goraAgents.page.save")} shortcut="⌘S" disabled={busy || !dirty || Boolean(problem)} className={cn(dirty && !problem && "text-primary hover:text-primary")} onClick={() => void save()}><SaveIcon /></IconAction>
          {agent && onDuplicate && <IconAction label={t("goraAgents.page.duplicate")} onClick={onDuplicate}><CopyIcon /></IconAction>}
          {agent && onToggleArchived && (agent.archived
            ? <IconAction label={t("goraAgents.page.restore")} onClick={onToggleArchived}><RestoreIcon /></IconAction>
            : <IconAction label={t("goraAgents.page.archive")} onClick={onToggleArchived}><ArchiveIcon /></IconAction>)}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-5 pb-16 pt-6">
          <Field label={t("goraAgents.editor.name")} error={showName}>
            {(id, errorId) => <Input id={id} aria-invalid={Boolean(showName) || undefined} aria-describedby={errorId} className="h-8" value={draft.name} maxLength={80} placeholder={t("goraAgents.editor.namePlaceholder")} onChange={(event) => { setNameTouched(true); patch({ name: event.target.value }) }} />}
          </Field>

          <Field label={t("goraAgents.editor.icon")}>
            {() => (
              <Popover>
                <PopoverTrigger asChild>
                  <button type="button" aria-label={t("goraAgents.editor.icon")} className="inline-flex size-7 items-center justify-center rounded-[8px] bg-fill-2 text-foreground transition-colors hover:bg-fill-3">
                    {(() => { const Icon = agentIconComponent(draft.icon); return <Icon size={16} /> })()}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-auto p-2">
                  <div role="radiogroup" aria-label={t("goraAgents.editor.icon")} className="grid grid-cols-6 gap-1">
                    {AGENT_ICON_IDS.map((id) => {
                      const Icon = agentIconComponent(id)
                      return (
                        <button key={id} type="button" role="radio" aria-checked={draft.icon === id} aria-label={id} onClick={() => patch({ icon: id })}
                          className={cn("flex size-8 items-center justify-center rounded-[10px] transition-colors", draft.icon === id ? "bg-fill-3 text-foreground" : "text-ink-secondary hover:bg-fill-1 hover:text-foreground")}>
                          <Icon size={16} />
                        </button>
                      )
                    })}
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </Field>

          <Field label={t("goraAgents.editor.description")} hint={t("goraAgents.editor.descriptionHint")}>
            {(id) => <Textarea id={id} rows={2} value={draft.description} maxLength={600} placeholder={t("goraAgents.editor.descriptionPlaceholder")} onChange={(event) => patch({ description: event.target.value })} />}
          </Field>

          <Field label={t("goraAgents.editor.slug")} error={handleError}>
            {(id, errorId) => (
              <div className="flex h-8 items-center rounded-[10px] border border-input bg-transparent pl-2.5 focus-within:ring-2 focus-within:ring-ring">
                <span aria-hidden="true" className="font-mono text-caption text-muted-foreground">@</span>
                <input id={id} aria-invalid={Boolean(handleError) || undefined} aria-describedby={errorId} readOnly={readonlyHandle} value={draft.slug} maxLength={40} placeholder="data-analyst"
                  onChange={(event) => patch({ slug: event.target.value.toLowerCase() })}
                  className="h-full min-w-0 flex-1 bg-transparent px-1 font-mono text-caption text-foreground outline-none read-only:text-muted-foreground" />
              </div>
            )}
          </Field>

          <Field label={t("goraAgents.editor.prompt")} action={
            <Button variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-meta" disabled={drafting.isPending || !draft.name.trim()} onClick={() => void askGora()}>
              {drafting.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <DraftIcon className="h-3.5 w-3.5" aria-hidden="true" />}
              {drafting.isPending ? t("goraAgents.editor.drafting") : t("goraAgents.editor.draft")}
            </Button>
          }>
            {(id) => <AutoGrowTextarea id={id} rows={8} value={draft.systemPrompt} maxLength={60_000} className="min-h-[176px] resize-none overflow-hidden font-mono text-caption" placeholder={t("goraAgents.editor.promptPlaceholder")} onChange={(event) => patch({ systemPrompt: event.target.value })} />}
          </Field>

          <Field label={t("goraAgents.editor.skills")}>
            {() => (
              <div className="flex flex-wrap items-center gap-1.5" data-gora-agent-skills="">
                {draft.skills.length === 0 && <span className="text-caption text-muted-foreground">{t("goraAgents.editor.skillsNone")}</span>}
                {draft.skills.map((name) => (
                  <span key={name} className="inline-flex h-6 items-center gap-1 rounded-full bg-fill-2 pl-2.5 pr-1 text-meta text-foreground">
                    {name}
                    <button type="button" aria-label={t("goraAgents.editor.skillRemove", { name })} onClick={() => patch({ skills: draft.skills.filter((item) => item !== name) })} className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"><DismissIcon className="h-3 w-3" /></button>
                  </span>
                ))}
                <Popover onOpenChange={(open) => { if (!open) setSkillQuery("") }}>
                  <PopoverTrigger asChild>
                    <button type="button" aria-label={t("goraAgents.editor.skillAdd")} className="inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-hairline-strong px-2 text-meta text-muted-foreground transition-colors hover:text-foreground">
                      <SkillIcon className="h-3 w-3" aria-hidden="true" />{t("goraAgents.editor.skillAdd")}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="flex w-[260px] flex-col gap-1 p-1.5">
                    <input autoFocus value={skillQuery} onChange={(event) => setSkillQuery(event.target.value)} placeholder={t("goraAgents.editor.skillSearch")} aria-label={t("goraAgents.editor.skillSearch")} className="h-8 rounded-[10px] bg-foreground/5 px-2.5 text-caption text-foreground outline-none placeholder:text-muted-foreground" />
                    <div className="flex max-h-[240px] flex-col overflow-y-auto">
                      {freeSkills.length === 0 && <p className="px-2 py-1.5 text-caption text-muted-foreground">{t("goraAgents.page.nothingFound")}</p>}
                      {freeSkills.map((name) => (
                        <button key={name} type="button" onClick={() => patch({ skills: [...draft.skills, name] })} className="flex h-8 items-center rounded-[10px] px-2 text-left text-caption text-ink-secondary hover:bg-foreground/5 hover:text-foreground"><span className="truncate">{name}</span></button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            )}
          </Field>

          <Field label={t("goraAgents.editor.model")}>
            {() => (
              <div className="grid grid-cols-[160px_minmax(0,1fr)_140px] gap-2">
                <Select value={draft.engine || DEFAULT} onValueChange={(value) => patch({ engine: value === DEFAULT ? "" : value, model: "", effort: "" })}>
                  <SelectTrigger className={TRIGGER} aria-label={t("goraAgents.editor.model")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT}>{t("goraAgents.editor.modelDefault")}</SelectItem>
                    {providers.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label}</SelectItem>)}
                    {draft.engine && !provider && <SelectItem value={draft.engine}>{draft.engine}</SelectItem>}
                  </SelectContent>
                </Select>
                <Select disabled={!provider || provider.models.length === 0} value={draft.model || DEFAULT} onValueChange={(value) => patch({ model: value === DEFAULT ? "" : value, effort: "" })}>
                  <SelectTrigger className={TRIGGER} aria-label={t("goraAgents.editor.modelPick")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT}>{t("goraAgents.editor.modelDefault")}</SelectItem>
                    {provider?.models.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.name}</SelectItem>)}
                    {draft.model && !model && <SelectItem value={draft.model}>{draft.model}</SelectItem>}
                  </SelectContent>
                </Select>
                <Select disabled={levels.length === 0} value={draft.effort || DEFAULT} onValueChange={(value) => patch({ effort: value === DEFAULT ? "" : value })}>
                  <SelectTrigger className={TRIGGER} aria-label={t("goraAgents.editor.effort")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT}>{t("goraAgents.editor.modelDefault")}</SelectItem>
                    {levels.map((level) => <SelectItem key={level} value={level}>{level}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </Field>

          <Field label={t("goraAgents.editor.tools")}>
            {() => (
              <div className="flex flex-col divide-y divide-hairline rounded-[12px] bg-fill-1">
                <div className="flex min-h-[44px] items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-caption text-foreground">{t("goraAgents.editor.readonly")}</p>
                    <p className="text-meta text-muted-foreground">{t("goraAgents.editor.readonlyHint")}</p>
                  </div>
                  <Switch checked={draft.readonly} aria-label={t("goraAgents.editor.readonly")} onCheckedChange={(checked) => patch({ readonly: checked })} />
                </div>
                <div className="flex min-h-[44px] items-center justify-between gap-3 px-3 py-2">
                  <p className="text-caption text-foreground">{t("goraAgents.editor.toolsets")}</p>
                  <Popover>
                    <PopoverTrigger asChild>
                      <button type="button" aria-label={t("goraAgents.editor.toolsets")} className="inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2 text-caption text-ink-secondary transition-colors hover:bg-foreground/5 hover:text-foreground">
                        <ToolsetsIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        {draft.toolsets ? t("goraAgents.editor.toolsetsSelected", { n: draft.toolsets.length }) : t("goraAgents.editor.toolsetsAllowed")}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="flex w-[280px] flex-col p-1.5">
                      <label className="flex h-8 cursor-pointer items-center gap-2 rounded-[10px] px-2 text-caption text-foreground hover:bg-foreground/5">
                        <input type="checkbox" checked={draft.toolsets === null} onChange={(event) => patch({ toolsets: event.target.checked ? null : [] })} />
                        {t("goraAgents.editor.toolsetsAllowed")}
                      </label>
                      <div className="my-1 h-px bg-hairline" />
                      {AGENT_TOOLSET_IDS.map((id) => (
                        <label key={id} className={cn("flex h-8 items-center gap-2 rounded-[10px] px-2 text-caption", draft.toolsets === null ? "text-muted-foreground" : "cursor-pointer text-foreground hover:bg-foreground/5")}>
                          <input type="checkbox" disabled={draft.toolsets === null} checked={draft.toolsets === null || draft.toolsets.includes(id)}
                            onChange={(event) => patch({ toolsets: event.target.checked ? [...(draft.toolsets ?? []), id] : (draft.toolsets ?? []).filter((item) => item !== id) })} />
                          {t(`settings.agentTools.sets.${TOOLSET_KEYS[id]}.name`)}
                        </label>
                      ))}
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
            )}
          </Field>
        </div>
      </div>
    </div>
  )
}
