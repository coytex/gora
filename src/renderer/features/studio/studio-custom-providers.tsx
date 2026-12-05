import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { ExternalLink, MoreHorizontal } from "../../icons/gora"
import { Switch } from "../../components/ui/switch"
import { useConfirm } from "../../components/ui/confirm-dialog"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import type { StudioError } from "../../../shared/studio"
import type { StudioCustomApprovalSummary, StudioCustomChange, StudioCustomIssue, StudioCustomProviderView, StudioCustomValidation } from "../../../shared/studio-custom-providers"
import { failureText, formatUsd, studioErrorFrom, errorText } from "./studio-model"
import { StudioErrorDetail } from "./studio-error-detail"

type Translate = (key: string, params?: Record<string, string | number>) => string

const providerKindsText = (kinds: readonly string[], t: Translate): string => kinds.map((kind) => t(`studioEngines.kinds.${kind}`)).join(", ")

const openLink = (url: string) => {
  const api = (window as { desktopApi?: { openExternal?: (url: string) => Promise<void> } }).desktopApi
  if (api?.openExternal) void api.openExternal(url)
  else window.open(url, "_blank", "noopener")
}

/** A spec to start from when the owner adds a service by hand: an OpenAI-compatible one (Together, Groq, DeepInfra…). */
export const CUSTOM_SPEC_TEMPLATE = {
  id: "my-service",
  label: "My service",
  homepage: "https://example.com",
  keyUrl: "https://example.com/keys",
  baseUrl: "https://api.example.com/v1",
  auth: { scheme: "bearer" },
  keySlot: "api_key",
  operations: { image: { shape: "openai-compatible" } },
  models: [{ id: "image-model-1", label: "Image model", operation: "image", price: { unit: "image", usd: 0.04 } }],
}

/** The «⋯» menu of a service row: the rare actions. A plain popover, closed by Escape, a click outside or a choice. */
function RowMenu({ label, items }: { label: string; items: { name: string; label: string; onSelect: () => void; danger?: boolean; disabled?: boolean }[] }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false) }
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false) }
    document.addEventListener("mousedown", away)
    document.addEventListener("keydown", key)
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", key) }
  }, [open])
  return (
    <div className="studio-row-menu" ref={box}>
      <button type="button" className="studio-icon-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} data-studio-custom-menu>
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </button>
      {open && (
        <div className="studio-row-menu-list" role="menu">
          {items.map((item) => (
            <button key={item.name} type="button" role="menuitem" className={item.danger ? "is-danger" : undefined} disabled={item.disabled}
              onClick={() => { setOpen(false); item.onSelect() }} data-studio-custom-menu-item={item.name}>{item.label}</button>
          ))}
        </div>
      )}
    </div>
  )
}

export const customSpecTemplateText = (): string => JSON.stringify(CUSTOM_SPEC_TEMPLATE, null, 2)

/** «$0.04 / фото · заявлено агентом» */
export function customPriceText(price: { unit: string; usd: number }, t: Translate, declared: boolean): string {
  const base = t(`studio.price.${price.unit}`, { price: formatUsd(price.usd) })
  return declared ? `${base} · ${t("studio.customProviders.declared")}` : base
}

