/**
 * Imperative confirm / prompt dialogs (replacement for window.confirm / window.prompt).
 *
 * Mount `<ConfirmDialogHost />` once at the app root (App.tsx, next to the Toaster).
 *
 *   const confirm = useConfirm()
 *   const ok = await confirm({ title: "Удалить сервер?", description: "…", confirmText: "Удалить", destructive: true })
 *
 *   const prompt = usePrompt()
 *   const name = await prompt({ title: "Новое имя", defaultValue: "…", placeholder: "…" })  // string | null
 *
 * Outside React (stores, helpers): `confirmDialog(opts)` / `promptDialog(opts)` — same signatures.
 * If the host is not mounted they fall back to the native dialogs so nothing silently resolves.
 */
import * as React from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./alert-dialog"
import { Input } from "./input"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"

export interface ConfirmOptions {
  title: React.ReactNode
  description?: React.ReactNode
  confirmText?: string
  cancelText?: string
  destructive?: boolean
}

export interface PromptOptions {
  title: React.ReactNode
  description?: React.ReactNode
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  cancelText?: string
  /** Return a message to block submission, or null when valid. */
  validate?: (value: string) => string | null
  /** Accept an empty string (default: the confirm button is disabled while empty). */
  allowEmpty?: boolean
}

type Request =
  | { kind: "confirm"; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: "prompt"; opts: PromptOptions; resolve: (value: string | null) => void }

let hostListener: ((req: Request) => void) | null = null

function dispatch(req: Request): boolean {
  if (!hostListener) return false
  hostListener(req)
  return true
}

const plain = (node: React.ReactNode) => (typeof node === "string" ? node : "")

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!dispatch({ kind: "confirm", opts, resolve })) {
      // eslint-disable-next-line no-alert
      resolve(globalThis.confirm?.([plain(opts.title), plain(opts.description)].filter(Boolean).join("\n")) ?? false)
    }
  })
}

export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    if (!dispatch({ kind: "prompt", opts, resolve })) {
      // eslint-disable-next-line no-alert
      resolve(globalThis.prompt?.(plain(opts.title), opts.defaultValue ?? "") ?? null)
    }
  })
}

export function useConfirm(): (opts: ConfirmOptions) => Promise<boolean> {
  return React.useCallback(confirmDialog, [])
}

export function usePrompt(): (opts: PromptOptions) => Promise<string | null> {
  return React.useCallback(promptDialog, [])
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

export function ConfirmDialogHost() {
  const [queue, setQueue] = React.useState<Request[]>([])
  const current = queue[0] ?? null

  React.useEffect(() => {
    hostListener = (req) => setQueue((q) => [...q, req])
    return () => { hostListener = null }
  }, [])

  const finish = () => setQueue((q) => q.slice(1))

  if (!current) return null
  if (current.kind === "confirm") {
    return <ConfirmView key={queue.length} req={current} onDone={finish} />
  }
  return <PromptView key={queue.length} req={current} onDone={finish} />
}

function ConfirmView({ req, onDone }: { req: Extract<Request, { kind: "confirm" }>; onDone: () => void }) {
  const t = useT()
  const { opts, resolve } = req
  const settled = React.useRef(false)
  const settle = (ok: boolean) => {
    if (settled.current) return
    settled.current = true
    resolve(ok)
    onDone()
  }
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) settle(false) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{opts.title}</AlertDialogTitle>
          {opts.description && <AlertDialogDescription className="mt-2">{opts.description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => settle(false)}>{opts.cancelText ?? t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            autoFocus
            onClick={() => settle(true)}
            className={cn(opts.destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90 shadow-none")}
          >
            {opts.confirmText ?? t("core.confirmDialog.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function PromptView({ req, onDone }: { req: Extract<Request, { kind: "prompt" }>; onDone: () => void }) {
  const t = useT()
  const { opts, resolve } = req
  const [value, setValue] = React.useState(opts.defaultValue ?? "")
  const [error, setError] = React.useState<string | null>(null)
  const settled = React.useRef(false)
  const inputRef = React.useRef<HTMLInputElement>(null)

  const settle = (v: string | null) => {
    if (settled.current) return
    settled.current = true
    resolve(v)
    onDone()
  }

  const submit = () => {
    const trimmed = value.trim()
    if (!opts.allowEmpty && !trimmed) return
    const message = opts.validate?.(value) ?? null
    if (message) { setError(message); return }
    settle(value)
  }

  const canSubmit = opts.allowEmpty || value.trim().length > 0

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) settle(null) }}>
      <AlertDialogContent onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); inputRef.current?.select() }}>
        <form onSubmit={(e) => { e.preventDefault(); submit() }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{opts.title}</AlertDialogTitle>
            {opts.description && <AlertDialogDescription className="mt-2">{opts.description}</AlertDialogDescription>}
          </AlertDialogHeader>
          <AlertDialogBody>
            <Input
              ref={inputRef}
              value={value}
              placeholder={opts.placeholder}
              onChange={(e) => { setValue(e.target.value); if (error) setError(null) }}
              aria-invalid={!!error}
              className={cn(error && "border-negative")}
            />
            {error && <p className="mt-1 text-meta text-negative">{error}</p>}
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel type="button" onClick={() => settle(null)}>{opts.cancelText ?? t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction type="submit" disabled={!canSubmit} onClick={(e) => { e.preventDefault(); submit() }}>
              {opts.confirmText ?? t("common.save")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
