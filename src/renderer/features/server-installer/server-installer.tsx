/**
 * <ServerInstaller mode="rent" | "own"/>: screens 4a-4f of the design (stage 2), as the plain two-column flow of the
 * approved mockup (2026-12-03): rent or find the machine, enter the address and the password, a short check in plain
 * rows, then the installation with its live log, then «Готово». It talks to the engine in the main process
 * (`serverInstaller.*`); this component only holds what the person typed. The password lives in this component's state
 * from the form until it has been sent, then it is cleared.
 *
 * Inside the first-run wizard the screens publish their place in the shell (step bar, picture, remark, back arrow, the
 * live log) and draw the left column; in the Settings dialog they draw one column and the log under the form.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { useReducedMotion } from "motion/react"
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select"
import { useT } from "../../lib/i18n"
import { StepTransition, progressPercent, type StepDirection } from "../../lib/gora-motion"
import type { DiscoveredHost, ImageChoice, ImageRequest, InstallOptions, InstallSnapshot, InstallerMode, ReachState } from "../../../shared/server-installer"
import { createInstallerApi, type InstallerApi, type LocalTailscale } from "./installer-api"
import {
  AUTO_RETRY_CODES, AUTO_RETRY_MAX, AUTO_RETRY_SECONDS,
  appendTech, buildLogModel, checkRows, currentAction, gb as gbText, defaultOptions, describeFailure, describeImageSource, describeInstallerError, describeReach, errorParts, failureActions, firstStop, pickConnectHost, progressOf, validAccess, validPort, validRegistryRef, type TechByStep,
} from "./installer-model"
import { ImageSourcePicker, InstallerHostContext, Note, OptionCheck, PartnerLinks, RemoteAccessPicker, Screen, type InstallerHost } from "./screens"
import { InstallLogPanel } from "./install-log"
import { useShellLog, useHasShell } from "../onboarding/wizard-shell"
import { focusProps } from "../onboarding/wizard-focus"
import { Calm, CheckRow, Choices, Field, How, HowItem, More, Plain, Primary, Second, TextInput, TodoNow, Under, Wait } from "../onboarding/wizard-ui"
import { WIcon } from "../onboarding/wizard-icons"
import { ChangedDiagram, DoneDiagram, Letter, NextPlan, OrderPage, WhereDiagram, planOf } from "../onboarding/wizard-visuals"

type ScreenId = "loading" | "resume" | "specs" | "discover" | "access" | "hostchanged" | "check" | "install" | "done" | "rolled-back"

interface Form {
  host: string
  port: string
  user: string
  mode: "password" | "key"
  password: string
  keyFile: string
  passphrase: string
}

export interface ServerInstallerProps {
  mode: InstallerMode
  /** Called once this computer is connected to the new server (the app is restarting into server mode). */
  onDone?: () => void
  onCancel?: () => void
  /** First-run wizard contract (server-installer-contract.ts): back arrow, finish (the wizard restarts), leave the server path. */
  audience?: "solo" | "team"
  onBack?: () => void
  onFinished?: (result: { connected: boolean; restartRequired: boolean }) => void
  onSwitchToLocal?: () => void
  /** Hosted by the first-run wizard: the wizard shell owns the window and the back arrow. Absent in the Settings dialog. */
  embedded?: boolean
  /** The Settings dialog draws the «one screen back» arrow on its own row and takes the handler through this. */
  registerBack?: (handler: (() => void) | null) => void
  /** Test seam; the default talks to the main process. */
  api?: InstallerApi
  /** Test seam: milliseconds between the rows of the check appearing (0: all at once). */
  pace?: number
}

const defaultApi = createInstallerApi()
const NO_FACTS = null
const SAMPLE_HOST = "203.0.113.10"

/** The order screens follow, for the direction of the slide between them. */
const SCREEN_ORDER: ScreenId[] = ["loading", "resume", "specs", "discover", "access", "hostchanged", "check", "install", "done", "rolled-back"]

/** Causes that belong to the password field rather than to the address. */
const PASSWORD_CAUSES = new Set(["auth", "passphrase", "password-disabled", "no-admin", "key-not-accepted", "throttled", "no-key-file"])

