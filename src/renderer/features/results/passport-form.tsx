"use client"

import { useEffect, useState } from "react"
import { toast } from "sonner"
import { PASSPORT_FIELDS, type PassportField } from "../../../shared/passport"
import { Button } from "../../components/ui/button"
import { Textarea } from "../../components/ui/textarea"
import { Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"

const SINGLE_LINE: readonly PassportField[] = ["name", "phone", "address", "hours", "tone"]

/** The page of facts about the project's business. The same form in the dialog and in the project's settings. */
export function PassportForm({ projectId, onSaved }: { projectId: string; onSaved?: () => void }) {
  const t = useT()
  const utils = trpc.useUtils()
  const query = trpc.passport.get.useQuery({ projectId }, { retry: false })
  const save = trpc.passport.save.useMutation()
  const [draft, setDraft] = useState<Record<PassportField, string> | null>(null)
  const [dirty, setDirty] = useState(false)

  useEffect(() => {
    if (!query.data || dirty) return
    setDraft(Object.fromEntries(PASSPORT_FIELDS.map((field) => [field, query.data![field]])) as Record<PassportField, string>)
  }, [query.data, dirty])

  if (!draft) {
    return (
      <div className="flex items-center gap-2 py-4 text-meta text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("chat.preview.passport.loading")}
      </div>
    )
  }

  const submit = async () => {
    try {
      await save.mutateAsync({ projectId, fields: draft })
      setDirty(false)
      void utils.passport.get.invalidate({ projectId })
      void utils.results.list.invalidate()
      void utils.results.forChat.invalidate()
      toast.success(t("chat.preview.passport.saved"))
      onSaved?.()
    } catch {
      toast.error(t("chat.preview.passport.saveFailed"))
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="passport-form">
      {PASSPORT_FIELDS.map((field) => (
        <label key={field} className="flex min-w-0 flex-col gap-1">
          <span className="text-meta text-muted-foreground">{t(`chat.preview.passport.fields.${field}`)}</span>
          {SINGLE_LINE.includes(field) ? (
            <input
              value={draft[field]}
              onChange={(event) => {
                setDirty(true)
                setDraft({ ...draft, [field]: event.target.value })
              }}
              placeholder={t(`chat.preview.passport.hints.${field}`)}
              className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-body outline-none focus:border-primary"
              data-testid={`passport-${field}`}
            />
          ) : (
            <Textarea
              value={draft[field]}
              rows={field === "extra" ? 3 : 2}
              onChange={(event) => {
                setDirty(true)
                setDraft({ ...draft, [field]: event.target.value })
              }}
              placeholder={t(`chat.preview.passport.hints.${field}`)}
              className="min-h-0 resize-y"
              data-testid={`passport-${field}`}
            />
          )}
        </label>
      ))}
      <div className="flex justify-end">
        <Button size="sm" disabled={save.isPending || !dirty} onClick={() => void submit()} data-testid="passport-save">
          {save.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
          {t("chat.preview.passport.save")}
        </Button>
      </div>
    </div>
  )
}
