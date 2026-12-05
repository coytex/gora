"use client"

import { useMemo, useState } from "react"
import { useAtomValue, useSetAtom } from "jotai"
import { isSectionOn } from "../../../../shared/modules"
import { modulesConfigAtom } from "../../modules/modules-state"
import { toast } from "sonner"
import { ExternalLink, FileText, FolderKanban, MessageSquare, Paperclip, Plus, Trash2 } from "../../../icons/gora"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "../../dashboard/life-actions"
import { Button } from "../../../components/ui/button"
import { IconAction } from "../../../components/ui/icon-action"
import { Input } from "../../../components/ui/input"
import { trpc, trpcClient } from "../../../lib/trpc"
import { dashboardSectionAtom, rootViewAtom, selectedAgentChatIdAtom } from "../../agents/atoms"
import { documentNavigationRequestAtom } from "../../diary/navigation-state"
import { useIntlLocale, useT } from "../../../lib/i18n"

type Kind = "project" | "chat" | "document" | "file"
const KINDS: Kind[] = ["project", "chat", "document", "file"]
const KIND_ICON = { project: FolderKanban, chat: MessageSquare, document: FileText, file: Paperclip }

/** «Связано»: projects, chats, documents and drive files linked to the person. */
export function PersonEntityLinksSection({ personId }: { personId: string }) {
  const t = useT()
  const locale = useIntlLocale()
  const kindLabel = (k: Kind) => t(`life.entityLinks.kind.${k}`)
  const utils = trpc.useUtils()
  const links = trpc.people.entityLinksList.useQuery({ personId })
  const refresh = () => { void utils.people.entityLinksList.invalidate({ personId }); void utils.people.getDossier.invalidate({ personId }) }
  const fail = (error: { message: string }) => toast.error(error.message)
  const create = trpc.people.entityLinkCreate.useMutation({ onSuccess: () => { refresh(); setAdding(false); setTarget(""); setQuery("") }, onError: fail })
  const { hiddenIds, remove } = useDeferredDelete("person-entity-links")
  const [adding, setAdding] = useState(false)
  const [kind, setKind] = useState<Kind>("project")
  const [target, setTarget] = useState("")
  const [query, setQuery] = useState("")

  const projects = trpc.projects.list.useQuery(undefined, { enabled: adding && kind === "project" })
  const chats = trpc.chats.list.useQuery({}, { enabled: adding && kind === "chat" })
  const documents = trpc.spaceLibrary.overview.useQuery({ query: query.trim() || undefined, limit: 20 }, { enabled: adding && kind === "document" })
  const options = useMemo(() => {
    if (kind === "project") return (projects.data ?? []).filter((p) => p.visibility !== "private").map((p) => ({ id: p.id, label: p.name }))
    if (kind === "chat") return (chats.data ?? []).map((c) => ({ id: c.id, label: c.name || t("life.entityLinks.untitled") }))
    if (kind === "document") return ((documents.data as { items?: Array<{ id: string; title: string }> } | undefined)?.items ?? []).map((d) => ({ id: d.id, label: d.title || t("life.entityLinks.untitled") }))
    return []
  }, [kind, projects.data, chats.data, documents.data, t])
  const filtered = kind === "document" ? options : options.filter((o) => !query.trim() || o.label.toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale)))

  const setRoot = useSetAtom(rootViewAtom)
  const setSection = useSetAtom(dashboardSectionAtom)
  const modules = useAtomValue(modulesConfigAtom)
  const setChat = useSetAtom(selectedAgentChatIdAtom)
  const requestDocument = useSetAtom(documentNavigationRequestAtom)
  const open = (link: { kind: Kind; targetId: string; spaceId: string | null; missing: boolean }) => {
    if (link.missing) return
    // A document or a file whose module is off cannot be opened.
    if ((link.kind === "document" && !isSectionOn(modules, "diary")) || (link.kind === "file" && !isSectionOn(modules, "files"))) return
    if (link.kind === "chat") { setChat(link.targetId); setRoot("workspace") }
    else if (link.kind === "project") { setRoot("workspace") }
    else if (link.kind === "document") { requestDocument({ spaceId: link.spaceId ?? "diary-default", folderId: null, entryId: link.targetId, view: "editor" }); setRoot("dashboard"); setSection("diary") }
    else { try { localStorage.setItem("files:path", link.targetId.split("/").slice(0, -1).join("/") || "library") } catch { /* ignore */ } setRoot("dashboard"); setSection("files") }
  }

  const items = (links.data ?? []).filter((l) => !hiddenIds.has(l.id))
  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="people-dossier-section-title">{t("life.entityLinks.title")}</div>
        </div>
        {!adding && <IconAction label={t("life.entityLinks.link")} className="size-8" onClick={() => setAdding(true)}><Plus /></IconAction>}
      </div>
      {adding && (
        <div className="people-block mb-3 space-y-2 p-3">
          <div className="flex flex-wrap gap-1">
            {KINDS.map((k) => (
              <button key={k} type="button" onClick={() => { setKind(k); setTarget(""); setQuery("") }}
                className={k === kind ? "rounded-full bg-fill-2 px-2.5 py-1 text-meta" : "rounded-full px-2 py-1 text-meta text-muted-foreground hover:bg-fill-1"}>{kindLabel(k)}</button>
            ))}
          </div>
          {kind === "file" ? (
            <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={t("life.entityLinks.filePlaceholder")} className="h-8 text-body" />
          ) : (
            <>
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={kind === "document" ? t("life.entityLinks.findDocument") : t("common.search")} className="h-8 text-body" />
              <div className="max-h-40 overflow-y-auto rounded-xl bg-fill-1">
                {filtered.slice(0, 50).map((o) => (
                  <button key={o.id} type="button" onClick={() => setTarget(o.id)}
                    className={o.id === target ? "block w-full truncate bg-fill-2 px-2 py-1 text-left text-caption" : "block w-full truncate px-2 py-1 text-left text-caption hover:bg-fill-1"}>{o.label}</button>
                ))}
                {!filtered.length && <p className="px-2 py-2 text-meta text-muted-foreground">{t("life.entityLinks.nothingFound")}</p>}
              </div>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>{t("common.cancel")}</Button>
            <Button type="button" size="sm" disabled={!target.trim() || create.isPending} onClick={() => create.mutate({ personId, kind, targetId: target.trim() })}>{t("life.entityLinks.link")}</Button>
          </div>
        </div>
      )}
      {!items.length ? null : (
        <ul className="space-y-1">
          {items.map((link) => {
            const Icon = KIND_ICON[link.kind as Kind] ?? FileText
            const label = link.label ?? t("life.entityLinks.deleted", { kind: kindLabel(link.kind as Kind) })
            const actions: EntityAction[] = [
              { id: "open", label: t("common.open"), icon: <ExternalLink className="size-4" />, disabled: link.missing, onSelect: () => open(link as never) },
              {
                id: "delete", label: t("life.entityLinks.removeLink"), icon: <Trash2 className="size-4" />, destructive: true, separator: true,
                onSelect: () => void remove({ id: link.id, label: t("life.entityLinks.linkNamed", { label }), run: () => trpcClient.people.entityLinkDelete.mutate({ id: link.id }), onDone: refresh }),
              },
            ]
            return (
              <EntityContextMenu key={link.id} actions={actions}>
              <li className="group flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-fill-1">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <button type="button" disabled={link.missing} onClick={() => open(link as never)} className="min-w-0 flex-1 truncate text-left text-caption disabled:text-muted-foreground disabled:line-through">
                  {label}
                  {link.note && <span className="ml-2 text-meta text-muted-foreground">— {link.note}</span>}
                </button>
                <span className="text-meta text-muted-foreground">{kindLabel(link.kind as Kind)}</span>
                <EntityMenuButton actions={actions} className="size-6 opacity-0 group-hover:opacity-100" />
              </li>
              </EntityContextMenu>
            )
          })}
        </ul>
      )}
    </section>
  )
}
