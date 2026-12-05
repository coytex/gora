/** The branch a working copy is on, for the scan's per-branch storage. Never throws; null for a detached HEAD, no git or a timeout. */
import { simpleGit } from "simple-git"

export async function currentBranch(root: string): Promise<string | null> {
  try {
    const git = simpleGit({ baseDir: root, timeout: { block: 4000 } })
    const name = (await git.revparse(["--abbrev-ref", "HEAD"])).trim()
    return !name || name === "HEAD" ? null : name
  } catch {
    return null
  }
}
