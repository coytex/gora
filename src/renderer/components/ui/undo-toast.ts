/**
 * deleteWithUndo — the standard "delete with undo" toast (sonner).
 *
 *   await deleteWithUndo({
 *     label: "Сервер «prod»",         // shown as «Удалено: Сервер «prod»»
 *     run:  () => api.delete(id),     // performs the deletion (may be async); called immediately
 *     undo: () => api.restore(id),    // called if the user clicks «Отменить» within `duration` ms
 *     duration?: 6000,
 *     onUndone?: () => void,          // after a successful undo (e.g. invalidate queries)
 *     description?: string,
 *   })
 *
 * Two strategies are supported by callers:
 *   1. Optimistic: `run` deletes right away; `undo` recreates/restores.
 *   2. Deferred: pass `deferred: true` — `run` is called only when the toast expires
 *      (and never if «Отменить» is pressed). Use when there is no restore API;
 *      hide the item locally in the meantime.
 *
 * Returns a promise resolving to `{ undone: boolean }` once the toast is settled.
 */
import { toast } from "sonner"
import { translate } from "../../lib/i18n"

export interface DeleteWithUndoOptions {
  label: string
  run: () => void | Promise<void>
  undo?: () => void | Promise<void>
  onUndone?: () => void
  description?: string
  duration?: number
  deferred?: boolean
}

export const UNDO_TOAST_DURATION = 6000

export function deleteWithUndo(opts: DeleteWithUndoOptions): Promise<{ undone: boolean }> {
  const duration = opts.duration ?? UNDO_TOAST_DURATION
  return new Promise((resolve) => {
    let settled = false
    let undone = false

    const settle = () => {
      if (settled) return
      settled = true
      resolve({ undone })
    }

    const start = opts.deferred ? Promise.resolve() : Promise.resolve(opts.run()).catch((e) => {
      toast.error(e instanceof Error ? e.message : String(e))
      settled = true
      resolve({ undone: false })
      throw e
    })

    start.then(
      () => {
        if (settled) return
        const id = toast(translate("core.undoToast.deleted", { label: opts.label }), {
          description: opts.description,
          duration,
          action: {
            label: translate("core.undoToast.undo"),
            onClick: async () => {
              if (settled) return
              undone = true
              try {
                if (!opts.deferred) await opts.undo?.()
                opts.onUndone?.()
                toast.success(translate("core.undoToast.restored"), { duration: 2000 })
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e))
                undone = false
              } finally {
                toast.dismiss(id)
                settle()
              }
            },
          },
          onDismiss: () => { if (!undone) finalize() },
          onAutoClose: () => { if (!undone) finalize() },
        })

        const finalize = () => {
          if (settled) return
          if (opts.deferred) {
            Promise.resolve(opts.run())
              .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
              .finally(settle)
          } else {
            settle()
          }
        }
      },
      () => { /* error already reported */ },
    )
  })
}
