/**
 * The check before an install («Установка плагина»): what the archive is, what it brings, which servers it talks to and
 * what Gora will not run. The owner reads the text of every skill before anything is stored.
 */
import { useState } from "react"
import { AlertTriangle, ChevronDown, ChevronRight, Check, Download, Loader2, X } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { Dialog, DialogContent, DialogTitle } from "../../../ui/dialog"
import { Button } from "../../../ui/button"
import { IconAction } from "../../../ui/icon-action"
import type { ExtCapabilitiesLike } from "./ext-model"

export interface InspectResult {
  stageToken: string
  meta: { id: string; name: string; description: string; version: string | null; iconDataUrl: string | null; homepage: string | null }
  sha256: string
  skills: Array<{ name: string; description: string; bytes: number; preview: string; files?: string[] }>
  servers: Array<{ name: string; host: string }>
  unsupported: Array<{ kind: string; name: string; reason: string }>
  capabilities: ExtCapabilitiesLike
  existing: { version: string | null; sha256: string } | null
  serversDiff?: { added: string[]; removed: string[] } | null
}

export function PluginMark({ iconDataUrl, name, size = 36 }: { iconDataUrl: string | null; name: string; size?: number }) {
  // A plugin logo is its own picture; without one the first letter in a Gora-blue tile.
  return iconDataUrl
    ? <img src={iconDataUrl} alt="" width={size} height={size} className="ext-mark" style={{ width: size, height: size }} />
    : <span className="ext-mark ext-mark-letter" style={{ width: size, height: size }} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
}

export function InspectBody({ result, busy, onInstall, onClose }: { result: InspectResult; busy: boolean; onInstall: () => void; onClose: () => void }) {
  const t = useT()
  const [open, setOpen] = useState<string | null>(null)
  const same = result.existing?.sha256 === result.sha256
  const update = !!result.existing && !same
  return (
    <div className="ext-inspect" data-ext-inspect={result.meta.id}>
      <header className="ext-inspect-head">
        <PluginMark iconDataUrl={result.meta.iconDataUrl} name={result.meta.name} size={40} />
        <div className="ext-inspect-title">
          <DialogTitle className="ext-inspect-name">{result.meta.name}</DialogTitle>
          <span className="ext-meta">{result.meta.version ? t("settingsAgents.plugins.ext.version", { version: result.meta.version }) : t("settingsAgents.plugins.ext.dialog.unknownVersion")} · <span className="settings-collection-mono" title={result.sha256}>{result.sha256.slice(0, 12)}</span></span>
        </div>
        <IconAction label={t("settingsAgents.plugins.ext.dialog.close")} onClick={onClose}><X aria-hidden="true" className="h-4 w-4" /></IconAction>
      </header>
      <p className="ext-desc">{result.meta.description}</p>
      <p className="ext-note" data-ext-declarative><Check aria-hidden="true" className="h-3.5 w-3.5" />{t("settingsAgents.plugins.ext.dialog.declarative")}</p>
      {result.existing && <p className="ext-note" data-ext-existing>{same ? t("settingsAgents.plugins.ext.dialog.existingSame") : t("settingsAgents.plugins.ext.dialog.existing", { version: result.existing.version ?? t("settingsAgents.plugins.ext.dialog.unknownVersion") })}</p>}
      {result.serversDiff && (result.serversDiff.added.length > 0 || result.serversDiff.removed.length > 0) && (
        <p className="ext-note ext-warn" role="alert" data-ext-servers-diff><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />{t("settingsAgents.plugins.ext.dialog.serversMoved", { servers: [...result.serversDiff.added.map((item) => `+${item}`), ...result.serversDiff.removed.map((item) => `−${item}`)].join(", ") })}</p>
      )}
      {result.skills.length > 0 && (
        <section className="ext-block" aria-label={t("settingsAgents.plugins.ext.dialog.skills")}>
          <h4 className="ext-block-title">{t("settingsAgents.plugins.ext.dialog.skills")}</h4>
          {result.skills.map((skill) => (
            <div key={skill.name} className="ext-skill" data-ext-skill={skill.name}>
              <button type="button" className="ext-skill-head" aria-expanded={open === skill.name} onClick={() => setOpen(open === skill.name ? null : skill.name)} title={t("settingsAgents.plugins.ext.dialog.skillPreview")}>
                {open === skill.name ? <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />}
                <span className="settings-collection-mono">{skill.name}</span>
                <span className="ext-meta">{skill.description}</span>
              </button>
              {open === skill.name && <><pre className="ext-pre">{skill.preview}</pre>{skill.files && skill.files.length > 0 && <p className="ext-meta">{t("settingsAgents.plugins.ext.dialog.skillFiles", { files: skill.files.join(", ") })}</p>}</>}
            </div>
          ))}
        </section>
      )}
      {result.servers.length > 0 && (
        <section className="ext-block" aria-label={t("settingsAgents.plugins.ext.dialog.servers")}>
          <h4 className="ext-block-title">{t("settingsAgents.plugins.ext.dialog.servers")}</h4>
          <ul className="ext-list">{result.servers.map((server) => <li key={server.name}><span className="settings-collection-mono">{server.name}</span><span className="ext-meta">{server.host}</span></li>)}</ul>
        </section>
      )}
      {result.unsupported.length > 0 && (
        <section className="ext-block ext-unsupported" data-ext-unsupported aria-label={t("settingsAgents.plugins.ext.dialog.unsupported")}>
          <h4 className="ext-block-title"><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />{t("settingsAgents.plugins.ext.dialog.unsupported")}</h4>
          <ul className="ext-list">{result.unsupported.map((item) => <li key={`${item.kind}:${item.name}`} className="ext-greyed"><span className="settings-collection-mono">{item.name}</span><span className="ext-meta">{t(`settingsAgents.plugins.ext.kind.${item.kind}`)}</span></li>)}</ul>
          <p className="ext-meta">{t("settingsAgents.plugins.ext.dialog.unsupportedNote")}</p>
        </section>
      )}
      <footer className="ext-inspect-foot">
        <Button size="sm" className="gap-2" disabled={busy || same} onClick={onInstall} data-ext-confirm>
          {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
          {update ? t("settingsAgents.plugins.ext.update") : t("settingsAgents.plugins.ext.install")}
        </Button>
      </footer>
    </div>
  )
}

export function InspectDialog({ result, busy, onInstall, onClose }: { result: InspectResult | null; busy: boolean; onInstall: () => void; onClose: () => void }) {
  return (
    <Dialog open={!!result} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="ext-dialog" showCloseButton={false}>
        {result && <InspectBody result={result} busy={busy} onInstall={onInstall} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}
