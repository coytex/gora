"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { ArrowUp, Folder, FolderPlus } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { useIntlLocale, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { breadcrumbs, conflictHint, conflictLabel, isSpecialPath, knownRootId, parentPath, type ConflictChoice } from "./files-format"

export function NameDialog({ open, title, initial, action, hint, onClose, onSubmit }: {
  open: boolean; title: string; initial: string; action: string; hint?: ReactNode; onClose: () => void; onSubmit: (name: string) => void
}) {
  const t = useT()
  const [value, setValue] = useState(initial)
  useEffect(() => { if (open) setValue(initial) }, [open, initial])
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); if (value.trim()) onSubmit(value.trim()) }} className="space-y-4">
          <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => { const dot = e.target.value.lastIndexOf("."); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length) }} />
          {hint && <p className="text-caption text-muted-foreground">{hint}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!value.trim()}>{action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** «Переместить в…» / «Копировать в…» / «Распаковать в…»: browse server folders, create one in place. */
export function FolderPicker({ title, action, start, roots, rootLabels, exclude, onClose, onPick }: {
  title: string; action: string; start: string; roots: Array<{ id: string; label: string }>; rootLabels: Record<string, string>
  /** Folders being moved: they cannot be their own destination. */
  exclude?: string[]
  onClose: () => void; onPick: (to: string) => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const [at, setAt] = useState(isSpecialPath(start) ? roots[0]?.id ?? "library" : start)
  const listing = trpc.fileManager.list.useQuery({ path: at, limit: 5000 })
  const [creating, setCreating] = useState(false)
  const mkdir = trpc.fileManager.mkdir.useMutation({
    onSuccess: (entry) => { void utils.fileManager.list.invalidate(); setCreating(false); setAt(entry.path) },
    onError: (error) => toast.error(error.message),
  })
  const excluded = new Set(exclude ?? [])
  const dirs = (listing.data?.entries ?? []).filter((e) => e.kind === "dir" && !e.link && !excluded.has(e.path))
  const blocked = (exclude ?? []).some((path) => at === path || at.startsWith(`${path}/`))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="flex flex-wrap items-center gap-1 text-body">
          {roots.map((root) => <button key={root.id} type="button" className={cn("files-chip", at.split("/")[0] === root.id && "is-active")} onClick={() => setAt(root.id)}>{root.label}</button>)}
        </div>
        <div className="text-meta text-muted-foreground truncate">{breadcrumbs(at, rootLabels).map((c) => c.label).join(" / ")}</div>
        <div className="files-picker">
          {parentPath(at) && <button type="button" className="files-picker-row" onClick={() => setAt(parentPath(at)!)}><ArrowUp className="h-4 w-4" />{t("files.picker.up")}</button>}
          {dirs.map((dir) => <button key={dir.path} type="button" className="files-picker-row" onDoubleClick={() => onPick(dir.path)} onClick={() => setAt(dir.path)}><Folder className="h-4 w-4 text-muted-foreground" /><span className="truncate">{dir.name}</span></button>)}
          {!dirs.length && !listing.isLoading && <p className="files-muted p-3">{t("files.picker.noFolders")}</p>}
        </div>
        {creating ? (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); const name = String(new FormData(e.currentTarget).get("name") ?? "").trim(); if (name) mkdir.mutate({ parent: at, name }) }}>
            <Input name="name" autoFocus defaultValue={t("files.picker.newFolderName")} className="h-8" onFocus={(e) => e.target.select()} />
            <Button type="submit" size="sm" disabled={mkdir.isPending}>{t("common.create")}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setCreating(false)}>{t("common.cancel")}</Button>
          </form>
        ) : null}
        <DialogFooter className="sm:justify-between">
          {!creating ? <Button variant="ghost" onClick={() => setCreating(true)}><FolderPlus className="h-4 w-4" />{t("files.picker.newFolder")}</Button> : <span />}
          <span className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button disabled={blocked} onClick={() => onPick(at)}>{action}</Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface ConflictAsk { names: string[]; kinds: Record<string, "dir" | "file">; action: "upload" | "move" | "copy"; resolve: (choices: Map<string, ConflictChoice> | null) => void }