/** What the owner is asked to allow, in lines: what is sent, to where, which models at which declared price. */
export function StudioCustomSummary({ summary }: { summary: StudioCustomApprovalSummary }) {
  const t = useT()
  const sends = [...new Set(summary.operations.flatMap((operation) => operation.sends))]
  const auth = summary.authScheme === "bearer" ? t("studio.customProviders.authBearer") : t(`studio.customProviders.${summary.authScheme === "header" ? "authHeader" : "authQuery"}`, { name: summary.authName ?? "" })
  return (
    <div className="studio-custom-summary" data-studio-custom-summary>
      <ul>
        {summary.operations.map((operation) => <li key={operation.operation} className="studio-custom-mono">{operation.request}</li>)}
      </ul>
      {sends.length > 0 && <p>{t("studio.customProviders.sendsTitle")}: {sends.map((item) => t(`studio.customProviders.sends.${item}`)).join(", ")}</p>}
      <p>{t("studio.customProviders.authLine", { auth, slot: summary.keySlot })}</p>
      <p>{t("studio.customProviders.limitLine", { count: summary.rateLimitPerMinute })}</p>
      <p className="studio-custom-label">{t("studio.customProviders.modelsTitle")}</p>
      <ul>
        {summary.models.map((model, index) => (
          <li key={`${model.operation}-${model.id ?? index}`}>
            {model.fromList ? t("studio.customProviders.modelFromList") : model.label}
            {model.price ? ` · ${customPriceText(model.price, t, true)}` : ""}
          </li>
        ))}
      </ul>
    </div>
  )
}

export interface CustomRowProps {
  view: StudioCustomProviderView
  busy?: boolean
  /** Saves a key; resolves to the failure to show, or null when saved. */
  onSaveKey: (key: string) => Promise<StudioError | null>
  onClearKey: () => void
  onApprove: () => void
  onDecline: () => void
  onConfirmPrices: () => void
  onToggle: () => void
  onTest: () => void
  onEdit: () => void
  onRemove: () => void
}

