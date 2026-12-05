<p align="center">
  <img src="../docs/assets/golem-hero.png" alt="The Gora golem" width="240">
</p>

<h1 align="center">Gora Mobile</h1>
<p align="center"><b>A whole AI team. In one app, on your server. The Android client.</b></p>
<p align="center"><i>Made in Armenia and Russia</i></p>

<p align="center">
  <a href="../LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="../COMMERCIAL.md"><img alt="Commercial licence available" src="https://img.shields.io/badge/commercial%20licence-available-green"></a>
  <a href="https://github.com/coytex/gora/actions/workflows/android.yml"><img alt="CI" src="https://github.com/coytex/gora/actions/workflows/android.yml/badge.svg"></a>
</p>

Gora Mobile is the Android app for [Gora](https://github.com/coytex/gora). It connects to **your own Gora server**
and lets you talk to your agents, answer their questions, follow tasks, browse files and manage your personal
workspace from your phone. Nothing goes through a service run by anyone else.

<p align="center">
  <img src="../docs/assets/phone-home.png" alt="Today's plan" width="240">
  &nbsp;&nbsp;
  <img src="../docs/assets/phone-chat.png" alt="A chat with the assistant" width="240">
</p>
<p align="center"><sub>Demo data only.</sub></p>

## Features

- Chats with your agents, with live answers, a message queue, attachments and model choice.
- Agents ask you questions; you answer from the phone.
- Projects and tasks, with status and results.
- Files from your server, with an image viewer.
- Boards, goals, finance and other workspace sections.
- One-scan pairing: scan the QR code shown in the Gora desktop app. The phone key lives in the Android Keystore.
- Connection over an SSH tunnel to your server.
- Light and dark themes.

Requires Android 10 (API 29) or newer and a running Gora server.

## Quick start

### Install

Once the first release is tagged, download the APK from the [releases page](https://github.com/coytex/gora/releases) and verify its
checksum (published next to it). Until then, build the APK yourself (see Build). Open it on the phone and allow installation from your browser or file manager.
Then in Gora desktop: Settings, Devices, Add phone, and scan the QR code.

### Build from source

Requirements: Node.js 22+, bash, JDK 17 and the Android SDK with these packages: `platforms;android-37.0`,
`build-tools;37.0.0`, `build-tools;36.0.0`, `ndk;27.1.12297006`, `cmake;3.22.1`, `platform-tools`,
`cmdline-tools;16.0`. Point the scripts at them with `JAVA_HOME` and `ANDROID_HOME`. If those are not set, the scripts
use `.toolchain/jdk` and `.toolchain/android-sdk` inside the checkout (symlinks are fine); the scripts never download
the SDK for you.

```bash
git clone https://github.com/coytex/gora.git
cd gora/android
npm ci

export JAVA_HOME=/path/to/jdk-17 ANDROID_HOME=/path/to/android-sdk

# Pairing needs an enrolment key that matches your server. For a local test build, generate your own:
eval "$(scripts/gen-enroll-key.sh)"     # creates ./.pairing/enroll_ed25519 (git-ignored), exports GORA_ENROLL_KEY

npm run build:apk          # debug APK: android/app/build/outputs/apk/debug/app-universal-debug.apk
```

The matching public key (`.pairing/enroll_ed25519.pub`) must be installed on your server's pairing helper (see the
server's deploy docs). Never commit the key, and never reuse one key across installations you do not control: anyone
who has the APK can extract the embedded key.

### UI preview without a phone

```bash
npm run preview:ui         # web preview with demo fixtures on http://127.0.0.1:3112
```

## Architecture

React Native 0.87 (TypeScript, Hermes, new architecture) with a native Android layer for the SSH tunnel, the phone
key in the Android Keystore and pairing. Data goes to the server over tRPC through the tunnel.

| Part | Path |
|---|---|
| App shell, navigation | `App.tsx`, `src/nav.tsx` |
| UI kit and theme | `src/ui.tsx`, `src/theme.ts`, `src/components/` |
| Server layer (tRPC, pairing, chat, projects) | `src/gora/` |
| Screens | `src/screens/` |
| Native Android code | `android/` (inside this directory) |
| Web preview with fixtures | `preview/` |
| Tests | `__tests__/` |

Contributors and coding agents: [AGENTS.md](AGENTS.md) (this directory) and the root [AGENTS.md](../AGENTS.md).

## Contributing

Outside contributions require signing the [CLA](../CLA.md) (a bot guides you). Read [CONTRIBUTING.md](../CONTRIBUTING.md) and
follow the [Code of Conduct](../CODE_OF_CONDUCT.md). Security: [SECURITY.md](../SECURITY.md).

## Licence

Gora Mobile is available under:

- **GNU AGPL-3.0-only** ([LICENSE](../LICENSE)). If you distribute a modified app, or run a modified server for other
  people, you must offer them the corresponding source under the AGPL. The source for each release is the matching
  tag of this repository.
- **A commercial licence** ([COMMERCIAL.md](../COMMERCIAL.md)) for proprietary use. Contact partners@dopnex.com.

Third-party components keep their own licences, see [NOTICE](NOTICE). "Gora" and the golem mascot are trademarks of
Coytx & Dopnex and are not licensed under the AGPL. Gora Mobile is not affiliated with Google, Anthropic, OpenAI or any
other company named in the app. Android is a trademark of Google LLC.
