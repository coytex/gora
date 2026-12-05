"use client"

import { useState } from "react"
import { Check, Copy } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import type { Translate } from "../../../shared/i18n"
import type { StudioError } from "../../../shared/studio"
import { errorText } from "./studio-model"

/** A message that is a language-pack key (the server names some of its own texts that way) says nothing as raw text. */
const isKey = (message: string) => /^studio[A-Za-z]*(\.[A-Za-z0-9-]+)+$/.test(message)

/** The raw text behind an error, or null when there is none worth showing. */
export const detailOf = (message: string | null | undefined): string | null => {
  const text = message?.trim()
  return text && !isKey(text) ? text : null
}

/**
 * The provider's or the machine's own words, kept out of the way: a small «Подробности» disclosure with the text in monospace
 * and a copy button. The owner reads the Russian line above it; this is for whoever has to look into it.
 */
export function StudioErrorDetail({ message, className }: { message: string | null | undefined; className?: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const text = detailOf(message)
  if (!text) return null
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { /* the text can still be selected by hand */ }
  }
  return (
    <details className={`studio-error-detail${className ? ` ${className}` : ""}`} data-studio-error-detail>
      <summary>{t("studio.error.details")}</summary>
      <pre className="studio-error-raw">{text}</pre>
      <button type="button" className="studio-link" onClick={() => void copy()} data-studio-error-copy>
        {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
        {t(copied ? "studio.error.detailsCopied" : "studio.error.copyDetails")}
      </button>
    </details>
  )
}

/**
 * The line for an engine's failure. Whatever Docker said when it could not create the container is shown in «Подробности»; the
 * line itself names the case the owner can act on (no access to the models folder) or just says the engine did not start.
 */
export function engineErrorText(error: Pick<StudioError, "code" | "message">, t: Translate): string {
  const start = error.code === "internal" || error.code === "engine-unavailable" || error.code === "engine-start-failed"
  if (start && /permission denied|mount source|mkdir/i.test(error.message ?? "")) return t("studio.error.engineFolder")
  if (error.code === "internal") return t("studio.error.engineStartFailed")
  return errorText(error, t)
}
