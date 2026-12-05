import type { Messages } from "../../index"
import type { updates as source } from "../ru/updates"

export const updates: Messages<typeof source> = {
  indicator: {
    ready: "Update ready — Restart",
    downloading: "Downloading update… {percent}%",
  },
  section: {
    title: "Updates",
    description: "New versions come from your Gora server and are checked by signature. Nothing is downloaded from the internet.",
  },
  current: "Installed: {version}, build {build}",
  channel: {
    label: "Channel",
    hint: "Stable: tested versions. Beta: earlier, but riskier.",
    server: "Server default",
    stable: "Stable",
    beta: "Beta",
  },
  check: "Check for updates",
  checking: "Checking…",
  lastChecked: "Checked: {time}",
  neverChecked: "Not checked yet",
  result: {
    "up-to-date": "You are on the latest version",
    available: "A new version is available",
    "no-releases": "The server has no updates yet",
    "server-too-old": "Update the server first: the new app version needs a newer server.",
    "server-too-new": "The new app version does not work with your server",
    unreachable: "The server is unreachable",
    "bad-signature": "The update's signature did not verify. It was rejected.",
    invalid: "The update could not be prepared",
    blocked: "This build did not run properly before and is no longer offered",
  },
  available: "Version {version}, {size}",
  notes: "What's new",
  restart: "Restart and update",
  downloading: "Downloading… {percent}%",
  installing: "Installing…",
  installOnQuit: {
    label: "Install on quit",
    hint: "A downloaded update installs when you close Gora.",
  },
  rollback: {
    label: "Roll back to the previous version",
    hint: "Restores version {version}. The current build will not be offered again.",
    confirm: "Roll back now",
    none: "No previous version",
  },
  unconfirmed: "The new version is still being checked. If it does not work, the previous one returns by itself.",
  lastRollback: "Last rollback: {reason}",
  disabled: {
    "not-packaged": "Updates work only in the installed app",
    "unsupported-platform": "There are no updates for this system yet",
    "unsupported-install": "This installation does not update itself",
    "not-server-mode": "Updates come from the server: connect the app to a server",
  },
}
