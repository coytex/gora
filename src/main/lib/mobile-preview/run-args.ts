/**
 * «Телефон»: the one `docker run` a device container is created with, as a pure function (golden-tested).
 *
 * Rules the argv enforces (the Студия engines pattern, src/main/lib/studio/engines/run-args.ts): labels, a hard memory cap with no
 * swap, a CPU cap when the daemon can enforce one, all capabilities dropped, no privilege gain, the published port bound to the
 * agent Docker address only, a read-only root filesystem (writable /tmp tmpfs and the state folder only), a network of its own where
 * containers cannot reach each other, no restart policy (an idle stop stays stopped), only KVM as a device. Never privileged, never host
 * networking, never the Docker socket. The host paths are the project's own state folder, the entry files (read-only) and the
 * read-only Android SDK pieces.
 *
 * `--user`: in the rootless daemon container root is the unprivileged `gora` of the host, so `0:0` can write the bind-mounted
 * state folder and, once `gora` may open /dev/kvm, use it. A root daemon (a test) passes the image user and its kvm group instead.
 */
import { createHash } from "node:crypto"
import { MOBILE_PROFILES, type MobileProfile } from "../../../shared/mobile-preview"

export const LABEL_PROJECT = "gora.mobile-project"
export const LABEL_PORT = "gora.mobile-port"
export const LABEL_PROFILE = "gora.mobile-profile"
export const CONTAINER_PREFIX = "gora-mdev-"
export const WEB_PORT = 6080
export const CPU_SHARES = 512
export const PIDS_LIMIT = 2048
/** The bridge every device sits on: containers cannot talk to each other (enable_icc=false), see `ensureNetwork` in service.ts. */
export const NETWORK_NAME = "gora-mobile"

export interface MobileRunInput {
  projectKey: string
  profileId: keyof typeof MOBILE_PROFILES
  image: string
  memoryBytes: number
  cpus: number
  /** Pass `--cpus`: the daemon enforces cpu limits. */
  cgroupCpu: boolean
  bindAddress: string
  port: number
  /** Writable, per project: the AVD, logs, status.json, the APK inbox. */
  stateDir: string
  /** Read-only: entry.py and index.html. */
  entryDir: string
  sdkDir: string
  sysImageDir: string
  user: string
  /** Docker network (default NETWORK_NAME). */
  network?: string
  groupAdd?: string[]
  maxSeconds: number
}

export function containerNameFor(projectKey: string): string {
  return CONTAINER_PREFIX + createHash("sha256").update(projectKey).digest("hex").slice(0, 10)
}

const SAFE_PATH = /^\/[A-Za-z0-9_@%+=.,/-]+$/

function mountArg(host: string, container: string, readOnly: boolean): string[] {
  // `-v host:container[:ro]`: a colon or a comma in the host path would change what is mounted.
  if (!SAFE_PATH.test(host) || host.includes(":") || host.includes(",") || host.includes("..")) throw new Error("Unsafe mount path")
  return ["-v", `${host}:${container}${readOnly ? ":ro" : ""}`]
}

export function buildMobileRun(input: MobileRunInput): { args: string[]; name: string; profile: MobileProfile } {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(input.bindAddress)) throw new Error("The agent Docker address is not set")
  if (!Number.isInteger(input.port) || input.port < 1024 || input.port > 65535) throw new Error("Invalid device port")
  if (!/^\d{1,5}:\d{1,5}$/.test(input.user)) throw new Error("Invalid container user")
  const profile = MOBILE_PROFILES[input.profileId]
  const memory = Math.max(Math.round(input.memoryBytes), 2 * 1024 ** 3)
  const name = containerNameFor(input.projectKey)
  const args = [
    "run", "-d", "--name", name,
    "--label", `${LABEL_PROJECT}=${input.projectKey}`, "--label", `${LABEL_PORT}=${input.port}`, "--label", `${LABEL_PROFILE}=${input.profileId}`,
    "--memory", String(memory), "--memory-swap", String(memory),
    ...(input.cgroupCpu ? ["--cpus", String(input.cpus)] : []),
    "--cpu-shares", String(CPU_SHARES), "--pids-limit", String(PIDS_LIMIT),
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--network", input.network ?? NETWORK_NAME,
    "--read-only", "--tmpfs", "/tmp:rw,nosuid,size=1g,mode=1777",
    "--user", input.user,
    ...(input.groupAdd ?? []).flatMap((group) => ["--group-add", group]),
    "--device", "/dev/kvm",
    "-e", `GM_WIDTH=${profile.width}`, "-e", `GM_HEIGHT=${profile.height}`, "-e", `GM_DPI=${profile.dpi}`, "-e", `GM_MAX_SECONDS=${input.maxSeconds}`,
    "-p", `${input.bindAddress}:${input.port}:${WEB_PORT}`,
    ...mountArg(input.entryDir, "/opt/gora-mobile", true),
    ...mountArg(input.stateDir, "/state", false),
    ...mountArg(input.sdkDir + "/emulator", "/opt/android-sdk/emulator", true),
    ...mountArg(input.sdkDir + "/platform-tools", "/opt/android-sdk/platform-tools", true),
    ...mountArg(input.sysImageDir, "/opt/android-sdk/system-images/android-35/default/x86_64", true),
    "--entrypoint", "python3",
    input.image, "/opt/gora-mobile/entry.py",
  ]
  return { args, name, profile }
}
