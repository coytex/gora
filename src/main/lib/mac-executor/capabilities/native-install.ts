import { execFile } from "node:child_process"
import { constants, createReadStream } from "node:fs"
import { createHash } from "node:crypto"
import { access, lstat, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir, release } from "node:os"
import { join } from "node:path"
import type { InstallSpec } from "../../../../shared/executor-protocol"
import type { InstallCapabilityOptions, OwnerInstallHandoff, ReviewedInstallSource } from "./install"
import { inspectBottleArchive } from "./bottle-inspection"

const run = (executable: string, args: string[], signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> => new Promise((resolve, reject) => execFile(executable, args, { signal, timeout: 60000, maxBuffer: 8 * 1024 * 1024, env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" } }, (error, stdout, stderr) => error ? reject(new Error("Local install inspection failed")) : resolve({ stdout, stderr })))
async function fetchExact(url: string, signal: AbortSignal): Promise<Response> {
  const target = new URL(url)
  if (target.protocol !== "https:" || target.username || target.password || target.hash) throw new Error("Install source refused")
  const response = await fetch(url, { signal, redirect: "error" })
  if (!response.ok || response.url !== url) throw new Error("Install download refused")
  return response
}
const sha = (value: string) => /^[a-fA-F0-9]{64}$/.test(value) ? value.toLowerCase() : Buffer.from(value, "base64url").toString("hex")

/** Sources are exact identities shown on the owner's card. Brew metadata is
 * read from official APIs and rechecked by InstallCapability against brew's
 * own JSON before a fixed local recipe is constructed. No upstream Ruby runs. */
export function createNativeInstallAdapters(): Pick<InstallCapabilityOptions, "resolveReviewedSource" | "fetchDownload" | "inspectArtifact" | "resolveBrewPath" | "brewDependenciesReady" | "canWriteApplications" | "needsAdmin" | "detachDiskImage" | "resolveMountedApp" | "authorizeFixedCommand" | "masSignedIn" | "verifyStoreReceipt" | "resolveStoreApplication" | "resolveMasPath" | "inspectInstalledStoreApplication"> {
  const brew = async () => { for (const path of ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]) try { await access(path, constants.X_OK); const resolved = await realpath(path); if (resolved.startsWith("/opt/homebrew/") || resolved.startsWith("/usr/local/")) return path } catch { /* Try other standard installation. */ } return undefined }
  const mas = async () => { for (const path of ["/opt/homebrew/bin/mas", "/usr/local/bin/mas"]) try { await access(path, constants.X_OK); const resolved = await realpath(path); if (resolved.startsWith("/opt/homebrew/") || resolved.startsWith("/usr/local/")) return path } catch { /* Not installed. */ } return undefined }
  return {
    async resolveReviewedSource(identity, signal) {
      let downloadUrl = identity.source, version: string | undefined, payload: ReviewedInstallSource["payload"], checksum = identity.expectedSha256, bottleTag: string | undefined, packageVersion: string | undefined
      if (identity.kind.startsWith("brew-")) {
        if (!/^[a-z0-9][a-z0-9+@._-]*$/.test(identity.identifier) || identity.source !== (identity.kind === "brew-cask" ? "homebrew/cask" : "homebrew/core")) return undefined
        const cask = identity.kind === "brew-cask"
        const metadata = await (await fetchExact(`https://formulae.brew.sh/api/${cask ? "cask" : "formula"}/${encodeURIComponent(identity.identifier)}.json`, signal)).json() as any
        downloadUrl = cask ? metadata.url : metadata.urls?.stable?.url
        version = cask ? metadata.version : metadata.versions?.stable
        let expected = cask ? metadata.sha256 : undefined
        if (!cask) {
          const names: Record<number, string> = { 20: "big_sur", 21: "monterey", 22: "ventura", 23: "sonoma", 24: "sequoia", 25: "tahoe", 26: "golden_gate" }
          const name = names[Number(release().split(".")[0])]
          bottleTag = name && `${process.arch === "arm64" ? "arm64_" : ""}${name}`
          const bottle = bottleTag && metadata.bottle?.stable?.files?.[bottleTag]
          if (!bottle || ![":any", ":any_skip_relocation", process.arch === "arm64" ? "/opt/homebrew/Cellar" : "/usr/local/Cellar"].includes(bottle.cellar)) return undefined
          downloadUrl = bottle.url; expected = bottle.sha256
          packageVersion = Number.isSafeInteger(metadata.revision) && metadata.revision > 0 ? `${version}_${metadata.revision}` : version
        }
        if (typeof downloadUrl !== "string" || typeof version !== "string" || typeof expected !== "string" || (expected !== "no_check" && !/^[a-fA-F0-9]{64}$/.test(expected)) || (identity.expectedSha256 && expected !== "no_check" && sha(expected) !== sha(identity.expectedSha256))) return undefined
        checksum = expected === "no_check" ? identity.expectedSha256 : expected
        if (cask) {
          const app = metadata.artifacts?.find((a: any) => Array.isArray(a.app))?.app?.[0]
          const pkg = metadata.artifacts?.find((a: any) => Array.isArray(a.pkg))?.pkg?.[0]
          if (typeof app === "string" && /^[^/\\\x00-\x1f]+\.app$/.test(app)) payload = { kind: "dmg-app", appName: app }
          else if (typeof pkg === "string" && new URL(downloadUrl).pathname.endsWith(".pkg")) payload = { kind: "pkg" }
          else return undefined
        } else payload = { kind: "brew-bottle" }
      } else if (identity.kind === "pkg" || identity.kind === "mas") payload = { kind: "pkg" }
      else {
        payload = { kind: "dmg-app", ...(/^[^/\\\x00-\x1f]+\.app$/.test(identity.identifier) ? { appName: identity.identifier } : {}) }
      }
      return { identity: structuredClone(identity), downloadUrl, ...(checksum ? { sha256: checksum } : {}), payload, ...(version ? { version } : {}), ...(bottleTag ? { bottleTag } : {}), ...(packageVersion ? { packageVersion } : {}) }
    },
    async fetchDownload(url, signal) {
      let response: Response
      const target = new URL(url)
      if (target.hostname === "ghcr.io" && /^\/v2\/homebrew\/core\/[a-z0-9_.+/-]+\/blobs\/sha256:[a-f0-9]{64}$/.test(target.pathname)) {
        const repository = target.pathname.split("/blobs/")[0].slice(4)
        const authorization = await (await fetchExact(`https://ghcr.io/token?service=ghcr.io&scope=repository:${repository}:pull`, signal)).json() as { token?: string }
        if (typeof authorization.token !== "string" || authorization.token.length > 16384) throw new Error("Bottle authorization unavailable")
        response = await fetch(url, { signal, redirect: "manual", headers: { Authorization: `Bearer ${authorization.token}` } })
        if ([301, 302, 307, 308].includes(response.status)) {
          const location = new URL(response.headers.get("location") ?? "", target)
          if (location.protocol !== "https:" || !location.hostname.endsWith(".githubusercontent.com") || location.username || location.password) throw new Error("Bottle redirect refused")
          response = await fetch(location, { signal, redirect: "error" })
        }
        if (!response.ok) throw new Error("Bottle download refused")
      } else response = await fetchExact(url, signal)
      if (!response.body) throw new Error("Empty download")
      return { async *[Symbol.asyncIterator]() { const reader = response.body!.getReader(); try { while (true) { const value = await reader.read(); if (value.done) break; yield value.value } } finally { reader.releaseLock() } } }
    },
    async inspectArtifact(path, _identity, signal) {
      if (_identity.kind === "brew-formula" && path.endsWith(".bottle.tar.gz")) {
        const scanned = await inspectBottleArchive(path, _identity.identifier, signal)
        if (scanned.containsAgentControl || !_identity.expectedTeamId) return scanned
        const directory = await mkdtemp(join(tmpdir(), "gora-bottle-signer-")); let binaries = 0
        try {
          await run("/usr/bin/tar", ["-xzf", path, "-C", directory, "--no-same-owner", "--no-same-permissions", "--no-xattrs"], signal)
          const inspect = async (entry: string): Promise<void> => {
            if (signal.aborted) throw new Error("Bottle signing inspection aborted")
            const stat = await lstat(entry)
            if (stat.isSymbolicLink()) return
            if (stat.isDirectory()) { for (const child of await readdir(entry)) await inspect(join(entry, child)); return }
            if (!stat.isFile()) throw new Error("Unsupported bottle payload")
            const file = await import("node:fs/promises").then(fs => fs.open(entry, "r")), magic = Buffer.alloc(4)
            try { await file.read(magic, 0, 4, 0) } finally { await file.close() }
            if (![0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(magic.readUInt32BE())) return
            binaries++
            await run("/usr/bin/codesign", ["--verify", "--strict", entry], signal)
            const signed = await run("/usr/bin/codesign", ["-dv", "--verbose=4", entry], signal), team = /^TeamIdentifier=([A-Z0-9]{10})\s*$/m.exec(`${signed.stdout}\n${signed.stderr}`)?.[1]
            if (team !== _identity.expectedTeamId) throw new Error("Bottle publisher mismatch")
          }
          await inspect(directory)
          if (!binaries) throw new Error("No signed bottle executable")
          return scanned
        } finally { await rm(directory, { recursive: true, force: true }) }
      }
      let root = path, expanded: string | undefined
      const stat = await lstat(path)
      if (stat.isFile() && path.endsWith(".pkg")) {
        expanded = await mkdtemp(join(tmpdir(), "gora-install-inspect-")); root = join(expanded, "package")
        try { await run("/usr/sbin/pkgutil", ["--expand-full", path, root], signal) } catch (error) { await rm(expanded, { recursive: true, force: true }); throw error }
      }
      let count = 0
      const inspect = async (item: string): Promise<boolean> => {
        if (signal.aborted || ++count > 100000) throw new Error("Inspection limit")
        const stat = await lstat(item)
        if (stat.isSymbolicLink()) return false
        if (stat.isDirectory()) { for (const entry of await readdir(item)) if (await inspect(join(item, entry))) return true; return false }
        if (!stat.isFile()) throw new Error("Unsupported install payload")
        // A reviewed publisher's own LaunchAgents/login helpers are installed
        // software. Gora/agent remote-control persistence remains prohibited.
        if (stat.size <= 2 * 1024 * 1024 && /(?:\.plist$|\.sh$|\/Scripts\/|\/postinstall$|\/preinstall$)/i.test(item)) {
          const text = (await readFile(item)).toString("utf8")
          if (/(?:gora.{0,100}(?:executor|relay|control)|(?:executor|relay|control).{0,100}gora|(?:agent|mcp).{0,40}(?:daemon|relay|server)|reverse[_ -]?shell|\bnc\s+-[a-z]*l|\bssh\s+[^\r\n]*-[a-zA-Z]*R)/i.test(text)) return true
        }
        return false
      }
      try { return { containsAgentControl: await inspect(root) } } finally { if (expanded) await rm(expanded, { recursive: true, force: true }) }
    },
    resolveBrewPath: brew,
    async brewDependenciesReady(identity, signal) {
      const path = await brew(); if (!path) return false
      const parsed = JSON.parse((await run(path, ["info", "--json=v2", identity.kind === "brew-cask" ? "--cask" : "--formula", identity.identifier], signal)).stdout)
      const dependencies: string[] = identity.kind === "brew-cask" ? parsed.casks?.[0]?.depends_on?.formula ?? [] : parsed.formulae?.[0]?.dependencies ?? []
      if (!Array.isArray(dependencies) || dependencies.some(x => typeof x !== "string")) return false
      if (!dependencies.length) return true
      const installed = new Set((await run(path, ["list", "--formula"], signal)).stdout.trim().split("\n"))
      return dependencies.every(d => installed.has(d))
    },
    async canWriteApplications() { try { await access("/Applications", constants.W_OK); return true } catch { return false } },
    async needsAdmin(fixed) { return fixed.argv[0] === "/usr/sbin/installer" },
    async detachDiskImage(mountPoint) { try { await run("/usr/bin/hdiutil", ["detach", mountPoint]); return true } catch { return false } },
    async resolveMountedApp(mountPoint, identity, signal) {
      const matching: string[] = []
      for (const name of await readdir(mountPoint)) {
        if (!/^[^/\\\x00-\x1f]+\.app$/.test(name) || name.startsWith(".")) continue
        const path = join(mountPoint, name), stat = await lstat(path)
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue
        const result = await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", join(path, "Contents", "Info.plist")], signal)
        if (result.stdout.trim() === identity.identifier || name === identity.identifier || name.slice(0, -4) === identity.identifier) matching.push(name)
      }
      return matching.length === 1 ? matching[0] : undefined
    },
    async authorizeFixedCommand(descriptor: OwnerInstallHandoff) {
      // macOS SecurityAgent owns password collection. Gora receives an exit
      // status only and never asks for, reads or logs the password.
      return new Promise((resolve, reject) => execFile("/usr/bin/osascript", ["-e", `do shell script ${JSON.stringify(`${descriptor.command} >/dev/null 2>&1`)} with administrator privileges`], { maxBuffer: 4096, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" } }, error => {
        // No timeout: killing the AppleScript host cannot prove the privileged
        // installer stopped. A lost host is reported UNKNOWN/UNCANCELLABLE by
        // InstallCapability, retaining inputs until the owner observes Done.
        if (error?.signal || (error && typeof error.code !== "number")) reject(new Error("Native install outcome unknown"))
        else resolve({ exitCode: error ? Number(error.code) : 0 })
      }))
    },
    resolveMasPath: mas,
    async masSignedIn() {
      if (!await mas()) return false
      // Modern mas removed `account`. Never infer login from installed apps.
      // The owner acts in App Store; StoreKit checks the actual account during
      // the fixed install. Gora neither reads account names nor signs in.
      const { dialog, shell } = await import("electron")
      const answer = await dialog.showMessageBox({ type: "question", title: "App Store sign-in", message: "The exact application will be installed through your existing App Store account.", detail: "Sign in to App Store yourself. Gora cannot read your account status and will never collect your Apple Account password. Confirm only when already signed in. Paid purchases are never made here.", buttons: ["Cancel", "Open App Store", "I am signed in — continue"], defaultId: 0, cancelId: 0 })
      if (answer.response === 1) await shell.openExternal("macappstore://")
      return answer.response === 2
    },
    async resolveStoreApplication(identity, signal) {
      if (identity.kind !== "mas" || !/^[1-9][0-9]*$/.test(identity.identifier)) return undefined
      const response = await fetchExact(`https://itunes.apple.com/lookup?id=${identity.identifier}&entity=macSoftware`, signal), data = await response.json() as any
      const app = data.results?.length === 1 ? data.results[0] : undefined
      if (!app || String(app.trackId) !== identity.identifier || typeof app.bundleId !== "string" || typeof app.trackName !== "string" || typeof app.version !== "string" || typeof app.trackViewUrl !== "string" || new URL(app.trackViewUrl).hostname !== "apps.apple.com") return undefined
      return { appId: identity.identifier, bundleId: app.bundleId, name: app.trackName, version: app.version, storeUrl: app.trackViewUrl }
    },
    async inspectInstalledStoreApplication(application) {
      const paths = (await run("/usr/bin/mdfind", ["-onlyin", "/Applications", `kMDItemAppStoreAdamID == ${application.appId}`])).stdout.split("\n").filter(Boolean)
      if (paths.length !== 1) return undefined
      const path = await realpath(paths[0]); if (!path.startsWith("/Applications/") || !path.endsWith(".app")) return undefined
      const info = join(path, "Contents", "Info.plist")
      const bundle = (await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", info])).stdout.trim()
      if (bundle !== application.bundleId || !(await lstat(join(path, "Contents", "_MASReceipt", "receipt"))).isFile()) return undefined
      await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", path])
      const assessed = await run("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=4", path])
      if (!/source=Mac App Store/.test(`${assessed.stdout}\n${assessed.stderr}`)) return undefined
      const signed = await run("/usr/bin/codesign", ["-dv", "--verbose=4", path]), team = /^TeamIdentifier=([A-Z0-9]{10})\s*$/m.exec(`${signed.stdout}\n${signed.stderr}`)?.[1]
      if (!team) return undefined
      const executable = (await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", info])).stdout.trim()
      if (!/^[^/\\\x00-\x1f]+$/.test(executable)) return undefined
      const hash = createHash("sha256")
      for await (const piece of createReadStream(join(path, "Contents", "MacOS", executable))) hash.update(piece)
      return { bundleId: bundle, teamId: team, sha256: hash.digest("hex"), source: "Mac App Store" }
    },
    async verifyStoreReceipt(path, appId, signal) {
      // Store package metadata must name the exact product and be Apple-signed;
      // InstallCapability separately enforces Gatekeeper, Team ID and digest.
      if (!/^[1-9][0-9]*$/.test(appId)) return false
      const result = await run("/usr/sbin/pkgutil", ["--check-signature", path], signal)
      if (!/Apple (?:Software|Root|Mac OS)/.test(result.stdout)) return false
      const dir = await mkdtemp(join(tmpdir(), "gora-store-receipt-"))
      try {
        const output = join(dir, "package"); await run("/usr/sbin/pkgutil", ["--expand", path, output], signal)
        const distribution = await readFile(join(output, "Distribution"), "utf8")
        return new RegExp(`(?:product-id|apple-id|item-id)=["']${appId}["']`).test(distribution)
      } catch { return false } finally { await rm(dir, { recursive: true, force: true }) }
    },
  }
}
