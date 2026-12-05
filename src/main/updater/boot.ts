/** Side-effect module: import it first in the main entry so the boot guard runs before any other app code. */
import { spawn } from "node:child_process"
import { app } from "electron"
import { bootGuard } from "./boot-guard"
import { currentBuildNumber } from "./build"
import { selfTestFileFrom } from "./self-test"

try {
  // A pre-swap self-test run (selftest.handshake) is not a start of the installed build: it must not be counted.
  if (app.isPackaged && !selfTestFileFrom(process.env)) {
    bootGuard({
      userData: app.getPath("userData"), currentBuild: currentBuildNumber(), platform: process.platform, execPath: process.execPath, appImagePath: process.env.APPIMAGE, pid: process.pid,
      spawnHelper: (command, args) => { spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true }).unref() },
      exit: () => app.exit(0),
      log: (message) => console.log(message),
    })
  }
} catch (error) {
  console.error("[updater] boot guard failed:", error)
}