/** One agent-added (or hand-added) provider: its state, the key field, price confirmation, on/off, edit, remove. */
export function StudioCustomProviderRow({ view, busy, onSaveKey, onClearKey, onApprove, onDecline, onConfirmPrices, onToggle, onTest, onEdit, onRemove }: CustomRowProps) {
  const t = useT()
  const [editingKey, setEditingKey] = useState(false)
  const [key, setKey] = useState("")
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<StudioError | null>(null)
  const awaiting = view.state === "awaiting-approval"
  const approved = view.approvedAt !== null
  const addedByAgent = view.createdBy.kind === "agent"
  const pending = view.pending
  const closeKey = () => { setEditingKey(false); setKey(""); setFailure(null) }
  const submitKey = async () => {
    const value = key.trim()
    if (!value || saving) return
    setSaving(true)
    setFailure(null)
    try {
      const error = await onSaveKey(value)
      if (error) setFailure(error)
      else closeKey()
    } finally {
      setSaving(false)
    }
  }
  const stateText = t(`studio.customProviders.state.${view.state}`)
  const tail = view.keyTail ? t("studio.customProviders.keyTail", { tail: view.keyTail.slice(-4) }) : null
  const needsPrices = approved && view.pricesDeclared && !view.pricesConfirmed

  return (
    <div className="studio-provider" data-studio-custom-row={view.id} data-state={view.state}>
      <div className="studio-provider-head">
        <div className="min-w-0">
          <div className="studio-provider-name">
            {view.label}
            <span className="studio-provider-kinds">{providerKindsText(view.kinds, t)}</span>
            {addedByAgent && <span className="studio-badge" data-studio-custom-badge="agent">{t("studio.customProviders.badgeAgent")}</span>}
          </div>
          <div className="studio-provider-status" data-studio-custom-status>
            <span className="studio-custom-mono" data-studio-custom-host>{view.host}</span>
            {" · "}
            <span className={view.state === "ready" ? "text-positive" : undefined}>{stateText}</span>
            {tail && view.keySet ? ` · ${tail}` : ""}
          </div>
        </div>
        <div className="studio-provider-actions">
          {awaiting ? (
            <>
              <button type="button" className="studio-secondary" onClick={onDecline} disabled={busy} data-studio-custom-decline>{t("studio.customProviders.decline")}</button>
              <button type="button" className="studio-primary is-compact" onClick={onApprove} disabled={busy} data-studio-custom-approve>{t("studio.customProviders.approve")}</button>
            </>
          ) : (
            <>
              {!editingKey && <button type="button" className="studio-secondary" onClick={() => setEditingKey(true)} data-studio-custom-key-open>{t(view.keySet ? "studio.customProviders.replaceKey" : "studio.customProviders.setKey")}</button>}
              <Switch checked={view.enabled} onCheckedChange={() => onToggle()} disabled={busy} aria-label={t(view.enabled ? "studio.customProviders.disable" : "studio.customProviders.enable")} title={t(view.enabled ? "studio.customProviders.disable" : "studio.customProviders.enable")} data-studio-custom-toggle />
              <RowMenu label={t("studio.customProviders.more")} items={[
                ...(view.keySet ? [{ name: "test", label: t("studio.customProviders.testKey"), onSelect: onTest, disabled: busy }, { name: "clear-key", label: t("studio.customProviders.clearKey"), onSelect: onClearKey, disabled: busy }] : []),
                { name: "edit", label: t("studio.customProviders.edit"), onSelect: onEdit, disabled: busy },
                { name: "remove", label: t("studio.customProviders.remove"), onSelect: onRemove, danger: true, disabled: busy },
              ]} />
            </>
          )}
        </div>
      </div>

      {awaiting && (
        <p className="studio-provider-note" data-studio-custom-pending>{t("studio.customProviders.pendingAdd")}</p>
      )}
      {!awaiting && pending && (
        <div className="studio-custom-pending" data-studio-custom-pending>
          <p className="studio-provider-note">{t("studio.customProviders.pendingUpdate", { changes: pending.changes.map((change: StudioCustomChange) => t(`studio.customProviders.changes.${change}`)).join(", ") })}</p>
          <div className="studio-provider-actions">
            <button type="button" className="studio-secondary" onClick={onDecline} disabled={busy} data-studio-custom-decline>{t("studio.customProviders.decline")}</button>
            <button type="button" className="studio-primary is-compact" onClick={onApprove} disabled={busy} data-studio-custom-approve>{t("studio.customProviders.approve")}</button>
          </div>
        </div>
      )}
      {pending && <StudioCustomSummary summary={pending.summary} />}

      {view.state === "needs-key" && approved && !view.keySet && view.lastError === null && (
        <p className="studio-provider-note" data-studio-custom-needs-key>{t("studio.customProviders.keyClearedNote")}</p>
      )}

      {needsPrices && (
        <div className="studio-custom-prices" data-studio-custom-prices>
          <p className="studio-provider-note">{t("studio.customProviders.pricesUnconfirmed")}</p>
          <button type="button" className="studio-secondary" onClick={onConfirmPrices} disabled={busy} data-studio-custom-confirm-prices>{t("studio.customProviders.confirmPrices")}</button>
        </div>
      )}
      {approved && view.pricesDeclared && view.pricesConfirmed && <p className="studio-provider-note" data-studio-custom-prices-ok>{t("studio.customProviders.pricesConfirmed")}</p>}

      {view.lastError && !editingKey && (
        <div className="studio-provider-error" role="alert">
          {errorText(view.lastError, t)}
          <StudioErrorDetail message={view.lastError.message} />
        </div>
      )}

      {editingKey && (
        <form className="studio-provider-form" onSubmit={(event) => { event.preventDefault(); void submitKey() }}>
          <input
            type="password"
            className="studio-input"
            value={key}
            onChange={(event) => { setKey(event.target.value); if (failure) setFailure(null) }}
            placeholder={view.keyHint || t("studio.customProviders.keyHint")}
            aria-label={t("studio.customProviders.keyLabel", { provider: view.label })}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            data-studio-custom-key-input
          />
          {failure && (
            <p className="studio-provider-error" role="alert">
              {errorText(failure, t)}
              <StudioErrorDetail message={failure.message} />
            </p>
          )}
          <div className="studio-provider-form-row">
            {view.keyUrl && (
              <button type="button" className="studio-link" onClick={() => openLink(view.keyUrl!)}>
                {t("studio.customProviders.whereKey")}
                <ExternalLink className="size-3.5" />
              </button>
            )}
            <span className="flex-1" />
            <button type="button" className="studio-secondary" onClick={closeKey} disabled={saving}>{t("common.cancel")}</button>
            <button type="submit" className="studio-primary is-compact" disabled={!key.trim() || saving} data-studio-custom-key-save>{saving ? t("studio.connections.testing") : t("studio.customProviders.saveKey")}</button>
          </div>
        </form>
      )}

      {awaiting && (
        <div className="studio-provider-actions studio-custom-tools">
          <button type="button" className="studio-secondary" onClick={onRemove} disabled={busy} data-studio-custom-remove>{t("studio.customProviders.remove")}</button>
        </div>
      )}
    </div>
  )
}

