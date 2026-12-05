"use client"

import { useEffect, useState } from "react"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { Textarea } from "../../components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog"

type ModeRow = {
  id: string
  name: string
  systemPrompt: string
}

export function HubModeEditor({
  open,
  mode,
  onClose,
  onCreated,
  onDeleted,
}: {
  open: boolean
  mode: ModeRow | null
  onClose: () => void
  onCreated?: (id: string) => void
  onDeleted?: (id: string) => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const [name, setName] = useState("")
  const [systemPrompt, setSystemPrompt] = useState("")

  useEffect(() => {
    if (!open) return
    setName(mode?.name ?? "")
    setSystemPrompt(mode?.systemPrompt ?? "")
  }, [open, mode])

  const createMut = trpc.chatModes.create.useMutation({
    onSuccess: (created) => {
      void utils.chatModes.list.invalidate()
      toast.success(t("hub.modeEditor.created"))
      onCreated?.(created.id)
      onClose()
    },
    onError: (e) => toast.error(e.message || t("hub.modeEditor.createFailed")),
  })

  const updateMut = trpc.chatModes.update.useMutation({
    onSuccess: () => {
      void utils.chatModes.list.invalidate()
      toast.success(t("hub.modeEditor.saved"))
      onClose()
    },
    onError: (e) => toast.error(e.message || t("hub.modeEditor.saveFailed")),
  })

  const deleteMut = trpc.chatModes.delete.useMutation({
    onSuccess: () => {
      void utils.chatModes.list.invalidate()
      if (mode) onDeleted?.(mode.id)
      toast.success(t("hub.modeEditor.deleted"))
      onClose()
    },
    onError: (e) => toast.error(e.message || t("hub.modeEditor.deleteFailed")),
  })

  const busy = createMut.isPending || updateMut.isPending || deleteMut.isPending

  const save = () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error(t("hub.modeEditor.nameRequired"))
      return
    }
    if (mode) {
      updateMut.mutate({
        id: mode.id,
        name: trimmed,
        systemPrompt,
      })
    } else {
      createMut.mutate({ name: trimmed, systemPrompt })
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {mode ? t("hub.modeEditor.editTitle", { name: mode.name }) : t("hub.modeEditor.newTitle")}
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3 py-1">
          <div className="flex flex-col gap-2">
            <label className="text-meta text-muted-foreground">
              {t("hub.modeEditor.name")}
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("hub.modeEditor.namePlaceholder")}
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-2">
            <label className="text-meta text-muted-foreground">
              {t("hub.modeEditor.systemPrompt")}
            </label>
            <Textarea
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder={t("hub.modeEditor.promptPlaceholder")}
              className="min-h-[180px] resize-y"
            />
            <p className="text-meta text-muted-foreground">
              {mode?.id === "hub-default"
                ? t("hub.modeEditor.defaultHint")
                : t("hub.modeEditor.customHint")}
            </p>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <div>
            {mode && mode.id !== "hub-default" ? (
              <Button
                type="button"
                variant="ghost"
                className="text-negative hover:text-negative"
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      t("hub.modeEditor.confirmDelete", { name: mode.name }),
                    )
                  ) {
                    deleteMut.mutate({ id: mode.id })
                  }
                }}
              >
                {t("common.delete")}
              </Button>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={save} disabled={busy}>
              {mode ? t("common.save") : t("common.create")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