/**
 * «Заменить / Оставить оба / Пропустить» for names that already exist,
 * one at a time, with «Для всех» when there are several. `ask` resolves with
 * a choice per name, or null when the owner cancelled.
 */
export function useConflictPrompt() {
  const t = useT()
  const [pending, setPending] = useState<ConflictAsk | null>(null)
  const [index, setIndex] = useState(0)
  const [all, setAll] = useState(false)
  const choices = useRef(new Map<string, ConflictChoice>())

  const ask = useCallback((names: string[], kinds: Record<string, "dir" | "file">, action: ConflictAsk["action"]) => new Promise<Map<string, ConflictChoice> | null>((resolve) => {
    if (!names.length) { resolve(new Map()); return }
    choices.current = new Map()
    setIndex(0); setAll(false)
    setPending({ names, kinds, action, resolve })
  }), [])

  const choose = (choice: ConflictChoice) => {
    if (!pending) return
    const rest = all ? pending.names.slice(index) : [pending.names[index]!]
    for (const name of rest) choices.current.set(name, choice)
    const next = index + rest.length
    if (next >= pending.names.length) { pending.resolve(choices.current); setPending(null) } else setIndex(next)
  }
  const cancel = () => { pending?.resolve(null); setPending(null) }

  const name = pending?.names[index]
  const isDir = name ? pending?.kinds[name] === "dir" : false
  const left = pending ? pending.names.length - index : 0
  const element = (
    <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && cancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{isDir ? t("files.conflictDialog.folderExists") : t("files.conflictDialog.fileExists")}</DialogTitle></DialogHeader>
        <p className="text-body">{t("files.conflictDialog.body", { name })}</p>
        <p className="text-caption text-muted-foreground">
          {conflictHint(isDir, pending?.action ?? "upload")}
        </p>
        {left > 1 && (
          <label className="flex items-center gap-2 text-caption text-ink-secondary">
            <Checkbox tone="quiet" checked={all} onCheckedChange={(v) => setAll(Boolean(v))} />
            {t("files.conflictDialog.all", { count: left })}
          </label>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={cancel}>{t("common.cancel")}</Button>
          <Button variant="outline" onClick={() => choose("skip")}>{conflictLabel("skip")}</Button>
          <Button variant="outline" onClick={() => choose("keepBoth")}>{conflictLabel("keepBoth")}</Button>
          <Button onClick={() => choose("replace")}>{conflictLabel("replace")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { ask, element }
}

/** ⌘⇧G: go to a folder by its path («library/Фото» or «Библиотека/Фото»). */
export function GoToDialog({ open, rootLabels, onClose, onGo }: { open: boolean; rootLabels: Record<string, string>; onClose: () => void; onGo: (path: string) => void }) {
  const t = useT()
  const locale = useIntlLocale()
  const [value, setValue] = useState("")
  useEffect(() => { if (open) setValue("") }, [open])
  const resolve = (raw: string) => {
    const parts = raw.trim().replace(/^\/+|\/+$/g, "").split("/").filter(Boolean)
    if (!parts.length) return null
    const byLabel = Object.entries(rootLabels).find(([, label]) => label.toLocaleLowerCase(locale) === parts[0]!.toLocaleLowerCase(locale))
    if (byLabel) parts[0] = byLabel[0]
    else { const known = knownRootId(parts[0]!); if (known) parts[0] = known } // «Library/…» typed in another language
    if (!Object.hasOwn(rootLabels, parts[0]!)) return null
    return parts.join("/")
  }
  const target = resolve(value)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{t("files.goTo.title")}</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (target) onGo(target) }}>
          <Input autoFocus value={value} placeholder={t("files.goTo.placeholder", { root: Object.values(rootLabels)[0] ?? t("files.goTo.rootFallback") })} onChange={(e) => setValue(e.target.value)} />
          {value.trim() && !target && <p className="text-caption text-muted-foreground">{t("files.goTo.invalid", { roots: Object.values(rootLabels).join(", ") })}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!target}>{t("files.goTo.go")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ConfirmDialog({ open, title, body, action, onClose, onConfirm }: { open: boolean; title: string; body: ReactNode; action: string; onClose: () => void; onConfirm: () => void }) {
  const t = useT()
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <p className="text-body text-muted-foreground">{body}</p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="destructive" onClick={onConfirm}>{action}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
