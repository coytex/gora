/** Pure builders and parsers for what the engine says to the host (and what it reads back). */
import { shQuote } from "../servers/ssh-args"
import type { InstallFailureCode, InstallOptions, InstallStepId } from "../../../shared/server-installer"
import type { ImageSource } from "../../../shared/server-installer"

export { shQuote }

export const REMOTE_DIR = "/var/lib/gora-installer"
export const REMOTE_SCRIPT = `${REMOTE_DIR}/gora-install.sh`
export const REMOTE_ENV = `${REMOTE_DIR}/env`
export const REMOTE_COMPOSE = `${REMOTE_DIR}/compose.yml`
export const REMOTE_LOG = `${REMOTE_DIR}/install.log`
export const REMOTE_IMAGE_TAR = `${REMOTE_DIR}/image.tar`
export const LOG_MARK = "---GORA-LOG---"

/** `sudo -n` for a non-root admin (the design allows only passwordless sudo; no sudo password is ever asked). */
export function asAdmin(command: string, isRoot: boolean): string {
  return isRoot ? command : `sudo -n ${command}`
}

/** Run a POSIX snippet whatever login shell the account has. */
export function posix(script: string): string {
  return `sh -c ${shQuote(script)}`
}

/** `KEY='value'` lines for the env file the script sources. Rejects anything that could break the quoting. */
export function buildEnvFile(values: Record<string, string | undefined>): string {
  const lines: string[] = []
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === "") continue
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`Invalid variable name ${key}`)
    if (/[\r\n\0]/.test(value)) throw new Error(`Invalid value for ${key}`)
    lines.push(`${key}=${shQuote(value)}`)
  }
  return `${lines.join("\n")}\n`
}

export function installEnv(input: {
  options: InstallOptions
  image: ImageSource
  enrollPublicKey: string | null
  devicePublicKey: string
  pairHost: string
  sshPort: number
  container: string
}): Record<string, string | undefined> {
  const { image } = input
  return {
    GORA_UPGRADE: input.options.upgradePackages ? "1" : "0",
    GORA_FIREWALL: input.options.firewall ? "1" : "0",
    GORA_IMAGE_MODE: image.kind === "registry" ? "pull" : image.kind === "local-tar" || image.kind === "connected-server" ? "load" : "present",
    GORA_IMAGE_REF: image.ref,
    GORA_IMAGE_DIGEST: image.kind === "registry" ? image.digest : undefined,
    GORA_IMAGE_SHA256: image.kind === "local-tar" ? image.sha256 : undefined,
    GORA_ENROLL_PUBKEY: input.enrollPublicKey ?? undefined,
    GORA_DEVICE_PUBKEY: input.devicePublicKey,
    GORA_PAIR_HOST: input.pairHost,
    GORA_PAIR_SSH_PORT: String(input.sshPort),
    GORA_SSH_PORT: String(input.sshPort),
    GORA_CONTAINER: input.container,
  }
}

/** Upload one file: mkdir, write to a temp name, chmod, rename. Content travels on stdin, never in the command. */
export function uploadCommand(path: string, mode: string, isRoot: boolean): string {
  const dir = path.slice(0, path.lastIndexOf("/"))
  const script = `umask 077; mkdir -p ${shQuote(dir)} && chmod 0700 ${shQuote(REMOTE_DIR)} && cat > ${shQuote(`${path}.tmp`)} && chmod ${mode} ${shQuote(`${path}.tmp`)} && mv ${shQuote(`${path}.tmp`)} ${shQuote(path)}`
  return asAdmin(posix(script), isRoot)
}

/** Start a step on the host in a way that survives the ssh connection (systemd-run, else setsid+nohup). */
export function launchStepCommand(id: InstallStepId, isRoot: boolean): string {
  const s = shQuote(REMOTE_SCRIPT)
  const unit = `gora-install-${id}`
  const script =
    `bash ${s} clear ${id}; ` +
    `if [ -d /run/systemd/system ] && command -v systemd-run >/dev/null 2>&1; then ` +
    `systemd-run --unit=${unit} --collect --quiet bash ${s} step ${id}; ` +
    `else nohup setsid bash ${s} step ${id} >/dev/null 2>&1 </dev/null & fi`
  return asAdmin(posix(script), isRoot)
}

export function statusCommand(isRoot: boolean): string {
  const script = `bash ${shQuote(REMOTE_SCRIPT)} status; echo ${LOG_MARK}; tail -n 40 ${shQuote(REMOTE_LOG)} 2>/dev/null`
  return asAdmin(posix(script), isRoot)
}

export interface RemoteStatus {
  marks: Map<string, string>
  log: string[]
}

export function parseStatus(output: string): RemoteStatus {
  const at = output.indexOf(LOG_MARK)
  const head = at >= 0 ? output.slice(0, at) : output
  const tail = at >= 0 ? output.slice(at + LOG_MARK.length) : ""
  const marks = new Map<string, string>()
  for (const line of head.split(/\r?\n/)) {
    const eq = line.indexOf("=")
    if (eq > 0) marks.set(line.slice(0, eq), line.slice(eq + 1))
  }
  return { marks, log: tail.split(/\r?\n/).filter(Boolean) }
}

export type StepOutcome = { state: "pending" } | { state: "running" } | { state: "done" } | { state: "failed"; rc: number }

export function stepOutcome(status: RemoteStatus, id: InstallStepId): StepOutcome {
  if (status.marks.has(`done.${id}`)) return { state: "done" }
  const failed = status.marks.get(`failed.${id}`)
  if (failed !== undefined) return { state: "failed", rc: Number.parseInt(failed, 10) || 1 }
  if (status.marks.has(`running.${id}`)) return { state: "running" }
  return { state: "pending" }
}

/** Failure of a step -> the row of the screen 4e failure table. */
export function failureCode(id: InstallStepId, rc: number, logTail: string): InstallFailureCode {
  if (/No space left on device|not enough free (disk )?space/i.test(logTail)) return "no-space"
  if (id === "apt") return /Could not get lock|Unable to acquire the dpkg|dpkg frontend lock|is held by process/i.test(logTail) ? "busy-updates" : "apt-failed"
  if (id === "image") return rc === 41 ? "image-verify" : "image-download"
  if (id === "base" || id === "docker") return /Could not get lock|dpkg frontend lock/i.test(logTail) ? "busy-updates" : "step-failed"
  if (id === "compose" && rc === 72) return "not-started"
  if (id === "compose" && rc === 71) return "not-started"
  return "step-failed"
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[key removed]"],
  [/\b(pass(?:word|wd)?|token|secret|code|key)(\s*[=:]\s*)\S+/gi, "$1$2…"],
  [/\b[A-Za-z0-9_+/=-]{40,}\b/g, "…"],
]

/** Logs are cleaned of secrets before they reach the UI, a toast or a copied report. */
export function redactSecrets(text: string, extra: readonly string[] = []): string {
  let out = text
  for (const secret of extra) if (secret.length >= 4) out = out.split(secret).join("…")
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement)
  return out
}

/** Host and port as typed: no spaces, no leading dash (an option for ssh), no shell characters. */
export function validHost(host: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/.test(host)
}
