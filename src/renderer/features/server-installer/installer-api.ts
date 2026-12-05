/** The installer's view of the desktop-local `serverInstaller.*` procedures, kept narrow so the screens can be tested with a fake. */
import { trpcClient } from "../../lib/trpc"
import type { DiscoveredHost, ImageChoice, ImageRequest, InstallOptions, InstallSnapshot, InstallStepId, InstallerMode, ReachState } from "../../../shared/server-installer"

export type LocalTailscale = "absent" | "installed" | "running"

export interface InstallerApi {
  /** The image source in order (build, connected server, registry) or the owner's pick. */
  config(request?: ImageRequest): Promise<{ imageConfigured: boolean; image: ImageChoice; phonePairingConfigured: boolean }>
  snapshot(): Promise<InstallSnapshot>
  watch(onData: (snapshot: InstallSnapshot) => void): () => void
  discover(): Promise<DiscoveredHost[]>
  reach(input: { host: string; port: number }): Promise<ReachState>
  wake(input: { mac: string }): Promise<unknown>
  localTailscale(): Promise<LocalTailscale>
  scanHostKey(input: { host: string; port: number; user: string; mode: InstallerMode }): Promise<{ fingerprints: string[]; changed: boolean }>
  confirmHostKey(input: { reinstalled?: boolean }): Promise<unknown>
  authorize(input: { mode: "password"; password: string } | { mode: "key"; keyFile: string; passphrase?: string }): Promise<InstallSnapshot>
  start(options: InstallOptions, image?: ImageRequest): Promise<InstallSnapshot>
  connectExisting(): Promise<InstallSnapshot>
  retry(): Promise<InstallSnapshot>
  skip(id: InstallStepId): Promise<InstallSnapshot>
  cancel(): Promise<unknown>
  reboot(): Promise<unknown>
  rollback(): Promise<InstallSnapshot>
  fullLog(): Promise<string[]>
  resumeInfo(): Promise<{ host: string; port: number; user: string; mode: InstallerMode; done: number; total: number; finished?: boolean } | null>
  resume(): Promise<InstallSnapshot>
  discardResume(): Promise<unknown>
  reset(): Promise<unknown>
  pickKeyFile(): Promise<{ path: string | null }>
  pickImageFile(): Promise<{ path: string | null }>
  connectOwner(input: { host?: string }): Promise<unknown>
  restart(): Promise<unknown>
  openExternal(url: string): void
}

export function createInstallerApi(client: Pick<typeof trpcClient, "serverInstaller" | "runtimeTarget"> = trpcClient): InstallerApi {
  const s = client.serverInstaller
  return {
    config: (request) => s.config.query(request),
    snapshot: () => s.snapshot.query(),
    watch: (onData) => {
      const subscription = s.watch.subscribe(undefined, { onData, onError: () => undefined })
      return () => subscription.unsubscribe()
    },
    discover: () => s.discover.query(),
    reach: (input) => s.reach.query(input),
    wake: (input) => s.wake.mutate(input),
    localTailscale: () => s.localTailscale.query(),
    scanHostKey: (input) => s.scanHostKey.mutate(input),
    confirmHostKey: (input) => s.confirmHostKey.mutate(input),
    authorize: (input) => s.authorize.mutate(input),
    start: (options, image) => s.start.mutate(image ? { ...options, image } : options),
    connectExisting: () => s.connectExisting.mutate(),
    retry: () => s.retry.mutate(),
    skip: (id) => s.skip.mutate({ id }),
    cancel: () => s.cancel.mutate(),
    reboot: () => s.reboot.mutate(),
    rollback: () => s.rollback.mutate(),
    fullLog: () => s.fullLog.query(),
    resumeInfo: () => s.resumeInfo.query(),
    resume: () => s.resume.mutate(),
    discardResume: () => s.discardResume.mutate(),
    reset: () => s.reset.mutate(),
    pickKeyFile: () => s.pickKeyFile.mutate(),
    pickImageFile: () => s.pickImageFile.mutate(),
    connectOwner: (input) => s.connectOwner.mutate(input),
    restart: () => client.runtimeTarget.restart.mutate(),
    openExternal: (url) => {
      const api = (window as { desktopApi?: { openExternal?: (url: string) => Promise<void> } }).desktopApi
      if (api?.openExternal) void api.openExternal(url)
    },
  }
}
