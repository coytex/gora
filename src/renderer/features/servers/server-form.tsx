import { useState } from "react"
import { toast } from "sonner"
import { trpcClient } from "../../lib/trpc"
import { translate, useT } from "../../lib/i18n"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Copy } from "../../icons/gora"
import { Input } from "../../components/ui/input"
import { Textarea } from "../../components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import type { ServerRecord } from "../../../main/lib/servers/types"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { CollectionDetail } from "../settings/settings-collection"
import { SettingsCaption, SettingsGroup, SettingsRow, SettingsSection, SettingsStatus } from "../settings/settings-layout"

const NONE = "__none__"
const msg = (e: unknown) => (e instanceof Error ? e.message : translate("settings.servers.operationFailed"))

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="settings-field">
      <span className="settings-field-label">{label}</span>
      {children}
      {hint && <span className="settings-field-hint">{hint}</span>}
    </label>
  )
}

function CopyBox({ text }: { text: string }) {
  const t = useT()
  return (
    <div className="settings-collection-copy">
      <code>{text}</code>
      <IconAction label={t("common.copy")} onClick={() => { void navigator.clipboard?.writeText(text); toast.success(t("common.copied")) }}><Copy /></IconAction>
    </div>
  )
}

export function ServerForm({ server, others, onSaved, onCancel }: {
  server: ServerRecord | null
  others: ServerRecord[]
  onSaved: (id: string) => void
  onCancel: () => void
}) {
  const t = useT()
  const [name, setName] = useState(server?.name ?? "")
  const [host, setHost] = useState(server?.host ?? "")
  const [port, setPort] = useState(String(server?.sshPort ?? 22))
  const [username, setUsername] = useState(server?.username ?? "")
  const [keyMode, setKeyMode] = useState<"generate" | "paste">("generate")
  const [privateKey, setPrivateKey] = useState("")
  const [via, setVia] = useState(server?.viaServerId ?? NONE)
  const [saving, setSaving] = useState(false)
  const [publicKey, setPublicKey] = useState<string | null>(server?.publicKey ?? null)
  const [fingerprints, setFingerprints] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [id, setId] = useState<string | null>(server?.id ?? null)

  const basePayload = () => ({
    name: name.trim(),
    host: host.trim() || null,
    sshPort: Number(port) || 22,
    username: username.trim(),
    viaServerId: via === NONE ? null : via,
  })

  const save = async (): Promise<string | null> => {
    if (!name.trim() || !username.trim() || (!host.trim() && via === NONE)) { toast.error(t("settings.servers.form.fillRequired")); return null }
    setSaving(true)
    try {
      const secrets = keyMode === "paste" && privateKey.trim() ? { privateKey } : {}
      const saved = id
        ? await trpcClient.servers.update.mutate({ id, ...basePayload(), ...secrets })
        : await trpcClient.servers.create.mutate({ ...basePayload(), host: host.trim(), ...secrets } as never)
      setId(saved.id)
      setPrivateKey("")
      return saved.id
    } catch (e) { toast.error(msg(e)); return null }
    finally { setSaving(false) }
  }

  const generate = async () => {
    setBusy(true)
    try {
      const sid = await save()
      if (!sid) return
      const r = await trpcClient.servers.generateKey.mutate({ id: sid })
      setPublicKey(r.publicKey); setKeyMode("generate")
    } catch (e) { toast.error(msg(e)) } finally { setBusy(false) }
  }

  const scan = async () => {
    setBusy(true)
    try {
      const sid = await save()
      if (!sid) return
      const r = await trpcClient.servers.scanHostKey.mutate({ id: sid })
      setFingerprints(r.fingerprints)
      if (!r.fingerprints.length) toast.error(t("settings.servers.form.noHostKey"))
    } catch (e) { toast.error(msg(e)) } finally { setBusy(false) }
  }

  const pin = async () => {
    if (!id || !fingerprints?.length) return
    setBusy(true)
    try {
      await trpcClient.servers.pinHostKey.mutate({ id, fingerprints })
      toast.success(t("settings.servers.form.hostKeyPinned")); setFingerprints(null)
    } catch (e) { toast.error(msg(e)) } finally { setBusy(false) }
  }

  const done = async () => { const sid = await save(); if (sid) onSaved(sid) }
  const candidates = others.filter(s => s.id !== id)

  const dirty = !server ? Boolean(name || host || username) : (name !== server.name || host !== (server.host ?? "") || username !== server.username)

  return (
    <CollectionDetail
      dirty={dirty}
      title={server ? t("settings.servers.form.titleEdit") : t("settings.servers.form.titleNew")}
      description={t("settings.servers.form.description")}
      actions={<>
        <Button variant="ghost" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button size="sm" disabled={saving || busy} onClick={done}>{saving ? t("settings.servers.form.saving") : t("common.save")}</Button>
      </>}
    >
      <SettingsSection title={t("settings.servers.form.address")}>
        <div className="settings-card">
          <div className="settings-collection-grid">
            <Field label={t("settings.servers.form.name")}><Input value={name} onChange={e => setName(e.target.value)} /></Field>
            <Field label={t("settings.servers.form.host")}><Input value={host} onChange={e => setHost(e.target.value)} placeholder={t("settings.servers.form.hostPlaceholder")} /></Field>
            <Field label={t("settings.servers.form.port")}><Input value={port} inputMode="numeric" onChange={e => setPort(e.target.value)} /></Field>
            <Field label={t("settings.servers.form.user")}><Input value={username} onChange={e => setUsername(e.target.value)} /></Field>
          </div>
        </div>
        <SettingsGroup>
          <SettingsRow label={t("settings.servers.form.via")} description={t("settings.servers.form.viaHint")}>
            <Select value={via} onValueChange={setVia}>
              <SelectTrigger aria-label={t("settings.servers.form.via")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t("settings.servers.form.direct")}</SelectItem>
                {candidates.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title={t("settings.servers.form.sshKeyTitle")} description={t("settings.servers.form.sshKeyDescription")}>
        <div className="settings-card">
          <SegmentedControl size="sm" aria-label={t("settings.servers.form.keySource")} value={keyMode} onChange={setKeyMode}
            options={[{ value: "generate", label: t("settings.servers.form.generate") }, { value: "paste", label: t("settings.servers.form.pastePrivate") }]} />
          {keyMode === "generate" ? (<>
            <div><Button type="button" variant="outline" size="sm" disabled={busy || saving} onClick={generate}>{publicKey ? t("settings.servers.form.regenerate") : t("settings.servers.form.generateKey")}</Button></div>
            {publicKey && (<>
              <CopyBox text={publicKey} />
              <SettingsCaption>{t("settings.servers.form.addKeyHint")}</SettingsCaption>
              <CopyBox text={`echo '${publicKey}' >> ~/.ssh/authorized_keys`} />
            </>)}
          </>) : (
            <Textarea aria-label={t("settings.servers.form.privateKey")} value={privateKey} onChange={e => setPrivateKey(e.target.value)} rows={5} spellCheck={false} autoComplete="off"
              placeholder={server?.hasPrivateKey ? t("settings.servers.form.keySavedPlaceholder") : "-----BEGIN OPENSSH PRIVATE KEY-----"} className="font-mono" />
          )}
        </div>
        <SettingsGroup>
          <SettingsRow label={t("settings.servers.form.hostKey")} description={server?.hostKeys && !fingerprints ? t("settings.servers.form.verified") : t("settings.servers.form.scanHint")}>
            {server?.hostKeys && !fingerprints && <SettingsStatus tone="ok">{t("settings.servers.form.verified")}</SettingsStatus>}
            <Button type="button" variant="outline" size="sm" disabled={busy || saving} onClick={scan}>{t("settings.servers.form.scan")}</Button>
          </SettingsRow>
          {fingerprints && fingerprints.length > 0 && (
            <SettingsRow stacked label={t("settings.servers.form.fingerprints")} description={t("settings.servers.form.fingerprintsHint")}>
              <div className="settings-stack settings-stack-tight">
                <ul className="settings-stack settings-stack-tight list-none p-0 m-0">{fingerprints.map(f => <li key={f}><code className="settings-collection-mono">{f}</code></li>)}</ul>
                <div><Button type="button" size="sm" disabled={busy} onClick={pin}>{t("settings.servers.form.confirm")}</Button></div>
              </div>
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>
    </CollectionDetail>
  )
}