export interface SpecFormProps {
  mode: "add" | "edit"
  /** The provider's name in the title (edit). */
  provider?: string
  initialText: string
  validate: (spec: unknown) => Promise<StudioCustomValidation>
  /** Saves the spec (in force at once); throws with the server's message on refusal. */
  save: (spec: unknown, confirmPrices: boolean) => Promise<void>
  onClose: () => void
}

type Checked = { kind: "json"; message: string } | { kind: "issues"; issues: StudioCustomIssue[] } | { kind: "ok"; summary: StudioCustomApprovalSummary } | { kind: "failed"; message: string }

/** The spec as JSON in a code field, with the server's validation under it: manual add and owner edit. */
export function StudioCustomSpecForm({ mode, provider, initialText, validate, save, onClose }: SpecFormProps) {
  const t = useT()
  const [text, setText] = useState(initialText)
  const [checked, setChecked] = useState<Checked | null>(null)
  const [busy, setBusy] = useState<"validate" | "save" | null>(null)
  const [confirmPrices, setConfirmPrices] = useState(false)

  const parse = (): { ok: true; spec: unknown } | { ok: false } => {
    try {
      return { ok: true, spec: JSON.parse(text) }
    } catch (error) {
      setChecked({ kind: "json", message: error instanceof Error ? error.message : String(error) })
      return { ok: false }
    }
  }
  const check = async (spec: unknown): Promise<boolean> => {
    try {
      const result = await validate(spec)
      if (!result.ok) { setChecked({ kind: "issues", issues: result.issues }); return false }
      setChecked({ kind: "ok", summary: result.summary })
      return true
    } catch (error) {
      setChecked({ kind: "failed", message: failureText(error, t) })
      return false
    }
  }
  const onValidate = async () => {
    const parsed = parse()
    if (!parsed.ok || busy) return
    setBusy("validate")
    try { await check(parsed.spec) } finally { setBusy(null) }
  }
  const onSave = async () => {
    const parsed = parse()
    if (!parsed.ok || busy) return
    setBusy("save")
    try {
      if (!(await check(parsed.spec))) return
      await save(parsed.spec, confirmPrices)
    } catch (error) {
      setChecked({ kind: "failed", message: failureText(error, t) })
    } finally {
      setBusy(null)
    }
  }
  const declaresPrices = checked?.kind === "ok" && checked.summary.pricesDeclared

  return (
    <form className="studio-provider studio-custom-editor" onSubmit={(event) => { event.preventDefault(); void onSave() }} data-studio-custom-editor={mode}>
      <div className="studio-provider-name">{mode === "add" ? t("studio.customProviders.editorAddTitle") : t("studio.customProviders.editorEditTitle", { provider: provider ?? "" })}</div>
      <p className="studio-provider-note">{t("studio.customProviders.editorText")}</p>
      <textarea
        className="studio-input studio-custom-code"
        value={text}
        onChange={(event) => { setText(event.target.value); setChecked(null) }}
        aria-label={t("studio.customProviders.editorLabel")}
        spellCheck={false}
        rows={16}
        data-studio-custom-spec
      />
      {mode === "edit" && <p className="studio-provider-note">{t("studio.customProviders.editorHostWarning")}</p>}
      {checked?.kind === "json" && <p className="studio-provider-error" role="alert" data-studio-custom-json-error>{t("studio.customProviders.jsonError", { message: checked.message })}</p>}
      {checked?.kind === "failed" && <p className="studio-provider-error" role="alert" data-studio-custom-failed>{checked.message}</p>}
      {checked?.kind === "issues" && (
        <div className="studio-provider-error" role="alert" data-studio-custom-issues>
          <span>{t("studio.customProviders.issues")}</span>
          <ul className="studio-custom-issues">
            {checked.issues.map((issue, index) => <li key={index}><span className="studio-custom-mono">{issue.path}</span>: {issue.message}</li>)}
          </ul>
        </div>
      )}
      {checked?.kind === "ok" && (
        <>
          <p className="studio-provider-note text-positive" data-studio-custom-valid>{t("studio.customProviders.valid", { host: checked.summary.host, count: checked.summary.models.length })}</p>
          <StudioCustomSummary summary={checked.summary} />
        </>
      )}
      {declaresPrices && (
        <label className="studio-custom-check">
          <input type="checkbox" checked={confirmPrices} onChange={(event) => setConfirmPrices(event.target.checked)} data-studio-custom-confirm-check />
          <span>{t("studio.customProviders.confirmPricesCheck")}</span>
        </label>
      )}
      <div className="studio-provider-form-row">
        <button type="button" className="studio-secondary" onClick={() => void onValidate()} disabled={busy !== null} data-studio-custom-validate>
          {busy === "validate" ? t("studio.customProviders.validating") : t("studio.customProviders.validate")}
        </button>
        <span className="flex-1" />
        <button type="button" className="studio-secondary" onClick={onClose} disabled={busy === "save"}>{t("common.cancel")}</button>
        <button type="submit" className="studio-primary is-compact" disabled={busy !== null || !text.trim()} data-studio-custom-save>
          {busy === "save" ? t("studio.customProviders.saving") : t("studio.customProviders.save")}
        </button>
      </div>
    </form>
  )
}

