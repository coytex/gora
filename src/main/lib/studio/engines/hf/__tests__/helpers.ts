import { readFileSync } from "node:fs"
import { join } from "node:path"
import { filesOfSiblings, filesOfTree, readInfo, type HfRepoInfo } from "../api"
import type { ClassifyInput } from "../rules"

export const fixture = (name: string): Record<string, unknown> & { siblings?: unknown[] } => JSON.parse(readFileSync(join(__dirname, "fixtures", name), "utf8"))

/** A repo as `inspectRepo` returns it, built from a recorded Hub answer. */
export function infoFrom(name: string, repo: string, over: Partial<HfRepoInfo> = {}): HfRepoInfo {
  const doc = fixture(name)
  return { ...readInfo(repo, doc), files: filesOfSiblings(doc.siblings), truncated: false, ...over }
}

export function classifyInput(info: HfRepoInfo, over: Partial<ClassifyInput> = {}): ClassifyInput {
  return { info, requestedRevision: null, subdir: null, focusFile: null, readJson: async () => { throw new Error("no file reads in this test") }, ...over }
}

export const HOST = { ramAvailableBytes: 80 * 1024 ** 3, diskFreeBytes: 2000 * 1024 ** 3, diskUsedBytes: 0, diskBudgetBytes: 60 * 1024 ** 3 }
