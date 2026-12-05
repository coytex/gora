// Makes android/app/src/test/resources/updates-latest-server.json from the REAL server pieces: archive the desktop repo's feat/auto-update
// (the reconciled contract), `node scripts/release/build-cli.mjs`, drop this file at that checkout's root and run `npx tsx gen-updates-fixture.ts`
// inside a Gora development container. It publishes with the real gora-release CLI into a throwaway store and records what updates.latest answers.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { findLatest } from "./src/main/lib/updates/service"
const here = process.cwd()
const work = mkdtempSync(join(here, "store-"))
const keydir = join(work, "key"); const root = join(work, "releases")
const cli = join(here, "server-dist/gora-release.cjs")
const run = (args: string[]) => { const r = spawnSync("node", [cli, ...args], { encoding: "utf8" }); if (r.status !== 0) throw new Error(args.join(" ") + ": " + r.stderr); return r.stdout }
run(["keygen", "--dir", keydir])
const apk = join(work, "app.apk"); writeFileSync(apk, Buffer.alloc(4096, 7))
const pub = readFileSync(join(keydir, "ed25519.pub"), "utf8").trim()
const publish = (build: string, maxServer: string) => run(["publish", "--root", root, "--key", join(keydir, "ed25519"), "--product", "android-arm64", "--channel", "beta", "--version", "2.0.0-beta.39", "--build", build, "--min-server", "0.0.114", "--max-server", maxServer, "--artifact", apk, "--name", "gora-mobile-2.0.0-beta.39.apk", "--notes-ru", "Автообновление", "--notes-en", "Auto-update"])
// two builds of one version coexist: the directory is <version>-<build>
publish("2000040", "0.9.0"); publish("2000041", "0.9.0")
const cfg = { root, serverVersion: "0.0.114", publicKeys: [pub] }
const out: Record<string, unknown> = {}
out.available = findLatest({ product: "android-arm64", channel: "beta", currentVersion: "2.0.0-beta.38", currentBuild: 2000039 }, cfg, {})
out.newerBuildOfTheInstalledVersion = findLatest({ product: "android-arm64", channel: "beta", currentVersion: "2.0.0-beta.39", currentBuild: 2000040 }, cfg, {})
out.upToDate = findLatest({ product: "android-arm64", channel: "beta", currentVersion: "2.0.0-beta.39", currentBuild: 2000041 }, cfg, {})
out.noRelease = findLatest({ product: "android-arm64", channel: "stable", currentVersion: "2.0.0-beta.38", currentBuild: 2000039 }, cfg, {})
out.blocked = findLatest({ product: "android-arm64", channel: "beta", currentVersion: "2.0.0-beta.38", currentBuild: 2000039 }, { root, serverVersion: "1.0.0", publicKeys: [pub] }, {})
out.unavailable = findLatest({ product: "android-arm64", channel: "beta" }, { root: null, serverVersion: "0.0.114" }, {})
out.pubkey = pub
console.log(JSON.stringify(out))
