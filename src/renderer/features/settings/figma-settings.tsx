"use client"

import { useState } from "react"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { SettingsActions, SettingsCaption, SettingsGroup, SettingsRow, SettingsSection, SettingsStatus } from "./settings-layout"

/**
 * Settings → Интеграции → Figma: the personal access token. Write-only: the field takes a value and sends it, the server checks it with
 * Figma and puts it in the vault; what comes back is "set" and the last four characters, never the token.
 */
export function FigmaSettings() {
  const t = useT()
  const status = trpc.designFigma.tokenStatus.useQuery(undefined, { retry: false })
  const utils = trpc.useUtils()
  const [value, setValue] = useState("")
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null)
  const set = trpc.designFigma.tokenSet.useMutation({
    onSuccess: () => { setValue(""); setMessage({ tone: "ok", text: t("structure.figmaImport.settings.saved") }); void utils.designFigma.tokenStatus.invalidate() },
    onError: (e) => setMessage({ tone: "error", text: e.message }),
  })
  const clear = trpc.designFigma.tokenClear.useMutation({ onSuccess: () => { setMessage(null); void utils.designFigma.tokenStatus.invalidate() } })
  const configured = status.data?.configured === true
  return (
    <SettingsSection id="figma" title={t("structure.figmaImport.settings.title")} description={t("structure.figmaImport.settings.description")}>
      <SettingsGroup>
        <SettingsRow label={t("structure.figmaImport.settings.token")} description={t("structure.figmaImport.settings.tokenHint")} stacked>
          <div className="flex w-full items-center gap-2">
            <Input
              type="password" autoComplete="off" spellCheck={false} value={value} placeholder={t("structure.figmaImport.settings.placeholder")}
              onChange={(e) => { setValue(e.target.value); setMessage(null) }} aria-label={t("structure.figmaImport.settings.token")} data-testid="figma-token-input"
              onKeyDown={(e) => { if (e.key === "Enter" && value.trim().length >= 10 && !set.isPending) set.mutate({ token: value.trim() }) }}
            />
            <Button size="sm" disabled={value.trim().length < 10 || set.isPending} onClick={() => set.mutate({ token: value.trim() })} data-testid="figma-token-save">{t("structure.figmaImport.settings.save")}</Button>
          </div>
        </SettingsRow>
      </SettingsGroup>
      <SettingsActions>
        {set.isPending ? <SettingsStatus>{t("structure.figmaImport.settings.checking")}</SettingsStatus>
          : message ? <SettingsStatus tone={message.tone} data-testid="figma-token-message">{message.text}</SettingsStatus>
          : configured ? <SettingsStatus tone="ok" data-testid="figma-token-status">{t("structure.figmaImport.settings.set", { hint: status.data?.hint ?? "" })}</SettingsStatus>
          : <SettingsCaption data-testid="figma-token-status">{t("structure.figmaImport.settings.notSet")}</SettingsCaption>}
        {configured ? <Button size="sm" variant="ghost" onClick={() => clear.mutate()} disabled={clear.isPending} data-testid="figma-token-clear">{t("structure.figmaImport.settings.clear")}</Button> : null}
      </SettingsActions>
    </SettingsSection>
  )
}