type Editor = { mode: "add" } | { mode: "edit"; id: string; label: string; text: string }

/** The list of custom providers under the built-in ones, with the manual add. Renders nothing while loading. */
export function StudioCustomProviders() {
  const t = useT()
  const utils = trpc.useUtils()
  const confirm = useConfirm()
  const list = trpc.studio.customProviders.useQuery(undefined, { refetchInterval: 5000 })
  const approve = trpc.studio.customProviderApprove.useMutation()
  const decline = trpc.studio.customProviderDecline.useMutation()
  const remove = trpc.studio.customProviderRemove.useMutation()
  const setKey = trpc.studio.customProviderSetKey.useMutation()
  const clearKey = trpc.studio.customProviderClearKey.useMutation()
  const confirmPrices = trpc.studio.customProviderConfirmPrices.useMutation()
  const setEnabled = trpc.studio.customProviderSetEnabled.useMutation()
  const test = trpc.studio.customProviderTest.useMutation()
  const add = trpc.studio.customProviderAdd.useMutation()
  const update = trpc.studio.customProviderUpdate.useMutation()
  const [editor, setEditor] = useState<Editor | null>(null)
  const [working, setWorking] = useState<string | null>(null)
  useEffect(() => { if (editor?.mode === "edit" && list.data && !list.data.some((view) => view.id === editor.id)) setEditor(null) }, [list.data, editor])

  const refresh = () => { void utils.studio.customProviders.invalidate(); void utils.studio.providers.invalidate(); void utils.studio.catalog.invalidate() }
  const run = async (view: StudioCustomProviderView, action: () => Promise<unknown>, done?: string) => {
    setWorking(view.id)
    try {
      await action()
      if (done) toast.success(done)
    } catch (error) {
      toast.error(t("studio.customProviders.actionFailed", { provider: view.label }), { description: failureText(error, t) })
    } finally {
      setWorking(null)
      refresh()
    }
  }

  const saveKey = async (view: StudioCustomProviderView, key: string): Promise<StudioError | null> => {
    try {
      await setKey.mutateAsync({ id: view.id, key })
      refresh()
      toast.success(t("studio.customProviders.keySaved", { provider: view.label }))
      return null
    } catch (error) {
      return studioErrorFrom(error)
    }
  }
  const runTest = (view: StudioCustomProviderView) => run(view, async () => {
    const result = await test.mutateAsync({ id: view.id })
    if (result.ok) toast.success(t("studio.customProviders.testOk", { provider: view.label }))
    else toast.error(t("studio.customProviders.testFailed", { provider: view.label }), { description: result.error ? failureText(result.error, t) : undefined })
  })
  const onRemove = async (view: StudioCustomProviderView) => {
    if (!(await confirm({ title: t("studio.customProviders.removeTitle", { provider: view.label }), description: t("studio.customProviders.removeText"), confirmText: t("studio.customProviders.remove") }))) return
    await run(view, () => remove.mutateAsync({ id: view.id }))
  }
  const onEdit = async (view: StudioCustomProviderView) => {
    await run(view, async () => {
      const detail = await utils.studio.customProvider.fetch({ id: view.id })
      const spec = detail?.spec ?? detail?.proposed
      if (spec) setEditor({ mode: "edit", id: view.id, label: view.label, text: JSON.stringify(spec, null, 2) })
    })
  }

  const views = list.data ?? []
  if (list.isLoading && !list.data) return null
  return (
    <div className="studio-custom-providers" data-studio-custom-providers>
      <div className="studio-custom-head">
        <div className="min-w-0">
          <div className="studio-provider-name">{t("studio.customProviders.title")}</div>
          <p className="studio-provider-note">{t("studio.customProviders.text")}</p>
        </div>
        {!editor && <button type="button" className="studio-secondary" onClick={() => setEditor({ mode: "add" })} data-studio-custom-add>{t("studio.customProviders.add")}</button>}
      </div>
      {list.error && <p className="studio-provider-error" role="alert">{t("studio.customProviders.loadFailed")}. {failureText(list.error, t)}</p>}
      {editor && (
        <StudioCustomSpecForm
          key={editor.mode === "edit" ? editor.id : "add"}
          mode={editor.mode}
          provider={editor.mode === "edit" ? editor.label : undefined}
          initialText={editor.mode === "edit" ? editor.text : customSpecTemplateText()}
          validate={(spec) => utils.studio.customProviderValidate.fetch({ spec }, { staleTime: 0 })}
          save={async (spec, confirm) => {
            if (editor.mode === "add") {
              const detail = await add.mutateAsync({ spec, confirmPrices: confirm || undefined })
              toast.success(t("studio.customProviders.added", { provider: detail.label }))
            } else {
              const detail = await update.mutateAsync({ id: editor.id, spec, confirmPrices: confirm || undefined })
              toast.success(t("studio.customProviders.updated", { provider: detail.label }))
            }
            refresh()
            setEditor(null)
          }}
          onClose={() => setEditor(null)}
        />
      )}
      {views.map((view) => (
        <StudioCustomProviderRow
          key={view.id}
          view={view}
          busy={working === view.id}
          onSaveKey={(key) => saveKey(view, key)}
          onClearKey={() => void run(view, () => clearKey.mutateAsync({ id: view.id }))}
          onApprove={() => void run(view, () => approve.mutateAsync({ id: view.id, version: view.pending?.version ?? "" }))}
          onDecline={() => void run(view, () => decline.mutateAsync({ id: view.id, version: view.pending?.version ?? "" }))}
          onConfirmPrices={() => void run(view, () => confirmPrices.mutateAsync({ id: view.id }))}
          onToggle={() => void run(view, () => setEnabled.mutateAsync({ id: view.id, enabled: !view.enabled }))}
          onTest={() => void runTest(view)}
          onEdit={() => void onEdit(view)}
          onRemove={() => void onRemove(view)}
        />
      ))}
    </div>
  )
}
