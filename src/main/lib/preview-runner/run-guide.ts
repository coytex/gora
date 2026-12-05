/**
 * Reading the project's run guide (`.gora/RUN.md`) for the preview helper.
 * The folder may come from somebody else's repository: a link (for `.gora` or
 * the file) is never followed, and nothing of where it points is shown.
 */
import { join } from "node:path"
import { PROJECT_RUN_GUIDE_PATH } from "../../../shared/preview-runner"
import { goraDirState, readPlain } from "./safe-fs"

/** How much of the guide the helper's prompt carries. */
export const RUN_GUIDE_PROMPT_CAP = 8000

export interface RunGuide {
  content: string
  truncated: boolean
}

/** The guide's text (cut at `cap` characters), or null when there is none, it is empty or it is a link. Never throws. */
export async function readRunGuide(root: string, cap = RUN_GUIDE_PROMPT_CAP): Promise<RunGuide | null> {
  try {
    if ((await goraDirState(root)) === "absent") return null
    const text = await readPlain(join(root, PROJECT_RUN_GUIDE_PATH))
    if (text === null || !text.trim()) return null
    if (text.includes("\0")) return null
    return text.length > cap ? { content: text.slice(0, cap), truncated: true } : { content: text, truncated: false }
  } catch {
    return null
  }
}
