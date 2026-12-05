import { Check, ChevronDown, Copy, ExternalLink, Loader2, X } from "../../icons/gora"
import { useEffect, useRef, useState } from "react"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { LoginSessionController } from "./use-login-session"

/** Drop spinner frames and blank runs so the CLI log stays readable. */
function cleanOutput(output: string): string {
  return output
    .split("\n")
    .filter((line) => line.trim().length > 2)
    .join("\n")
    .trim()
}

/**
 * Shows a running in-app sign-in: the link to open, a device code to copy,
 * an optional field for a code the browser hands back, and the raw CLI
 * output for anything unexpected (the user can type a reply there too).
 */
export function LoginSessionPanel({
  controller,
  codePrompt,
  codePlaceholder,
  runningHint,
  successText,
  onRetry,
}: {
  controller: LoginSessionController
  /** Show a field for pasting a code from the browser (Claude). */
  codePrompt?: string
  codePlaceholder?: string
  runningHint?: string
  successText?: string
  onRetry?: () => void
}) {
  const t = useT()
  const { session, startError, starting } = controller
  const [code, setCode] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const [reply, setReply] = useState("")
  const [copied, setCopied] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (showLog && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [showLog, session?.output])

  useEffect(() => {
    // A finished attempt clears the pasted code so a retry starts clean.
    if (session && session.state !== "running") setSubmitting(false)
  }, [session])

  if (starting && !session) {
    return (
      <div className="flex items-center gap-2 text-meta text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> {t("settingsGeneral.loginSession.starting")}
      </div>
    )
  }

  if (startError && !session) {
    return (
      <div className="space-y-2">
        <p className="text-meta text-negative">{startError}</p>
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        )}
      </div>
    )
  }

  if (!session) return null

  const running = session.state === "running"
  const url = session.urls[0]

  const submitCode = async () => {
    const value = code.trim()
    if (!value) return
    setSubmitting(true)
    const sent = await controller.sendInput(value)
    if (sent) setCode("")
    else setSubmitting(false)
  }

  const sendReply = async (text: string, submit = true) => {
    await controller.sendInput(text, submit)
    setReply("")
  }

  const copyCode = async () => {
    if (!session.deviceCode) return
    try {
      await navigator.clipboard.writeText(session.deviceCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard can be unavailable; the code stays visible.
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex items-center gap-2 text-meta">
        {running ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : session.state === "success" ? (
          <Check className="h-4 w-4 text-positive" />
        ) : (
          <X className="h-4 w-4 text-negative" />
        )}
        <span className="font-medium">{session.title}</span>
        <span className="text-muted-foreground">
          {running
            ? t("settingsGeneral.loginSession.running")
            : session.state === "success"
              ? t("settingsGeneral.loginSession.done")
              : session.state === "cancelled"
                ? t("settingsGeneral.loginSession.cancelled")
                : t("settingsGeneral.loginSession.failed")}
        </span>
        {running && (
          <button
            type="button"
            onClick={() => void controller.cancel()}
            className="ml-auto text-muted-foreground hover:text-foreground"
          >
            {t("common.cancel")}
          </button>
        )}
      </div>

      {running && runningHint && <p className="text-meta text-muted-foreground">{runningHint}</p>}

      {running && session.deviceCode && (
        <div className="flex items-center gap-2">
          <code className="rounded-sm bg-background px-3 py-2 font-mono text-lead tracking-widest shadow-[0_0_0_0.5px_rgba(0,0,0,0.15)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.15)]">
            {session.deviceCode}
          </code>
          <IconAction label={copied ? t("common.copied") : t("settingsGeneral.loginSession.copyCode")} onClick={() => void copyCode()}>
            {copied ? <Check /> : <Copy />}
          </IconAction>
        </div>
      )}

      {running && url && (
        <Button size="sm" variant="secondary" onClick={() => void controller.openUrl(0)} className="gap-2">
          <ExternalLink className="h-4 w-4" />
          {t("settingsGeneral.loginSession.openSignIn")}
        </Button>
      )}

      {running && codePrompt && (
        <div className="space-y-2">
          <p className="text-meta text-muted-foreground">{codePrompt}</p>
          <div className="flex gap-2">
            <Input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submitCode()
              }}
              placeholder={codePlaceholder ?? t("settingsGeneral.loginSession.pasteCode")}
              className="h-8 font-mono text-meta"
              disabled={submitting}
              autoFocus
            />
            <Button size="sm" onClick={() => void submitCode()} disabled={!code.trim() || submitting}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : t("settingsGeneral.loginSession.send")}
            </Button>
          </div>
        </div>
      )}

      {session.state === "success" && successText && (
        <p className="text-meta text-positive">{successText}</p>
      )}

      {session.state === "error" && session.error && (
        <p className="text-meta text-negative break-words">{session.error}</p>
      )}

      {!running && session.state !== "success" && onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      )}

      <div>
        <button
          type="button"
          onClick={() => setShowLog((value) => !value)}
          className="flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn("h-3 w-3 transition-transform", showLog && "rotate-180")} />
          {showLog ? t("settingsGeneral.loginSession.hideOutput") : t("settingsGeneral.loginSession.showOutput")}
        </button>
        {showLog && (
          <div className="mt-2 space-y-2">
            <pre
              ref={logRef}
              className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background p-2 font-mono text-meta text-muted-foreground"
            >
              {cleanOutput(session.output) || t("settingsGeneral.loginSession.noOutput")}
            </pre>
            {running && (
              <div className="flex gap-2">
                <Input
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void sendReply(reply)
                  }}
                  placeholder={t("settingsGeneral.loginSession.replyPlaceholder")}
                  className="h-7 font-mono text-meta"
                />
                <Button size="sm" variant="ghost" onClick={() => void sendReply("", true)}>
                  Enter
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
