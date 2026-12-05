/**
 * Regenerates src/shared/plugin-catalog.claude.json from the official Claude Code marketplace
 * (anthropics/claude-plugins-official).
 *
 *   npx tsx scripts/build-plugin-catalog.ts [--no-verify] [--at <marketplace commit>]
 *
 * Checks out the marketplace (the current HEAD, or `--at` a commit: the pinned one reproduces the bundled catalog), builds
 * the catalog with the same builder the app uses (src/main/lib/plugin-catalog/build.ts: what each plugin brings is counted
 * by the reader the runtime uses), checks that every source repository still answers, and keeps the Russian text of
 * src/shared/plugin-catalog.ru.json. The hand-written entries (plugin-catalog.curated.json) are not touched.
 */
import { execFile } from "node:child_process"
import { promises as fs } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { buildClaudeCatalog } from "../src/main/lib/plugin-catalog/build"

const run = promisify(execFile)
const root = join(__dirname, "..")
const MARKETPLACE_REPO = "anthropics/claude-plugins-official"
const verify = !process.argv.includes("--no-verify")
const at = process.argv.includes("--at") ? process.argv[process.argv.indexOf("--at") + 1] : undefined
const git = (args: string[], timeout = 120_000) => run("git", args, { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 64 * 1024 * 1024, timeout })

async function main(): Promise<void> {
  const tmp = await fs.mkdtemp(join(tmpdir(), "gora-catalog-"))
  try {
    const checkout = join(tmp, "marketplace")
    if (at) {
      await git(["init", "-q", checkout])
      await git(["-C", checkout, "remote", "add", "origin", `https://github.com/${MARKETPLACE_REPO}.git`])
      await git(["-C", checkout, "fetch", "-q", "--depth", "1", "origin", at])
      await git(["-C", checkout, "checkout", "-q", at])
    } else await git(["clone", "-q", "--depth", "1", `https://github.com/${MARKETPLACE_REPO}.git`, checkout])
    const commit = (await git(["-C", checkout, "rev-parse", "HEAD"])).stdout.trim()
    const ru = JSON.parse(await fs.readFile(join(root, "src/shared/plugin-catalog.ru.json"), "utf8").catch(() => "{}")) as Record<string, string>
    const marketplace = JSON.parse(await fs.readFile(join(checkout, ".claude-plugin/marketplace.json"), "utf8")) as { plugins: Array<{ source?: { url?: string } | string }> }

    const reachable = new Map<string, boolean>()
    if (verify) {
      const repos = [...new Set(marketplace.plugins.flatMap((plugin) => {
        const match = typeof plugin.source === "object" ? /github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(plugin.source.url ?? "") : null
        return match ? [match[1]!] : []
      }))]
      let next = 0
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (next < repos.length) {
          const repo = repos[next++]!
          reachable.set(repo, await git(["ls-remote", "--exit-code", `https://github.com/${repo}.git`, "HEAD"], 30_000).then(() => true, () => false))
        }
      }))
    }

    const { file, dropped } = await buildClaudeCatalog({
      marketplaceDir: checkout, commit, ru, generatedAt: new Date().toISOString().slice(0, 10),
      ...(verify ? { repoOk: (repo: string) => reachable.get(repo) !== false } : {}),
    })
    await fs.writeFile(join(root, "src/shared/plugin-catalog.claude.json"), `${JSON.stringify(file, null, 1)}\n`)
    console.log(`marketplace ${MARKETPLACE_REPO}@${commit.slice(0, 12)}: ${marketplace.plugins.length} listed, ${file.entries.length} kept, ${dropped.length} dropped`)
    for (const [name, why] of dropped) console.log(`  dropped ${name}: ${why}`)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

void main().catch((error) => { console.error(error); process.exit(1) })
