import { useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "../../components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { Label } from "../../components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Textarea } from "../../components/ui/textarea"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { trpc, trpcClient } from "../../lib/trpc"
import { ASSISTANT_AGENT_ID } from "../../../shared/document-context"
import { spaceIconId } from "../../../shared/space-icons"
import { SpaceGlyph, SpaceIdentityPicker } from "./space-glyph"
import { deleteWithUndo } from "../../components/ui/undo-toast"
import { translate } from "../../lib/i18n"
import { restoreSpaceFromTrash } from "./trash-restore"

/** Agent select of a space: the plain assistant or one of the owner's system agents. */
export function SpaceAgentSelect({ id, value, onChange }: { id: string; value: string | null; onChange: (value: string | null) => void }) {
  const t = useT()
  const agents = trpc.goraAgents.list.useQuery(undefined, { staleTime: 60_000 })
  return <Select value={value ?? ASSISTANT_AGENT_ID} onValueChange={next => onChange(next === ASSISTANT_AGENT_ID ? null : next)}>
    <SelectTrigger id={id}><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value={ASSISTANT_AGENT_ID}>{t("notesEditor.dock.assistant")}</SelectItem>
      {(agents.data ?? []).filter(agent => !agent.archived).map(agent => <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>)}
    </SelectContent>
  </Select>
}

/** New space: its mark and name on one row, the agent that answers in it, instructions on demand. */
export function NewSpaceDialog({ close, onCreated }: { close: () => void; onCreated: (id: string) => void }) {
  const t = useT()
  const [name, setName] = useState(""), [icon, setIcon] = useState<string | null>(null), [color, setColor] = useState<string | null>(null)
  const [agentId, setAgentId] = useState<string | null>(null), [instructions, setInstructions] = useState(""), [picker, setPicker] = useState(false)
  const [pending, setPending] = useState(false)
  const locked = useRef(false)
  const submit = async () => {
    if (locked.current || !name.trim()) return
    locked.current = true; setPending(true)
    try {
      const space = await trpcClient.diary.spacesCreate.mutate({ name: name.trim(), instructions, icon, color, defaultAgentId: agentId })
      if (space) { onCreated(space.id); close() }
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) }
    finally { locked.current = false; setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className="max-w-[360px]" aria-describedby={undefined} showCloseButton={!pending}>
      <DialogHeader><DialogTitle>{t("notesSpaces.workspace.newSpace")}</DialogTitle></DialogHeader>
      <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit() }}>
        <div className="flex items-center gap-2">
          <button type="button" aria-expanded={picker} aria-label={t("notesSpaces.identity.pick")} title={t("notesSpaces.identity.pick")} onClick={() => setPicker(v => !v)} className="rounded-[8px] p-1 hover:bg-fill-1">
            <SpaceGlyph space={{ id: "new", icon, color }} size={16} />
          </button>
          <Input autoFocus aria-label={t("notesSpaces.workspace.spaceName")} placeholder={t("notesSpaces.workspace.spaceName")} value={name} onChange={event => setName(event.target.value)} />
        </div>
        {picker && <SpaceIdentityPicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />}
        <div className="space-y-1.5"><Label htmlFor="new-space-agent">{t("notesSpaces.identity.agent")}</Label><SpaceAgentSelect id="new-space-agent" value={agentId} onChange={setAgentId} /></div>
        <details className="text-body"><summary className="cursor-pointer text-muted-foreground">{t("notesSpaces.identity.instructions")}</summary>
          <Textarea aria-label={t("notesSpaces.identity.instructions")} value={instructions} onChange={event => setInstructions(event.target.value)} className="mt-2 min-h-24" placeholder={t("notesSpaces.management.aiInstructionsPlaceholder")} /></details>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={pending} onClick={close}>{t("common.cancel")}</Button><Button disabled={pending || !name.trim()}>{t("common.create")}</Button></div>
      </form>
    </DialogContent>
  </Dialog>
}

/** Delete a space: everything goes to the trash with it, or the pages move to another space. Its chats are archived with it either way. */
export function DeleteSpaceDialog({ space, spaces, close, onDeleted }: { space: { id: string; name: string }; spaces: Array<{ id: string; name: string; icon?: string | null; color?: string | null }>; close: () => void; onDeleted: () => void }) {
  const t = useT()
  const others = spaces.filter(item => item.id !== space.id)
  const [mode, setMode] = useState<"trash" | "move">("trash")
  const [target, setTarget] = useState(others.find(item => item.id === "diary-default")?.id ?? others[0]?.id ?? "diary-default")
  const [pending, setPending] = useState(false)
  const utils = trpc.useUtils()
  const submit = async () => {
    if (pending) return
    setPending(true)
    try {
      await trpcClient.diary.spacesDelete.mutate(mode === "trash" ? { id: space.id, withContents: true } : { id: space.id, moveToSpaceId: target })
      await utils.diary.invalidate(); await utils.documentChat.invalidate()
      onDeleted(); close()
      void deleteWithUndo({ label: translate("notesSpaces.management.undoSpaceLabel", { name: space.name }), description: translate("notesSpaces.management.undoSpaceDescription"), run: () => {}, undo: async () => { await restoreSpaceFromTrash(space.id) },
        onUndone: () => { void utils.diary.invalidate(); void utils.documentChat.invalidate() } })
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); setPending(false) }
  }
  const option = (value: "trash" | "move", label: string) => <button type="button" role="radio" aria-checked={mode === value} onClick={() => setMode(value)}
    className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body", mode === value ? "bg-fill-2" : "hover:bg-fill-1")}>
    <span className={cn("size-3.5 shrink-0 rounded-full border", mode === value ? "border-foreground bg-foreground" : "border-foreground/40")} aria-hidden="true" />{label}</button>
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className="max-w-[400px]" aria-describedby={undefined} showCloseButton={!pending}>
      <DialogHeader><DialogTitle className="break-words pr-6">{t("notesSpaces.workspace.deleteSpace.title", { name: space.name })}</DialogTitle></DialogHeader>
      <div role="radiogroup" aria-label={t("notesSpaces.identity.deleteChoice")} className="space-y-1">
        {option("trash", t("notesSpaces.identity.deleteAll"))}
        {option("move", t("notesSpaces.identity.deleteMove"))}
      </div>
      {mode === "move" && <Select value={target} onValueChange={setTarget}><SelectTrigger aria-label={t("notesSpaces.identity.deleteMove")}><SelectValue /></SelectTrigger>
        <SelectContent>{others.map(item => <SelectItem key={item.id} value={item.id}><span className="inline-flex items-center gap-2"><SpaceGlyph space={{ ...item, icon: spaceIdOrIcon(item) }} size={12} />{item.name}</span></SelectItem>)}</SelectContent></Select>}
      <p className="text-meta text-muted-foreground">{mode === "trash" ? t("notesSpaces.identity.deleteAllNote") : t("notesSpaces.identity.deleteMoveNote")}</p>
      <div className="flex justify-end gap-2"><Button variant="ghost" disabled={pending} onClick={close}>{t("common.cancel")}</Button><Button variant="destructive" disabled={pending || (mode === "move" && !target)} onClick={() => void submit()}>{t("notesSpaces.identity.deleteConfirm")}</Button></div>
    </DialogContent>
  </Dialog>
}
function spaceIdOrIcon(space: { id: string; icon?: string | null }) { return spaceIconId(space) }
