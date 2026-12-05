import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BlenderRuntime } from "../config"

export const FAKE_BLENDER = join(import.meta.dirname, "fake-blender.cjs")

/** A runtime around the fake Blender, with a fresh project and tools folder. */
export function fakeRuntime(overrides: Partial<BlenderRuntime> = {}): BlenderRuntime {
  const root = mkdtempSync(join(tmpdir(), "gora-blender-test-"))
  const toolsRoot = join(root, "tools")
  const projectDir = join(root, "project")
  return {
    binary: FAKE_BLENDER,
    libDir: null,
    toolsRoot,
    projectDir,
    blenderDir: join(projectDir, "blender"),
    userDir: join(toolsRoot, "user"),
    bridgeDir: join(root, "bridge"),
    slotsDir: join(toolsRoot, "slots"),
    threads: 2,
    maxConcurrentRenders: 2,
    idleMs: 60_000,
    startTimeoutMs: 10_000,
    defaultTimeoutMs: 10_000,
    maxTimeoutMs: 20_000,
    ...overrides,
  }
}
