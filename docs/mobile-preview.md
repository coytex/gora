# Phone preview («Телефон» in the Preview dock)

One Android emulator per project, started on demand in the agent Docker, streamed live into the Preview panel, and driven by the
same `mobile_*` tools agents use. Code: `src/main/lib/mobile-preview/`, panel: `src/renderer/features/dock/tabs/mobile-device.tsx`,
API: `src/main/lib/trpc/routers/mobile-preview.ts`.

## How it works

- `mobilePreview.start` runs one container from the emulator image (`gora-android-ui35`, the emulator image) through the rootless
  agent Docker (it refuses any other daemon: `docker info` must list `rootless`, so container root is the unprivileged `gora`):
  memory capped at 6 GB without swap, `--cap-drop ALL`, `no-new-privileges`, a read-only root filesystem (writable `/tmp` tmpfs and
  the project's state folder only), the `gora-mobile` bridge where devices cannot talk to each other (`enable_icc=false`), only
  `/dev/kvm` as a device, the port bound
  to `GORA_AGENT_DOCKER_ADDR` in a band of its own (top of the agent range minus 100..199, models take ports from the top), no restart
  policy. The Android SDK pieces are mounted read-only from the toolchain folder (`/opt/gora/android` by default), a per-project state folder is writable.
- Inside, `entry.py` starts Xvfb, the emulator, x11vnc (localhost only, clipped to the phone screen, it follows rotation) and
  websockify serving noVNC from the image. **The stream needs a per-device secret**: the service writes 24 random bytes to
  `<state>/gm/token` (read-only in the container; never in argv, labels or logs), websockify runs with `--token-plugin
  ReadOnlyTokenFile`, so `/websockify` without `?token=` is refused and the noVNC page connects with the token from its own address.
  Only `mobilePreview.status` / `start` (project scoped like every call here) hand the token to the panel, which appends it to the
  page address. Another project, or any container on the agent bridge, cannot take over a screen or its input. The screen is a page on that port; the panel opens it through the existing server preview
  proxy (`/preview/<port>/`, device token, WebSocket pipe), so nothing new is exposed to the internet.
- Input: mouse and touch go through VNC; keys, rotation (the emulator's accelerometer, so the picture turns with it), links, text,
  APK install, logcat and screenshots go through `adb` inside the container (`docker exec`, argument lists, quoted for the phone's shell).
- Resource safety: one heavy-job slot (`server_status` / `heavy_slot` queue) for the whole life of a device, at most
  `GORA_MOBILE_MAX_DEVICES` (2) at once, a RAM margin check, and an idle stop after `GORA_MOBILE_IDLE_MINUTES` (15) without the panel
  or an agent using it. The cap, RAM check, port choice and `docker run` happen under one service-wide lock, so two projects starting
  together cannot both pass them. A device lives at most `GORA_MOBILE_MAX_LIFETIME_MINUTES` (180) even while the panel is open (the
  panel shows the countdown under the device, warning-coloured for the last two minutes); the container's own backstop is 4 h. A device
  that fails (boot, KVM, died) has its container removed at once and keeps counting against the cap until it is gone (retried every
  30 s). Containers that outlive a server restart are adopted again with their stream secret and a fresh heavy-job slot; one that
  gets no slot, or has no secret, is removed. A project's state folder is `<profile>/mobile-preview/<key>-<hash>`; stopping a
  device deletes its inbox, logs and screenshots, and the AVD too when the folder passes `GORA_MOBILE_STATE_MAX_GB` (6).
- APK install opens the file once (`O_NOFOLLOW`, fstat and the zip check on the descriptor, `/proc/self/fd` containment check on
  Linux) and copies from that descriptor with a byte cap, so a file swapped for a link after the check cannot reach the inbox.
- Quick path for React Native and Expo: the preview runner's detector now picks the web target (`web`, `preview:ui`, `expo start --web`)
  for the web preview with the phone viewports; Metro alone is never taken for a page.

## iPhone (iOS Simulator on the owner's Mac)

The Phone mode has an **Android | iPhone** switch. The iPhone runs in the iOS Simulator, which needs macOS and Xcode, so it never runs on the
Linux server: it runs on the owner's paired Mac (or on a Mac that is the user's own Gora server) through Gora's Mac executor.

- **Protocol** (`src/shared/executor-protocol/ios.ts`): one operation `ios.exec`, args a discriminated union on `action` (`status`, `list`,
  `boot`, `shutdown`, `upload`, `install`, `launch`, `openUrl`, `screenshot`, `frame`, `tap`, `swipe`, `text`, `key`, `rotate`, `logs`), under
  its own scope **`ios.simulator`** («iOS-симулятор» on the approval card). Wire version stays 1; a Mac announces `iosProtocol` in
  `executor.mode`. Unlike `ui.preview` it is never issued without the owner's card and is not part of standing mode. The model cannot name
  it through `mac_command`; the server fills the run from trusted context. Error codes: `NO_MAC`, `NO_XCODE`, `NO_RUNTIME`, `NOT_GRANTED`,
  `IOS_UNSUPPORTED`, `NO_DEVICE`, `NOT_BOOTED`, `BUILD_INVALID`, `BUILD_NOT_FOUND`, `NO_INPUT_PATH`, `UNSUPPORTED_ACTION`, `SIMCTL_FAILED`, ...
- **Mac side** (`src/main/lib/ios-simulator/`, capability `mac-executor/capabilities/ios.ts`): `simctl list -j` (parsed in `simctl.ts`), boot
  (+`bootstatus`), shutdown, install, launch, `openurl` (web or app links only), `io screenshot`, logs (`log show` or a bounded `log stream` with a
  predicate built from the bundle id), all as a program plus an argument list, never a shell. Tools are detected without opening the Xcode
  installer (`xcode-select -p` first, then `xcrun --find simctl`). Builds arrive as a zip in 4 MB pieces (`upload`) into Gora's own inbox
  (no `files.rw` needed), the zip's entry names are checked before `ditto` unpacks it, and `Info.plist` must say `iPhoneSimulator`.
- **Input**, best first, and the answer says which one it used: `idb` (exact, points), `cgevent` (mouse and keyboard events posted to the
  Simulator window by JXA/Quartz, needs Accessibility for Gora, approximate because the title bar and bezel are assumed), `applescript`
  (keystrokes only, no touch). Home goes through simctl (`launch com.apple.springboard`), so it works with no input path. Coordinates for taps
  and swipes are **screenshot pixels** (the Mac divides by the point scale, 3x for wide phones, 2x for narrow phones and iPads).
- **Panel** (`src/renderer/features/dock/tabs/ios-device.tsx`): the owner at their own Mac talks to the same service through
  `window.iosSimulator` (preload, macOS only, owner-window-only IPC, no grant: grants are for agents). The picture is a bounded stream of
  `simctl` screenshots (at most 4 per second, a frame only when it changed, slower while the screen is still). Install fetches a zip of
  the project's build from the server (`mobilePreview.iosBuilds` / `iosPack` / `iosPiece`, project scoped) and uploads it to the Simulator.
- **Agent tools**: every `mobile_*` tool takes `platform: "android" | "ios"` (default android). iOS calls go to the Mac through the
  runtime-capability service (`ios()`: a live grant, or one owner card per run, waiting up to ~2 minutes), with the same project scoping and
  the same secret redaction; logs and app text come back marked `<untrusted-app-content>`. `mobile_snapshot` has no element tree on iOS (use
  screenshots), `back`/`recents`/`menu` do not exist there and say so.
- **Without a Mac or Xcode**: the panel and the tool result say why (no Mac, no Xcode and the one command to run, no iOS runtime) and offer
  **«Веб в рамке iPhone»**: the existing web preview switched to its iPhone viewport (390x844, iPhone user agent) with a note that it is a
  browser, not iOS. Agents get `fallback: "web"` in the failure.
- Tests: `node scripts/test.mjs src/main/lib/ios-simulator src/main/lib/mobile-preview src/main/lib/mac-executor/__tests__/ios-capability.test.ts
  src/shared/executor-protocol src/renderer/features/dock/tabs` (fake `simctl`/`idb`/`osascript` through an injected `run`, a trimmed real `simctl list -j`).

## Install: Settings → ИИ → Эмулятор телефона (owner, one click)

The emulator is not part of the Gora release; the owner installs it from Settings (code: `installer.ts`, `emulator-manifest.ts`,
`emulator-files.ts`, router `mobileEmulator.*`, page `settings/phone-emulator/`). Until then the Phone panel says «Эмулятор не
установлен» with a button that opens that settings page (`openPhoneEmulatorSettings`), and `mobile_preview_start` answers
`NOT_INSTALLED` with the same pointer (agents tell the owner, they do not work around it).

- **What «Установить» does**: shows the Android SDK licence (the text is read from Google's package list, with a link to
  developer.android.com/studio/terms) and installs only after «Принимаю» (`LICENSE_REQUIRED` otherwise; the acceptance is stored for
  that exact text in `<profile>/mobile-emulator/license.json`). Then: stable `emulator` and `platform-tools` for linux x64 and the
  `system-images;android-35;default;x86_64` image (Google APIs as fallback) come from `dl.google.com` (https, that host only), each
  file resumable (HTTP Range, `.part`), sha1-checked against Google's list and unpacked by Python's zipfile (no absolute paths, `..`,
  symlinks or oversize archives) into `<profile>/mobile-emulator/sdk`; the image `gora-android-ui35:20261017` is built by the agent's
  **rootless** Docker from `deploy/mobile-emulator/Dockerfile` (Debian + the emulator's libraries; the file is embedded into
  `assets.ts` by `scripts/mobile-assets.mjs`). About 1.1 GB image + 1.2 GB SDK; free space is checked first (`NO_SPACE`).
- **Update / remove**: «Обновить» appears when Google lists newer stable pieces (re-downloads only what changed); «Удалить» removes the
  managed SDK and the image, refuses while a device runs, and never touches an SDK folder the owner pointed to.
- **A server that already has the pieces** (`GORA_MOBILE_SDK_DIR`/`GORA_MOBILE_SYSIMG_DIR`, or the conventional `/opt/gora/android` toolchain
  folder): used as it is, the install only builds the image. A root-Docker image can be copied in instead with
  `deploy/mobile-emulator/import-local.sh` (root, once).
- **KVM** is shown in the same section; when the agent Docker cannot open `/dev/kvm` the section shows the one command
  (`setfacl -m u:gora:rw /dev/kvm`, plus a udev rule `KERNEL=="kvm", TAG+="uaccess", ACL+="u:gora:rw"` to keep it). Without KVM the
  emulator does not start (`NO_KVM`).
- **iPhone line**: paired Mac, Xcode and iOS runtime (read on the Mac in its own Gora app); a missing runtime shows
  `xcodebuild -downloadPlatform iOS` to copy.

## Other server settings (owner)

1. Environment of `gora-server` (all optional): `GORA_MOBILE_IMAGE`, `GORA_MOBILE_SDK_DIR`, `GORA_MOBILE_SYSIMG_DIR`,
   `GORA_MOBILE_MAX_DEVICES`, `GORA_MOBILE_IDLE_MINUTES`, `GORA_MOBILE_CGROUP_CPU=1` (once cpu delegation is verified),
   `GORA_MOBILE_MIN_FREE_GB`, `GORA_MOBILE_MAX_LIFETIME_MINUTES`, `GORA_MOBILE_STATE_MAX_GB`, `GORA_MOBILE_DISABLED=1`. A root Docker
   (tests only) needs `GORA_MOBILE_ALLOW_ROOT_DAEMON=1`, `GORA_MOBILE_USER=999:995` (non-root) and `GORA_MOBILE_GROUP_ADD=<kvm gid>`;
   without them a non-rootless daemon is refused (`NO_DOCKER`).
2. Optional hardening (owner, not done): the device has the network position of any container an agent starts in the same Docker
   (the rootless daemon here shares the host's network namespace, so published host ports such as 172.21.0.1:<port> are reachable from
   inside). Devices cannot reach each other (ICC off) and the stream is token-protected, but an emulated app can still reach host
   services and the internet. Egress filtering needs host firewall rules (a `DOCKER-USER` rule set for the `gora-mobile` subnet) and an
   allow-list proxy if apps must stay online; `--internal` networks cannot publish the stream port (checked), so a relay container
   would be needed.

## Tests

- Unit: `node scripts/test.mjs src/main/lib/mobile-preview src/main/lib/subagents/mobile-tools.test.ts src/renderer/features/dock/tabs`.
- Real emulator (disposable container, needs Docker, KVM, the image): `__tests__/mobile-e2e.test.ts` with `GORA_MOBILE_E2E=1`,
  `GORA_MOBILE_E2E_APK`, `GORA_MOBILE_E2E_DIR` (see the header of that file). It also proves the stream refuses a missing or wrong
  token. `GORA_MOBILE_E2E_HOLD=<seconds>` keeps the device up afterwards and writes `<dir>/hold.json` (port, token) for a screenshot rig.
- Installer: `__tests__/installer.test.ts` (state machine with fakes: licence step, order, progress, cancel, disk, checksum, remove,
  external SDK, update), `emulator-files.test.ts` (resume, checksum, hostile zips), `emulator-manifest.test.ts` (Google list fixtures),
  `emulator-live.test.ts` (`GORA_EMULATOR_LIVE=1`, real download of platform-tools), settings page test under `settings/phone-emulator/`.
- Rootless smoke (production runtime, run as `gora` on the server): `__tests__/mobile-rootless-smoke.test.ts` with
  `GORA_MOBILE_SMOKE=1` (see its header). Run it again after the KVM step: it must then reach `ready` and serve the page with the token.
- `src/main/lib/mobile-preview/assets.ts` is generated from `assets/entry.py` and `assets/index.html`: `node scripts/mobile-assets.mjs`.

## Licences

noVNC (MPL-2.0), websockify (LGPL-3.0) and x11vnc (GPL-2.0) are used as separate programs inside the emulator image, started as
processes, not linked or copied into Gora. The Android emulator, platform-tools and system image are downloaded by the owner's own
install from Google's repository under the Android SDK licence the owner accepts in Settings (nothing of it ships with Gora).

## Not done yet

Phase 2 (emulator gRPC bridge without Xvfb, multi-touch) and phase 3 (scrcpy for real phones); Cyrillic text input (adb `input text`
is ASCII only); a device-side keyboard shortcut for rotation.