export function ServerInstaller({ mode, audience = "solo", onDone, onFinished, onCancel: onCancelProp, onBack, embedded = false, registerBack, api = defaultApi, pace = 420 }: ServerInstallerProps) {
  const onCancel = onCancelProp ?? onBack
  const t = useT()
  const reduced = useReducedMotion() === true
  const hasShell = useHasShell()
  const team = audience === "team"
  const own = mode === "own"
  const plan = planOf(team)
  const [screen, setScreen] = useState<ScreenId>("loading")
  const [form, setForm] = useState<Form>({ host: "", port: "22", user: mode === "rent" ? "root" : "", mode: "password", password: "", keyFile: "", passphrase: "" })
  const [snapshot, setSnapshot] = useState<InstallSnapshot | null>(null)
  const [config, setConfig] = useState<{ imageConfigured: boolean; image: ImageChoice } | null>(null)
  const [imageRequest, setImageRequest] = useState<ImageRequest>({ kind: "auto" })
  const [registryDraft, setRegistryDraft] = useState("")
  const [resume, setResume] = useState<Awaited<ReturnType<InstallerApi["resumeInfo"]>>>(null)
  const [error, setError] = useState<{ text: string; cause: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [fp, setFp] = useState<{ fingerprints: string[]; changed: boolean } | null>(null)
  const [options, setOptions] = useState<InstallOptions>(() => defaultOptions(mode, NO_FACTS))
  const [found, setFound] = useState<DiscoveredHost[] | null>(null)
  const [lanPick, setLanPick] = useState<string | null>(null)
  const [reach, setReach] = useState<ReachState | null>(null)
  const [mac, setMac] = useState("")
  const [woken, setWoken] = useState(false)
  const [confirm, setConfirm] = useState<"stop" | "rollback" | null>(null)
  const [localTs, setLocalTs] = useState<LocalTailscale>("absent")
  const [via, setVia] = useState<string | undefined>(undefined)
  const [finishing, setFinishing] = useState<"idle" | "connecting" | "restarting">("idle")
  const [rebooting, setRebooting] = useState(false)
  const [showPass, setShowPass] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [accessNote, setAccessNote] = useState<string | null>(null)
  const [revealed, setRevealed] = useState(0)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [scan, setScan] = useState(0)
  const [tech, setTech] = useState<TechByStep>({})
  const rollbackPending = useRef(false)
  const autoRetries = useRef(0)
  const first: ScreenId = mode === "rent" ? "specs" : "discover"

  const ctx = useMemo(() => ({ host: form.host.trim(), port: validPort(form.port) ?? 22, user: form.user.trim() }), [form.host, form.port, form.user])
  const phase = snapshot?.phase
  const fail = (e: unknown) => setError({ text: describeInstallerError(t, e, ctx), cause: errorParts(e).cause })

  // Start: is there an unfinished installation, is an image configured, then follow the engine.
  useEffect(() => {
    let alive = true
    void api.config().then((c) => alive && setConfig(c)).catch(() => alive && setConfig({ imageConfigured: false, image: { origin: "none", ref: null } }))
    void api.resumeInfo().then(async (info) => {
      if (!alive) return
      if (info?.finished) {
        // Gora is already on the server; only this computer is not connected yet: straight to «Готово».
        try {
          const next = await api.resume()
          if (!alive) return
          setSnapshot(next)
          if (next.phase === "done") { setScreen("done"); return }
        } catch {
          // fall through to the resume question, which signs in again
        }
        if (!alive) return
      }
      setResume(info)
      setScreen(info ? "resume" : first)
    }).catch(() => alive && setScreen(first))
    const stop = api.watch((s) => alive && setSnapshot(s))
    return () => { alive = false; stop() }
  }, [api, first])

  useEffect(() => {
    if (screen !== "discover") return
    let alive = true
    setFound(null)
    void api.discover().then((list) => { if (alive) { setFound(list); setLanPick((current) => current ?? (list[0] ? `${list[0].host}:${list[0].port}` : null)) } }).catch(() => alive && setFound([]))
    return () => { alive = false }
  }, [api, screen, scan])

  // The engine decides when the run is over; the screens follow.
  useEffect(() => {
    if (screen === "install" && phase === "done") setScreen("done")
    if (phase === "rolled-back") { setScreen("rolled-back"); setConfirm(null) }
  }, [phase, screen])

  useEffect(() => {
    if (screen !== "done") return
    let alive = true
    void api.localTailscale().then((s) => alive && setLocalTs(s)).catch(() => undefined)
    return () => { alive = false }
  }, [api, screen])

  const direction = useRef<StepDirection>(1)
  const previousScreen = useRef<ScreenId>(screen)
  if (previousScreen.current !== screen) {
    direction.current = SCREEN_ORDER.indexOf(screen) >= SCREEN_ORDER.indexOf(previousScreen.current) ? 1 : -1
    previousScreen.current = screen
  }
  const host = useMemo<InstallerHost>(() => ({ embedded, registerBack, backInHeader: !embedded && Boolean(registerBack) }), [embedded, registerBack])

  const set = useCallback(<K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value })), [])

  // The raw lines of the host log belong to the step that was going on when they arrived (the «Показать команды» view).
  useEffect(() => {
    if (snapshot) setTech((previous) => appendTech(previous, snapshot.steps, snapshot.logTail, new Date().toTimeString().slice(0, 8)))
  }, [snapshot])

  const evaluation = snapshot?.evaluation
  // The rows of the check appear one after another, then the verdict.
  const rows = useMemo(() => (evaluation ? checkRows(t, evaluation) : []), [evaluation]) // eslint-disable-line react-hooks/exhaustive-deps -- the language does not change mid-flow
  useEffect(() => {
    if (screen !== "check" || !evaluation) { setRevealed(0); return }
    if (pace === 0 || reduced) { setRevealed(rows.length); return }
    setRevealed(0)
    const timers = rows.map((_, index) => setTimeout(() => setRevealed(index + 1), 500 + index * pace))
    return () => timers.forEach(clearTimeout)
  }, [screen, evaluation, rows, pace, reduced])

  // The live log: one model for the right column (or the block under the form in the dialog).
  const steps = snapshot?.steps ?? []
  const failed = steps.find((s) => s.status === "failed") ?? steps.find((s) => s.status === "running" && snapshot?.phase === "paused")
  const code = snapshot?.error?.code
  const stuck = snapshot?.phase === "failed" || snapshot?.phase === "paused"
  const logModel = useMemo(
    () => (screen === "install" || screen === "done" ? buildLogModel(t, { steps, logTail: snapshot?.logTail ?? [], phase: snapshot?.phase, failure: stuck ? code : undefined, tech }) : null),
    [screen, snapshot, tech], // eslint-disable-line react-hooks/exhaustive-deps -- `steps`, `code`, `stuck` come from the snapshot
  )

  const loadLog = useCallback(async () => {
    try { return await api.fullLog() } catch { return snapshot?.logTail ?? [] }
  }, [api, snapshot])
  const copyLog = useCallback(async () => {
    const lines = await loadLog()
    try { await navigator.clipboard?.writeText(lines.join("\n")); toast.success(t("serverInstaller.common.copied")) } catch { /* clipboard unavailable */ }
  }, [loadLog, t])
  const logNode = useMemo(() => (logModel ? <InstallLogPanel model={logModel} onCopy={() => void copyLog()} /> : null), [logModel, copyLog])
  useShellLog(logNode)

  // A failure that clears up by itself: Gora tries again after a short count, a few times.
  const autoRetry = screen === "install" && stuck && code !== undefined && AUTO_RETRY_CODES.includes(code) && autoRetries.current < AUTO_RETRY_MAX && confirm === null
  useEffect(() => {
    if (!autoRetry) { setCountdown(null); return }
    let left = AUTO_RETRY_SECONDS
    setCountdown(left)
    const timer = setInterval(() => {
      left -= 1
      if (left <= 0) {
        clearInterval(timer)
        autoRetries.current += 1
        setCountdown(null)
        void api.retry().catch(fail)
      } else setCountdown(left)
    }, 1000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one count per failure, not per render
  }, [autoRetry, code, api])

  const checkReach = useCallback(async () => {
    const port = validPort(form.port)
    if (!form.host.trim() || port === null) return
    setWoken(false)
    setReach(await api.reach({ host: form.host.trim(), port }).catch(() => "timeout" as ReachState))
  }, [api, form.host, form.port])

  const submitAccess = async () => {
    const port = validPort(form.port)
    if (!validAccess(form) || port === null) return
    setBusy(true)
    setError(null)
    try {
      const scanned = await api.scanHostKey({ host: form.host.trim(), port, user: form.user.trim(), mode })
      setFp(scanned)
      if (scanned.changed) { setScreen("hostchanged"); setBusy(false); return }
      await confirmFingerprint(false)
    } catch (e) {
      fail(e)
      setBusy(false)
    }
  }

  /** The server was recognised (or the owner said it was reinstalled): only now does the password leave this window. */
  const confirmFingerprint = async (reinstalled: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await api.confirmHostKey({ reinstalled })
    } catch (e) {
      fail(e)
      setBusy(false)
      return
    }
    try {
      const next = await api.authorize(form.mode === "password" ? { mode: "password", password: form.password } : { mode: "key", keyFile: form.keyFile.trim(), passphrase: form.passphrase || undefined })
      setForm((f) => ({ ...f, password: "", passphrase: "" }))
      setSnapshot(next)
      setOptions(defaultOptions(mode, next.facts))
      setAccessNote(null)
      if (rollbackPending.current) {
        rollbackPending.current = false
        setScreen("install")
        await api.rollback().catch(fail)
      } else {
        setScreen("check")
      }
    } catch (e) {
      setForm((f) => ({ ...f, password: "", passphrase: "" }))
      fail(e)
      setScreen("access")
    } finally {
      setBusy(false)
    }
  }

  const startInstall = async () => {
    setBusy(true)
    setError(null)
    autoRetries.current = 0
    setTech({})
    try {
      setSnapshot(await (imageRequest.kind === "auto" ? api.start(options) : api.start(options, imageRequest)))
      setScreen("install")
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const attachExisting = async () => {
    setBusy(true)
    setError(null)
    try {
      setSnapshot(await api.connectExisting())
      setScreen("install")
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  /** The owner chose another image source in the protection settings (or went back to the automatic one). */
  const chooseImage = async (request: ImageRequest) => {
    try {
      const next = await api.config(request)
      setImageRequest(request)
      setConfig(next)
    } catch (e) {
      fail(e)
    }
  }

  const pickImage = async () => {
    const picked = await api.pickImageFile().catch(() => ({ path: null }))
    if (picked.path) await chooseImage({ kind: "file", path: picked.path })
  }

  const pickKey = async () => {
    const picked = await api.pickKeyFile().catch(() => ({ path: null }))
    if (picked.path) setForm((f) => ({ ...f, keyFile: picked.path!, mode: "key" }))
  }

  const askRollback = async () => {
    setConfirm(null)
    try {
      await api.rollback()
    } catch (e) {
      // The installer's key is gone (or never was here): ask for the administrator again, then undo.
      if (errorParts(e).cause === "auth" || errorParts(e).cause === "wrong-phase") {
        rollbackPending.current = true
        setError(null)
        setAccessNote(t("serverInstaller.access.leadRollback"))
        setScreen("access")
      } else fail(e)
    }
  }

  const finish = async () => {
    setFinishing("connecting")
    setError(null)
    try {
      await api.connectOwner({ host: via ?? pickConnectHost(snapshot?.connectHosts ?? [], localTs) })
      setFinishing("restarting")
      if (onFinished) onFinished({ connected: true, restartRequired: true })
      else {
        await api.restart().catch(() => undefined)
        onDone?.()
      }
    } catch (e) {
      setFinishing("idle")
      fail(e)
    }
  }

  const reboot = async () => {
    setRebooting(true)
    await api.reboot().catch(() => undefined)
  }

  const startOver = async () => {
    await api.reset().catch(() => undefined)
    setError(null)
    setFp(null)
    setReach(null)
    setScreen(first)
  }

  /** «Проверить снова»: the password is not kept, so the form comes back with the address filled in. */
  const backToAccess = async (note: string | null) => {
    await api.reset().catch(() => undefined)
    setError(null)
    setFp(null)
    setAccessNote(note)
    setScreen("access")
  }

  const cancelAll = () => {
    void api.reset().catch(() => undefined)
    onCancel?.()
  }

  const openExternal = (url: string) => api.openExternal(url)
  const copySpec = async () => {
    const mem = t("serverInstaller.common.gb", { n: plan.memGb })
    const disk = t("serverInstaller.common.gb", { n: plan.diskGb })
    try { await navigator.clipboard?.writeText(`Ubuntu 24.04, ${mem}, ${disk}`) } catch { /* clipboard unavailable */ }
    toast.success(t("serverInstaller.rent.s2Copied", { mem, disk }))
  }
  const pastePassword = async () => {
    try { const text = await navigator.clipboard?.readText(); if (text) set("password", text.trim()) } catch { /* clipboard unavailable */ }
  }

  const errorLine = (where: "host" | "pass") => {
    if (!error) return undefined
    const passwordy = error.cause !== null && PASSWORD_CAUSES.has(error.cause)
    return (where === "pass") === passwordy ? error.text : undefined
  }

  // ── screens ────────────────────────────────────────────────────────────────
  const content: ReactNode = (() => {
  if (screen === "loading") {
    // Not a skeleton: only the unfinished-run lookup is pending (a few ms); a placeholder here flashed rows before the first screen.
    return <div className="min-h-[120px] w-full" data-testid="installer-loading" />
  }

  if (screen === "resume" && resume) {
    return (
      <Screen
        title={t("serverInstaller.resume.title", { host: resume.host })}
        lead={t("serverInstaller.resume.lead", { done: resume.done, total: resume.total })}
        shell={{ id: "resume", path: "main", step: 2, p: 0.33, say: t("serverInstaller.resume.say"), artKey: "plan", back: Boolean(onCancel) }}
        handlers={{ art: () => <NextPlan />, onBack: onCancel }}
      >
        {error ? <Note tone="error">{error.text}</Note> : null}
        <Primary busy={busy} icon={null} onClick={async () => {
          setBusy(true)
          try {
            set("host", resume.host); set("port", String(resume.port)); set("user", resume.user)
            const next = await api.resume()
            setSnapshot(next)
            if (next.phase === "authorizing") { setError(null); setAccessNote(t("serverInstaller.resume.signIn")); setFp(null); setScreen("access") } else setScreen(next.phase === "done" ? "done" : "install")
          } catch (e) { fail(e) } finally { setBusy(false) }
        }}>{t("serverInstaller.resume.resume")}</Primary>
        <Under><Plain onClick={async () => { await api.discardResume().catch(() => undefined); setResume(null); setScreen(first) }}>{t("serverInstaller.resume.fresh")}</Plain></Under>
      </Screen>
    )
  }

  if (screen === "specs") {
    const mem = t("serverInstaller.common.gb", { n: plan.memGb })
    const disk = t("serverInstaller.common.gb", { n: plan.diskGb })
    return (
      <Screen
        title={t("serverInstaller.rent.title")}
        lead={t("serverInstaller.rent.lead", { price: t(team ? "serverInstaller.rent.priceTeam" : "serverInstaller.rent.priceSolo") })}
        shell={{ id: "rent", path: "main", step: 2, p: 0.33, say: t("serverInstaller.rent.say"), artKey: `order:${team}`, back: Boolean(onCancel) }}
        handlers={{ art: () => <OrderPage team={team} />, onBack: onCancel }}
      >
        <How>
          <HowItem n={1} title={t("serverInstaller.rent.s1Title")}><PartnerLinks onOpen={openExternal} /></HowItem>
          <HowItem n={2} title={t("serverInstaller.rent.s2Title")}>
            <p className="text-[13.5px] text-ink-secondary text-pretty">{t("serverInstaller.rent.s2Body", { mem, disk })} <Plain data-copy-spec onClick={() => void copySpec()}>{t("serverInstaller.rent.s2Copy")}</Plain></p>
          </HowItem>
          <HowItem n={3} title={t("serverInstaller.rent.s3Title")}><p className="text-[13.5px] text-ink-secondary text-pretty">{t("serverInstaller.rent.s3Body")}</p></HowItem>
        </How>
        <Primary data-have-server onClick={() => setScreen("access")}>{t("serverInstaller.rent.have")}</Primary>
        <Under>{t("serverInstaller.rent.skipAsk")} <Plain onClick={() => setScreen("access")}>{t("serverInstaller.rent.skip")}</Plain></Under>
        <More title={t("serverInstaller.rent.moreTitle")}>
          <p>{t("serverInstaller.rent.moreBody1")}</p>
          <p>{t("serverInstaller.rent.moreBody2")}</p>
        </More>
      </Screen>
    )
  }

  if (screen === "discover") {
    const meta = (say: string, id: string) => ({ id, path: "main" as const, step: 2, p: 0.33, say, artKey: "lan", back: Boolean(onCancel) })
    const art = { art: () => <WhereDiagram where="own" team={team} />, onBack: onCancel }
    const manual = () => { setScreen("access") }
    const searchAgain = () => setScan((n) => n + 1)
    if (found === null) {
      return (
        <Screen title={t("serverInstaller.lan.title")} lead={t("serverInstaller.lan.lead")} shell={meta(t("serverInstaller.lan.sayFound"), "lan")} handlers={art}>
          <div data-testid="discovered"><Wait>{t("serverInstaller.lan.searching")}</Wait></div>
        </Screen>
      )
    }
    if (found.length === 0) {
      return (
        <Screen title={t("serverInstaller.lan.noneTitle")} lead={t("serverInstaller.lan.noneLead")} shell={meta(t("serverInstaller.lan.sayNone"), "lan-none")} handlers={art}>
          <div data-testid="discovered">
            <Calm className="mb-[18px]" items={[
              { icon: "power", title: t("serverInstaller.lan.check1"), body: t("serverInstaller.lan.check1Sub") },
              { icon: "laptop", title: t("serverInstaller.lan.check2"), body: t("serverInstaller.lan.check2Sub") },
              { icon: "box", title: t("serverInstaller.lan.check3"), body: t("serverInstaller.lan.check3Sub") },
            ]} />
            <Primary icon="refresh" data-search-again onClick={searchAgain}>{t("serverInstaller.lan.again")}</Primary>
            <Under>{t("serverInstaller.lan.knowAddress")} <Plain data-manual onClick={manual}>{t("serverInstaller.lan.manualShort")}</Plain></Under>
          </div>
        </Screen>
      )
    }
    const picked = found.find((h) => `${h.host}:${h.port}` === lanPick) ?? found[0]!
    return (
      <Screen title={t("serverInstaller.lan.title")} lead={t("serverInstaller.lan.lead")} shell={meta(t("serverInstaller.lan.sayFound"), "lan")} handlers={art}>
        <div data-testid="discovered">
          <Choices<string>
            label={t("serverInstaller.lan.title")}
            value={`${picked.host}:${picked.port}`}
            onChange={setLanPick}
            options={found.map((h) => ({ value: `${h.host}:${h.port}`, title: h.name, desc: <>{h.service === "gora" ? t("serverInstaller.lan.gora") : t("serverInstaller.lan.ssh")} <span className="text-muted-foreground">· {h.host}</span></> }))}
          />
          <Primary onClick={() => { set("host", picked.host); set("port", String(picked.port)); setReach(null); setScreen("access") }}>{t("serverInstaller.common.continue")}</Primary>
          <Under>{t("serverInstaller.lan.next")}</Under>
          <More title={t("serverInstaller.lan.moreTitle")}>
            <p>{t("serverInstaller.lan.moreBody1")}</p>
            <p><Plain onClick={searchAgain}>{t("serverInstaller.lan.again")}</Plain> · <Plain data-manual onClick={manual}>{t("serverInstaller.lan.manual")}</Plain></p>
            <p>{t("serverInstaller.lan.moreBody2")}</p>
          </More>
        </div>
      </Screen>
    )
  }

  if (screen === "access") {
    const canSubmit = validAccess(form) && !busy
    const keyMode = form.mode === "key"
    const hostError = errorLine("host")
    const passError = errorLine("pass")
    const wasRollback = rollbackPending.current
    const back = () => { const rolling = rollbackPending.current; rollbackPending.current = false; setError(null); setAccessNote(null); setScreen(rolling ? "install" : first) }
    return (
      <Screen
        title={t("serverInstaller.access.title")}
        lead={accessNote ?? (wasRollback ? t("serverInstaller.access.leadRollback") : t(own ? "serverInstaller.access.leadOwn" : "serverInstaller.access.leadRent"))}
        shell={{ id: "access", path: "main", step: 2, p: 0.66, say: t(own ? "serverInstaller.access.sayOwn" : "serverInstaller.access.sayRent"), artKey: `access:${own}`, back: true }}
        handlers={{ art: () => (own ? <WhereDiagram where="own" team={team} /> : <Letter />), onBack: back }}
      >
        <form onSubmit={(e) => { e.preventDefault(); void submitAccess() }}>
          <Field label={t("serverInstaller.access.host")} error={hostError}>
            <TextInput
              value={form.host}
              placeholder={t("serverInstaller.access.hostPlaceholder", { host: SAMPLE_HOST })}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(hostError)}
              {...focusProps("host")}
              onBlur={() => { focusProps("host").onBlur(); if (own) void checkReach() }}
              onChange={(e) => { set("host", e.target.value); setReach(null); setError(null) }}
            />
          </Field>
          {own && reach ? (
            <div className="-mt-2 mb-4 flex flex-col gap-2">
              <Note tone={reach === "ok" ? "info" : "warn"}>{describeReach(t, reach, validPort(form.port) ?? 22)}</Note>
              {reach === "timeout" ? (
                <div className="flex items-end gap-2">
                  <Field label={t("serverInstaller.reach.wakeLabel")} className="mb-0 flex-1"><TextInput small value={mac} placeholder="aa:bb:cc:dd:ee:ff" onChange={(e) => setMac(e.target.value)} /></Field>
                  <Second className="h-[38px]" disabled={mac.replace(/[^0-9a-f]/gi, "").length !== 12} onClick={() => void api.wake({ mac }).then(() => setWoken(true)).catch(() => undefined)}>{t("serverInstaller.reach.wake")}</Second>
                  <Plain className="pb-2.5 text-[13px]" onClick={() => void checkReach()}>{t("serverInstaller.reach.check")}</Plain>
                </div>
              ) : null}
              {woken ? <p className="text-[13px] text-muted-foreground">{t("serverInstaller.reach.woken")}</p> : null}
            </div>
          ) : null}
          {keyMode ? (
            <Field label={t("serverInstaller.access.keyPassphrase")} error={passError} hint={form.keyFile}>
              <TextInput type="password" autoComplete="off" aria-invalid={Boolean(passError)} value={form.passphrase} onChange={(e) => { set("passphrase", e.target.value); setError(null) }} />
            </Field>
          ) : (
            <Field
              label={t("serverInstaller.access.password")}
              error={passError}
              after={passError && error?.cause === "auth" ? (
                <small className="mt-1 block text-[13px] text-muted-foreground">{t("serverInstaller.access.resetAsk")} <Plain data-reset onClick={(e) => { e.preventDefault(); setResetOpen(!resetOpen) }}>{t("serverInstaller.access.reset")}</Plain>{resetOpen ? <span className="mt-1 block">{t("serverInstaller.access.resetHelp")}</span> : null}</small>
              ) : null}
            >
              <span className="relative block">
                <TextInput
                  type={showPass ? "text" : "password"}
                  value={form.password}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(passError)}
                  className="pr-[128px]"
                  {...focusProps("pass")}
                  onChange={(e) => { set("password", e.target.value); setError(null) }}
                />
                <span className="absolute right-1.5 top-1.5 flex gap-0.5">
                  <button type="button" data-paste onClick={() => void pastePassword()} className="inline-flex h-[34px] items-center gap-1.5 rounded-md px-[9px] text-[13px] text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground">{t("serverInstaller.access.paste")}</button>
                  <button type="button" data-eye aria-label={showPass ? t("serverInstaller.access.hide") : t("serverInstaller.access.show")} title={showPass ? t("serverInstaller.access.hide") : t("serverInstaller.access.show")} onClick={() => setShowPass(!showPass)} className="inline-flex h-[34px] items-center rounded-md px-[9px] text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground"><WIcon name="eye" className="h-[17px] w-[17px]" /></button>
                </span>
              </span>
            </Field>
          )}
          {!error ? (
            <p className="-mt-0.5 mb-[18px] flex gap-[9px] text-[13.5px] text-ink-secondary text-pretty"><WIcon name="lock" className="mt-0.5 h-[17px] w-[17px] text-muted-foreground" /><span>{t("serverInstaller.access.safe")}</span></p>
          ) : null}
          <Primary type="submit" data-connect disabled={!canSubmit} busy={busy}>{busy ? t("serverInstaller.access.connecting") : t("serverInstaller.access.connect")}</Primary>
          <More title={t(own ? "serverInstaller.access.moreOwn" : "serverInstaller.access.moreRent")}>
            <Field label={t("serverInstaller.access.user")} hint={t("serverInstaller.access.userHint")} className="mb-0 max-w-[260px]">
              <TextInput small value={form.user} placeholder="root" autoComplete="off" spellCheck={false} {...focusProps("user")} onChange={(e) => set("user", e.target.value)} />
            </Field>
            {form.user.trim() && form.user.trim() !== "root" ? <p>{t("serverInstaller.access.sudoNote")}</p> : null}
            <Field label={t("serverInstaller.access.port")} className="mb-0 max-w-[120px]">
              <TextInput small value={form.port} inputMode="numeric" autoComplete="off" onChange={(e) => { set("port", e.target.value); setReach(null) }} />
            </Field>
            <p>{t("serverInstaller.access.keyNote")}</p>
            <p>
              <Plain data-pick-key onClick={() => void pickKey()}>{t("serverInstaller.access.keyPick")}</Plain>
              {keyMode ? <> · <Plain onClick={() => set("mode", "password")}>{t("serverInstaller.access.keyBack")}</Plain></> : null}
            </p>
          </More>
        </form>
      </Screen>
    )
  }

  if (screen === "hostchanged") {
    return (
      <Screen
        title={t("serverInstaller.hostChanged.title")}
        lead={t("serverInstaller.hostChanged.lead", { host: ctx.host })}
        icon="alert"
        tone="bad"
        shell={{ id: "hostchanged", path: "main", step: 2, p: 0.66, say: t("serverInstaller.hostChanged.say"), artKey: "changed", back: true }}
        handlers={{ art: () => <ChangedDiagram />, onBack: () => { setError(null); setScreen("access") } }}
      >
        <TodoNow>{t("serverInstaller.hostChanged.todo")}</TodoNow>
        {error ? <Note tone="error">{error.text}</Note> : null}
        <Primary icon={null} disabled={busy} data-stay onClick={() => { setError(null); void api.reset(); setScreen("access") }}>{t("serverInstaller.hostChanged.stay")}</Primary>
        <Under><Plain data-reinstalled disabled={busy} onClick={() => void confirmFingerprint(true)}>{t("serverInstaller.hostChanged.reinstalled")}</Plain></Under>
        <More title={t("serverInstaller.hostChanged.moreTitle")}>
          <p>{t("serverInstaller.hostChanged.moreBody")}</p>
          {(fp?.fingerprints ?? []).map((print) => <p key={print}><code className="break-all font-mono text-xs select-text" data-testid="fingerprint">{print}</code></p>)}
        </More>
      </Screen>
    )
  }

  if (screen === "check") {
    const checkShell = (say: string, artKey: string) => ({ id: "check", path: "main" as const, step: 2, p: 1, say, artKey, back: true })
    const toAccess = { onBack: () => void startOver() }
    const hostLabel = ctx.host || SAMPLE_HOST
    const rowsDone = Boolean(evaluation) && revealed >= rows.length
    if (!evaluation || !rowsDone) {
      return (
        <Screen title={t("serverInstaller.check.title")} lead={t("serverInstaller.check.lead", { host: hostLabel })} shell={checkShell(t("serverInstaller.check.say"), "plan")} handlers={{ art: () => <NextPlan />, ...toAccess }}>
          <div className="mb-[18px] border-t border-hairline" data-testid="check-list">
            {(evaluation ? rows : (["os", "memory", "disk", "internet"] as const).map((id) => ({ id, label: t({ os: "serverInstaller.check.rowOs", memory: "serverInstaller.check.rowMemory", disk: "serverInstaller.check.rowDisk", internet: "serverInstaller.check.rowInternet" }[id]), verdict: "", level: "ok" as const, fact: undefined }))).map((row, index) => (
              <CheckRow key={row.id} index={index} label={row.label} verdict={row.verdict} fact={row.fact} state={evaluation && index < revealed ? (row.level === "ok" ? "ok" : row.level) : "wait"} />
            ))}
          </div>
          <Wait>{t("serverInstaller.check.wait")}</Wait>
        </Screen>
      )
    }
    const installable = evaluation.canInstall && !evaluation.alreadyInstalled
    const imageRow = installable ? describeImageSource(t, config?.image ?? null) : null
    const imageNeeded = installable && config?.image.origin === "none"
    const imagePicker = (needed: boolean) => (
      <ImageSourcePicker
        needed={needed}
        registryRef={registryDraft}
        onRegistryRef={setRegistryDraft}
        onPickFile={() => void pickImage()}
        canUseRegistry={validRegistryRef(registryDraft)}
        onUseRegistry={() => void chooseImage({ kind: "registry", ref: registryDraft.trim() })}
      />
    )
    const resultRows = (list: typeof rows) => (
      <div className="mb-[18px] border-t border-hairline" data-testid="check-list">
        {list.map((row, index) => <CheckRow key={row.id} index={index} label={row.label} verdict={row.verdict} fact={row.fact} state={row.level} />)}
        {imageRow && imageRow.level !== "ok" ? <CheckRow index={list.length} label={t("serverInstaller.check.rowImage")} verdict={imageRow.text.replace(/^[^:]*:\s*/, "")} state={imageRow.level === "fail" ? "bad" : imageRow.level} /> : null}
      </div>
    )
    if (evaluation.alreadyInstalled) {
      return (
        <Screen title={t("serverInstaller.check.existsTitle")} lead={t("serverInstaller.check.existsLead")} shell={checkShell(t("serverInstaller.check.say"), "plan")} handlers={{ art: () => <NextPlan />, ...toAccess }}>
          <div data-testid="already-installed">
            {error ? <Note tone="error">{error.text}</Note> : null}
            <Primary disabled={busy} data-connect-existing onClick={() => void attachExisting()}>{t("serverInstaller.check.existsConnect")}</Primary>
            <Under><Plain onClick={cancelAll}>{t("serverInstaller.common.cancel")}</Plain></Under>
          </div>
        </Screen>
      )
    }
    if (!installable) {
      const stop = firstStop(t, evaluation)
      const memoryStop = evaluation.checks.find((c) => c.id === "memoryLow")
      const onlyMemory = memoryStop && evaluation.checks.filter((c) => c.level === "stop" && c.id !== "installed").length === 1
      if (memoryStop) {
        const have = gbText(t, memoryStop.params?.gb, plan.memGb)
        const need = t("serverInstaller.common.gb", { n: plan.memGb })
        const shown = onlyMemory
          ? [{ id: "memory", label: t("serverInstaller.check.rowMemory"), verdict: t("serverInstaller.check.weakRow", { have, need }), level: "bad" as const }]
          : rows
        return (
          <Screen title={t("serverInstaller.check.weakTitle")} lead={t("serverInstaller.check.weakLead", { have })} icon="alert" tone="bad" shell={checkShell(t("serverInstaller.check.weakSay"), "order-weak")} handlers={{ art: () => <OrderPage team={team} />, ...toAccess }}>
            <TodoNow>{t("serverInstaller.check.weakTodo", { need })}</TodoNow>
            <div className="mb-[18px] border-t border-hairline" data-testid="check-list">
              {shown.map((row, index) => <CheckRow key={row.id} index={index} label={row.label} verdict={row.verdict} state="bad" />)}
              {onlyMemory ? <CheckRow index={1} summary label={t("serverInstaller.check.weakRest")} state="ok" /> : null}
            </div>
            <Primary icon="refresh" data-recheck onClick={() => void backToAccess(t("serverInstaller.access.leadAgain"))}>{t("serverInstaller.check.recheck")}</Primary>
            <Under>{t("serverInstaller.check.weakOr")}</Under>
          </Screen>
        )
      }
      return (
        <Screen title={t("serverInstaller.check.badTitle")} lead={stop?.text} icon="alert" tone="bad" shell={checkShell(t("serverInstaller.check.say"), "plan")} handlers={{ art: () => <NextPlan />, ...toAccess }}>
          <TodoNow>{t("serverInstaller.check.badTodo")}</TodoNow>
          {resultRows(rows)}
          <Primary icon={null} data-bad-back onClick={() => void startOver()}>{t("serverInstaller.check.badBack")}</Primary>
        </Screen>
      )
    }
    return (
      <Screen title={t("serverInstaller.check.okTitle")} lead={t("serverInstaller.check.okLead")} shell={checkShell(t("serverInstaller.check.say"), "plan")} handlers={{ art: () => <NextPlan />, ...toAccess }}>
        {resultRows(rows)}
        {imageNeeded ? <div className="mb-4">{imagePicker(true)}</div> : null}
        {error ? <Note tone="error">{error.text}</Note> : null}
        <Primary data-install busy={busy} disabled={busy || imageNeeded || (config !== null && !config.imageConfigured)} onClick={() => void startInstall()}>{t("serverInstaller.check.install")}</Primary>
        <Under>{t("serverInstaller.check.installNote")}</Under>
        <More title={t("serverInstaller.check.protectTitle")}>
          {imageRow && imageRow.level !== "fail" ? <p>{imageRow.text}</p> : null}
          {imageNeeded ? null : imagePicker(false)}
          {imageRequest.kind !== "auto" ? <p><Plain onClick={() => void chooseImage({ kind: "auto" })}>{t("serverInstaller.image.auto")}</Plain></p> : null}
          <OptionCheck checked={options.upgradePackages} onChange={(v) => setOptions({ ...options, upgradePackages: v })} label={t("serverInstaller.check.optUpgrade")} />
          <OptionCheck checked={options.firewall} onChange={(v) => setOptions({ ...options, firewall: v })} label={t("serverInstaller.check.optFirewall")} />
          <OptionCheck checked={options.disablePasswordLogin} onChange={(v) => setOptions({ ...options, disablePasswordLogin: v })} label={t("serverInstaller.check.optHarden")} />
          {own ? <OptionCheck checked={options.keepAwake} onChange={(v) => setOptions({ ...options, keepAwake: v })} label={t("serverInstaller.check.optKeepAwake")} /> : null}
          <RemoteAccessPicker value={options.remoteAccess} onChange={(v) => setOptions({ ...options, remoteAccess: v })} guidePort={snapshot?.facts?.sshPort ?? validPort(form.port) ?? 22} />
          {fp?.fingerprints[0] ? <p>{t("serverInstaller.check.fingerprintNote")} <code className="break-all font-mono text-xs select-text">{fp.fingerprints[0]}</code></p> : null}
        </More>
      </Screen>
    )
  }

  if (screen === "install") {
    const { done, total } = progressOf(steps)
    const p = phaseProgress(done, total, snapshot?.phase === "done")
    const action = currentAction(t, steps, snapshot?.logTail ?? [])
    const actions = failureActions(failed, code, snapshot?.existing)
    const running = snapshot?.phase === "running"
    const inlineLog = !embedded && !hasShell && logNode ? <div className="mb-4 h-[300px] overflow-hidden rounded-lg border border-hairline bg-panel" data-testid="install-log-inline">{logNode}</div> : null
    const shellFor = (id: string, back: boolean) => ({ id, path: "main" as const, step: 3, p, log: true, back, backLabel: t("serverInstaller.install.stopAsk"), backQuiet: true })

    if (confirm === "stop") {
      return (
        <Screen title={t("serverInstaller.install.stopTitle")} lead={t("serverInstaller.install.stopBody")} shell={shellFor("install-stop", false)}>
          <Primary icon={null} data-keep-going onClick={() => setConfirm(null)}>{t("serverInstaller.install.keepGoing")}</Primary>
          <Under className="mt-4"><Plain data-stop-now onClick={() => { void api.cancel(); setConfirm(null) }}>{t("serverInstaller.install.stop")}</Plain></Under>
          {inlineLog}
        </Screen>
      )
    }
    if (confirm === "rollback") {
      return (
        <Screen title={t("serverInstaller.install.rollbackTitle")} lead={t("serverInstaller.install.rollbackBody")} shell={shellFor("install-rollback", false)}>
          <Primary icon={null} className="bg-negative hover:bg-negative/90" data-rollback-confirm onClick={() => void askRollback()}>{t("serverInstaller.install.rollbackConfirm")}</Primary>
          <Under className="mt-4"><Plain onClick={() => setConfirm(null)}>{t("serverInstaller.common.cancel")}</Plain></Under>
          {inlineLog}
        </Screen>
      )
    }
    if (stuck && code) {
      const text = describeFailure(t, code)
      const primaryLabel = code === "connection-lost" ? t("serverInstaller.install.reconnect") : code === "busy-updates" ? t("serverInstaller.install.wait") : code === "cancelled" ? t("serverInstaller.install.keepGoing") : t("serverInstaller.common.retry")
      return (
        <Screen title={text.title} lead={text.what} icon="alert" tone="bad" shell={shellFor("install-fail", false)}>
          <div data-testid="install-failure">
            <TodoNow>{text.todo}</TodoNow>
            {error ? <Note tone="error">{error.text}</Note> : null}
            <Primary icon="refresh" data-retry onClick={() => { setCountdown(null); void api.retry().catch(fail) }}>{primaryLabel}</Primary>
            {countdown !== null ? <Under data-auto-retry>{t("serverInstaller.install.autoRetry", { n: countdown })}</Under> : null}
            {actions.skip ? <div className="mt-3"><Second data-skip onClick={() => void api.skip(actions.skip!).catch(() => undefined)}>{actions.skip === "apt" ? t("serverInstaller.install.skipUpdate") : t("serverInstaller.install.skip")}</Second></div> : null}
            <More title={t("serverInstaller.install.moreTitle")}>
              <p>{t("serverInstaller.install.moreWait")}</p>
              <p><Plain data-copy-log onClick={() => void copyLog()}>{t("serverInstaller.log.copy")}</Plain> {t("serverInstaller.install.supportNote")}</p>
              {actions.rollback ? <p className="mt-3.5 text-muted-foreground"><Plain data-rollback onClick={() => setConfirm("rollback")}>{t("serverInstaller.install.rollback")}</Plain> — {t("serverInstaller.install.rollbackNote")}</p> : null}
              {snapshot?.error?.message && code !== "connection-lost" && code !== "cancelled" ? <pre className="max-h-24 overflow-auto whitespace-pre-wrap font-mono text-xs text-muted-foreground select-text">{snapshot.error.message}</pre> : null}
            </More>
            {inlineLog}
          </div>
        </Screen>
      )
    }
    return (
      <Screen title={t("serverInstaller.install.title")} lead={t("serverInstaller.install.lead")} shell={shellFor("install", running)} handlers={{ onBack: running ? () => setConfirm("stop") : undefined }}>
        <div className="mb-3.5 mt-0.5 h-1.5 overflow-hidden rounded-full bg-hairline-strong" role="progressbar" aria-label={t("serverInstaller.install.title")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent(done, total)}>
          <i className="block h-full rounded-full bg-primary dark:bg-[#8aa3ff]" style={{ width: `${Math.round(p * 100)}%`, transition: reduced ? "none" : "width .6s cubic-bezier(.16,1,.3,1)" }} />
        </div>
        <div className="mb-[18px] flex min-h-[46px] items-start gap-2.5 text-[17px] font-semibold leading-[1.35]" data-testid="install-now">
          <span className="mt-1 h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary border-r-transparent dark:border-[#8aa3ff] dark:border-r-transparent" aria-hidden />
          <div>
            <span data-now>{action ? action.text : t("serverInstaller.install.done")}</span>
            {action ? <small className="block text-[13px] font-normal text-muted-foreground">{t("serverInstaller.install.stage", { stage: t(`serverInstaller.log.stages.${action.stage}`), n: ["prepare", "download", "start", "protect", "connect"].indexOf(action.stage) + 1 })}</small> : null}
          </div>
        </div>
        {snapshot?.tailscaleLoginUrl ? (
          <Note tone="warn">{t("serverInstaller.install.tailscaleLogin")} <Plain onClick={() => api.openExternal(snapshot.tailscaleLoginUrl!)}>{t("serverInstaller.install.tailscaleOpen")}</Plain></Note>
        ) : steps.some((s) => s.id === "tailscale" && s.status === "running") ? <Under>{t("serverInstaller.install.tailscaleWait")}</Under> : null}
        <Calm items={[
          { icon: "window", title: t("serverInstaller.install.tip1"), body: t("serverInstaller.install.tip1Sub") },
          { icon: "power", title: t("serverInstaller.install.tip2"), body: t("serverInstaller.install.tip2Sub"), narrowHidden: true },
          { icon: "moon", title: t("serverInstaller.install.tip3"), body: t("serverInstaller.install.tip3Sub"), narrowHidden: true },
        ]} />
        {inlineLog ? <div className="mt-4">{inlineLog}</div> : null}
        {!hasShell && !embedded && running ? <Under className="mt-3"><Plain data-stop-ask onClick={() => setConfirm("stop")}>{t("serverInstaller.install.stopAsk")}</Plain></Under> : null}
      </Screen>
    )
  }

  if (screen === "rolled-back") {
    return (
      <Screen title={t("serverInstaller.install.rolledBackTitle")} lead={t("serverInstaller.install.rolledBack")} shell={{ id: "rolled-back", path: "main", step: 2, p: 0.33, artKey: "plan", back: false }} handlers={{ art: () => <NextPlan /> }}>
        <Primary icon={null} onClick={() => void startOver()}>{t("serverInstaller.common.continue")}</Primary>
      </Screen>
    )
  }

  if (screen === "done") {
    const hosts = snapshot?.connectHosts ?? []
    const chosen = via ?? pickConnectHost(hosts, localTs)
    const viaLabel = (h: { kind: string; host: string }) => `${h.host} · ${t(h.kind === "tailscale" ? "serverInstaller.done.viaTailscale" : h.kind === "lan" ? "serverInstaller.done.viaLan" : "serverInstaller.done.viaSsh")}`
    const o = snapshot?.steps ?? []
    const has = (id: string) => o.some((s) => s.id === id && s.status !== "skipped")
    const later = [
      ...(form.user.trim() === "root" && mode === "rent" && form.mode === "password" ? [{ icon: "key" as const, title: t("serverInstaller.done.laterPassword"), body: t("serverInstaller.done.laterPasswordBody") }] : []),
      { icon: "phone" as const, title: t("serverInstaller.done.laterPhone"), body: t("serverInstaller.done.laterPhoneBody") },
    ]
    return (
      <Screen title={t("serverInstaller.done.title")} lead={t("serverInstaller.done.lead")} icon="check" tone="good" shell={{ id: "done", path: "main", step: 4, p: 1, say: t("serverInstaller.done.say"), artKey: "done", back: false }} handlers={{ art: () => <DoneDiagram /> }}>
        {snapshot?.rebootRequired ? (
          <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-hairline px-3 py-2 text-[13.5px]">
            <span>{t("serverInstaller.done.reboot")}</span>
            <Second className="h-9 text-[13.5px]" disabled={rebooting} onClick={() => void reboot()}>{rebooting ? t("serverInstaller.done.rebooting") : t("serverInstaller.done.rebootNow")}</Second>
          </div>
        ) : null}
        {hosts.length > 1 ? (
          <Field label={t("serverInstaller.done.viaLabel")}>
            <Select value={chosen} onValueChange={setVia}>
              <SelectTrigger className="h-[38px] px-2.5"><span className="text-[14.5px]">{viaLabel(hosts.find((h) => h.host === chosen) ?? { kind: "ssh", host: chosen ?? "" })}</span></SelectTrigger>
              <SelectContent>{hosts.map((h) => <SelectItem key={`${h.kind}-${h.host}`} value={h.host}>{viaLabel(h)}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        ) : null}
        {error ? <Note tone="error">{error.text}</Note> : null}
        <Primary data-finish busy={finishing !== "idle"} disabled={finishing !== "idle"} onClick={() => void finish()}>
          {finishing === "restarting" ? t("serverInstaller.done.restarting") : finishing === "connecting" ? t("serverInstaller.done.connecting") : t("serverInstaller.done.connect")}
        </Primary>
        <p className="mb-2 mt-6 text-[13px] text-muted-foreground [@media(max-height:760px)]:mt-4">{t("serverInstaller.done.laterHead")}</p>
        <Calm items={later} />
        <More title={t("serverInstaller.done.moreTitle")}>
          <p>{t("serverInstaller.done.changeDocker")} {t("serverInstaller.done.changeUser")} {has("pair") ? t("serverInstaller.done.changePair") + " " : ""}{has("firewall") ? t("serverInstaller.done.changeFirewall") + " " : ""}{has("harden") ? t("serverInstaller.done.changeHarden") + " " : ""}{has("keepawake") ? t("serverInstaller.done.changeKeepAwake") + " " : ""}{has("tailscale") ? t("serverInstaller.done.changeTailscale") : ""}</p>
        </More>
      </Screen>
    )
  }

  return null
  })()

  return (
    <InstallerHostContext.Provider value={host}>
      <StepTransition stepKey={screen} direction={direction.current}>{content}</StepTransition>
    </InstallerHostContext.Provider>
  )
}

/** How far along the installation is for the step bar and the bar under the title: finished steps plus a little for the one running. */
function phaseProgress(done: number, total: number, finished: boolean): number {
  if (finished) return 1
  if (!(total > 0)) return 0.05
  return Math.min(1, (done + 0.25) / total)
}
