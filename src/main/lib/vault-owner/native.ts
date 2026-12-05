import { dirname, relative, resolve, isAbsolute } from "node:path"
import { spawn } from "node:child_process"
import { writeFile, realpath } from "node:fs/promises"
import type { Dialog, Clipboard } from "electron"
import type { VaultOwnerNative } from "./controller"
import { tm } from "../i18n"

interface NativeOptions {
  dialogs: Pick<Dialog, "showOpenDialog" | "showSaveDialog" | "showMessageBox">
  clipboard?: Pick<Clipboard, "writeText" | "readText" | "clear">
  forbiddenRecoveryRoots?: string[]
  platform?: string
  run?: (script: string) => Promise<string | null>
}
const appleString = (value: string) =>
  `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`
/** Script/secret lives on stdin, never process arguments, environment or disk. */
async function runNativeScript(script: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/osascript", ["-"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: "/usr/bin:/bin" },
    })
    const chunks: Buffer[] = []
    let length = 0,
      completed = false
    const finish = (value: string | null, failed = false) => {
      if (completed) return
      completed = true
      clearTimeout(timer)
      for (const chunk of chunks) chunk.fill(0)
      failed
        ? reject(new Error(tm("srvVault.native.dialogFailed")))
        : resolve(value)
    }
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      finish(null)
    }, 10 * 60_000)
    timer.unref?.()
    child.stdout.on("data", (bytes: Buffer) => {
      length += bytes.length
      if (length > 128 * 1024) {
        child.kill("SIGTERM")
        finish(null, true)
      } else chunks.push(Buffer.from(bytes))
    })
    child.stderr.resume()
    child.once("error", () => finish(null, true))
    child.once("close", (code) => {
      if (code !== 0) finish(null)
      else {
        const output = Buffer.concat(chunks)
        try {
          finish(output.toString("utf8").replace(/\r?\n$/, ""))
        } finally {
          output.fill(0)
        }
      }
    })
    child.stdin.on("error", () => {})
    child.stdin.end(script)
  })
}
/** Small printable ASCII recovery sheet constructed in main; no web page or renderer. */
export function recoverySheetPdf(key: string): Buffer {
  if (!/^[A-Z0-9-]+$/.test(key))
    throw new Error(tm("srvVault.native.invalidKey"))
  const lines = [
    "Gora private vault recovery sheet",
    "",
    key,
    "",
    "Keep this key offline, separate from your device.",
    "Anyone with this key and an encrypted backup can read that backup.",
    "Gora cannot recover your vault if all owner keys are lost.",
    "Old recovery keys may still open older backups.",
  ]
  const content = `BT /F1 12 Tf 54 760 Td 18 TL ${lines.map((line, i) => `${i ? "T* " : ""}(${line.replace(/[()\\]/g, "\\$&")}) Tj`).join("\n")} ET`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ]
  let text = "%PDF-1.4\n",
    offsets = [0]
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(text))
    text += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
  }
  const start = Buffer.byteLength(text)
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  return Buffer.from(text, "ascii")
}
export function createVaultOwnerNative(
  options: NativeOptions,
): VaultOwnerNative {
  const run = options.run ?? runNativeScript
  async function secure(prompt: string) {
    if ((options.platform ?? process.platform) !== "darwin")
      throw new Error(
        tm("srvVault.native.secureInputUnavailable"),
      )
    return run(
      `set result to display dialog ${appleString(prompt)} with title ${appleString(tm("srvVault.native.title"))} default answer "" hidden answer true buttons {${appleString(tm("common.cancel"))}, ${appleString(tm("srvVault.native.continue"))}} default button ${appleString(tm("srvVault.native.continue"))} cancel button ${appleString(tm("common.cancel"))}\nreturn text returned of result`,
    )
  }
  async function saveRecovery(key: string, pdf: boolean) {
    const result = await options.dialogs.showSaveDialog({
      title: tm("srvVault.native.saveKeyTitle"),
      defaultPath: pdf ? "Gora-recovery-sheet.pdf" : "Gora-recovery-key.txt",
      buttonLabel: tm("srvVault.native.saveKeyButton"),
      filters: [
        {
          name: pdf
            ? tm("srvVault.native.filterPdf")
            : tm("srvVault.native.filterText"),
          extensions: [pdf ? "pdf" : "txt"],
        },
      ],
    })
    if (result.canceled || !result.filePath) return
    const selectedParent = await realpath(dirname(result.filePath))
    for (const root of options.forbiddenRecoveryRoots ?? []) {
      let canonical = resolve(root)
      try {
        canonical = await realpath(root)
      } catch {
        /* User-data root may not yet exist. */
      }
      const path = relative(canonical, selectedParent)
      if (!path || (!path.startsWith("..") && !isAbsolute(path)))
        throw new Error(tm("srvVault.native.outsideProfile"))
    }
    const bytes = pdf
      ? recoverySheetPdf(key)
      : Buffer.from(
          tm("srvVault.native.keyFile", { key }),
        )
    try {
      await writeFile(result.filePath, bytes, { mode: 0o600, flag: "wx" })
    } finally {
      bytes.fill(0)
    }
  }
  return {
    async secret(purpose) {
      const prompts = {
        create: tm("srvVault.native.prompt.create"),
        unlock: tm("srvVault.native.prompt.unlock"),
        recover: tm("srvVault.native.prompt.recover"),
        "verify-recovery":
          tm("srvVault.native.prompt.verifyRecovery"),
        "change-password": tm("srvVault.native.prompt.changePassword"),
        "backup-restore":
          tm("srvVault.native.prompt.backupRestore"),
      }
      const first = await secure(prompts[purpose])
      if (first === null) return null
      if (purpose === "create" || purpose === "change-password") {
        const repeated = await secure(tm("srvVault.native.prompt.repeat"))
        if (repeated === null) return null
        if (repeated !== first) throw new Error(tm("srvVault.native.mismatch"))
      }
      return first
    },
    async confirm(title, detail) {
      const result = await options.dialogs.showMessageBox({
        type: "warning",
        title,
        message: title,
        detail,
        buttons: [tm("common.cancel"), tm("srvVault.native.confirmButton")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return result.response === 1
    },
    async recovery(key, rotated) {
      if ((options.platform ?? process.platform) !== "darwin")
        throw new Error(
          tm("srvVault.native.recoveryUnavailable"),
        )
      const shown = await run(
        `display dialog ${appleString(tm(rotated ? "srvVault.native.recoveryNew" : "srvVault.native.recoveryYours", { key }))} with title ${appleString(tm("srvVault.native.recoveryTitle"))} buttons {${appleString(tm("srvVault.native.continue"))}} default button ${appleString(tm("srvVault.native.continue"))}\nreturn "shown"`,
      )
      if (shown === null) return null
      for (;;) {
        const act = {
          verify: tm("srvVault.native.act.verify"),
          text: tm("srvVault.native.act.text"),
          pdf: tm("srvVault.native.act.pdf"),
          copy: tm("srvVault.native.act.copy"),
          finish: tm("srvVault.native.act.finish"),
        }
        const action = await run(
          `set choice to choose from list {${[act.verify, act.text, act.pdf, act.copy, act.finish].map(appleString).join(", ")}} with title ${appleString(tm("srvVault.native.recoveryTitle"))} with prompt ${appleString(tm("srvVault.native.recoveryPrompt"))} default items {${appleString(act.verify)}}\nif choice is false then return ${appleString(act.finish)}\nreturn item 1 of choice`,
        )
        if (!action || action === act.finish) return null
        if (action === act.verify)
          return secure(
            tm("srvVault.native.verifyPrompt"),
          )
        if (action === act.text)
          await saveRecovery(key, false)
        if (action === act.pdf) await saveRecovery(key, true)
        if (
          action === act.copy &&
          options.clipboard &&
          (await this.confirm(
            tm("srvVault.native.copyTitle"),
            tm("srvVault.native.copyDetail"),
          ))
        ) {
          options.clipboard.writeText(key)
          const timer = setTimeout(() => {
            if (options.clipboard?.readText() === key) options.clipboard.clear()
          }, 60_000)
          timer.unref?.()
        }
      }
    },
    async openFiles() {
      const result = await options.dialogs.showOpenDialog({
        title: tm("srvVault.native.openFilesTitle"),
        properties: ["openFile", "multiSelections"],
        buttonLabel: tm("srvVault.native.openFilesButton"),
      })
      return result.canceled ? [] : result.filePaths
    },
    async saveFile(name, kind) {
      if (kind === "backup") {
        const result = await options.dialogs.showOpenDialog({
          title: tm("srvVault.native.backupFolderTitle"),
          properties: ["openDirectory", "createDirectory"],
          buttonLabel: tm("srvVault.native.backupFolderButton"),
        })
        return result.canceled ? null : (result.filePaths[0] ?? null)
      }
      const result = await options.dialogs.showSaveDialog({
        title: tm("srvVault.native.saveCopyTitle"),
        defaultPath: name,
        buttonLabel: tm("srvVault.native.saveCopyButton"),
      })
      return result.canceled ? null : (result.filePath ?? null)
    },
    async openBackup() {
      const result = await options.dialogs.showOpenDialog({
        title: tm("srvVault.native.openBackupTitle"),
        properties: ["openDirectory"],
      })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
  }
}
export async function createElectronVaultOwnerNative(): Promise<VaultOwnerNative> {
  const { app, dialog, clipboard } = await import("electron")
  return createVaultOwnerNative({
    dialogs: dialog,
    clipboard,
    forbiddenRecoveryRoots: [app.getPath("userData")],
  })
}
