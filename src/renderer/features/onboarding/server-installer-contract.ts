/**
 * The module boundary between the first-run wizard (feat/onboarding-wizard) and the server installer
 * (feat/server-installer, screens 4a-4f).
 *
 * The installer branch adds `src/renderer/features/server-installer/index.ts(x)` exporting
 *
 *     export const ServerInstaller: ComponentType<ServerInstallerProps>
 *
 * (`ServerInstallerProps` is imported from this file). The wizard's `server-step.tsx` finds it with
 * `import.meta.glob` at build time: while the module does not exist the wizard shows an honest "installer not
 * connected yet" screen, so either branch merges first and nothing breaks. Neither branch edits the other's files.
 *
 * Contract:
 *  - The wizard renders `<ServerInstaller embedded/>` inside its own two-column window (logo, named step bar, one
 *    question on the left; a picture, the helper's remark or the live installation log on the right). The installer
 *    tells that window where it is (step, picture, back) through `useShellMeta` / `useShellLog` of
 *    `onboarding/wizard-shell`; its first screen's «Назад» calls `onBack`.
 *  - `mode` "rent" starts at 4a "what a server needs" with the hosting partners; "own" starts at the screen for
 *    a machine in the owner's network (often no public IP: SSH on the local address).
 *  - `onFinished` is called once the server is installed and this app is registered as its device. With
 *    `restartRequired: true` the wizard has already written its own step ("ai") to onboarding.json, then calls
 *    `restart()`; after the relaunch the app is on the server target and the wizard goes on with screen 5.
 *  - `onSwitchToLocal` leaves the server path ("work on this computer instead").
 *  - The installer keeps its own state file (design section 6): the wizard stores only audience and placement.
 */
export type ServerInstallerMode = "rent" | "own"

export interface ServerInstallerProps {
  mode: ServerInstallerMode
  /** "team" when the owner chose «Я и команда»: the installer may say the server is for several people. */
  audience: "solo" | "team"
  onBack: () => void
  onFinished: (result: ServerInstallerResult) => void
  onSwitchToLocal: () => void
  /** Hosted by the wizard: the wizard shell owns the window, the step bar and the one «← Назад». */
  embedded?: boolean
}

export interface ServerInstallerResult {
  /** The app is connected (or will be after the restart). */
  connected: boolean
  restartRequired: boolean
}
