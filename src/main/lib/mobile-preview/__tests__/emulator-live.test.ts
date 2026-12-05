/**
 * Opt-in check against Google's real repository (network, ~10 MB): GORA_EMULATOR_LIVE=1. Reads the real package lists, downloads
 * platform-tools with the installer's own downloader (sha1 verified), unpacks it with the installer's own extractor and checks adb.
 */
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { downloadVerified, extractZip } from "../emulator-files"
import { REPO_MANIFEST, SYSTEM_IMAGE_CANDIDATES, planInstall, systemImageManifestUrl } from "../emulator-manifest"

describe.skipIf(process.env.GORA_EMULATOR_LIVE !== "1")("Google repository (live)", () => {
  it("lists the three pieces and installs platform-tools", async () => {
    const text = async (url: string) => (await fetch(url)).text()
    const tags = [...new Set(SYSTEM_IMAGE_CANDIDATES.map((c) => c.tag))]
    const xmls = await Promise.all(tags.flatMap((tag) => SYSTEM_IMAGE_CANDIDATES.filter((c) => c.tag === tag).map(async (c) => ({ tag, api: c.api, xml: await text(systemImageManifestUrl(tag)) }))))
    const plan = planInstall(await text(REPO_MANIFEST), xmls)
    console.log("LIVE plan", plan.emulator.revision, plan.platformTools.revision, plan.systemImage.revision, plan.systemImageTag, plan.systemImage.size)
    const dir = await mkdtemp(join(tmpdir(), "emu-live-"))
    try {
      const zip = join(dir, "pt.zip")
      await downloadVerified({ url: plan.platformTools.url, dest: zip, size: plan.platformTools.size, sha1: plan.platformTools.sha1, onBytes: () => undefined })
      await extractZip(zip, join(dir, "platform-tools"), 1 << 30)
      expect((await stat(join(dir, "platform-tools", "adb"))).mode & 0o111).not.toBe(0)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, 120_000)
})
