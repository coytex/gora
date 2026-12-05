import { TRPCError } from "@trpc/server"
import { getErrorShape } from "@trpc/server/unstable-core-do-not-import"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { publicProcedure, router } from "../../lib/trpc"
import {
  CapabilityError,
  isCapabilityError,
  openPathBestEffort,
  type CapabilityCode,
  type NativeOps,
} from "../native"
import { createNodeNativeOps } from "../node/native"
import { createTestNativeOps, createTestRuntime } from "../testing"

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-native-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const UNSUPPORTED_ON_SERVER: Array<[string, CapabilityCode, (native: NativeOps) => Promise<unknown>]> = [
  ["pickFiles", "native.pickFiles", (n) => n.pickFiles({ multiple: true })],
  ["pickDirectory", "native.pickDirectory", (n) => n.pickDirectory({})],
  ["saveFile", "native.saveFile", (n) => n.saveFile({ defaultPath: "x.md" })],
  ["openExternal", "native.openExternal", (n) => n.openExternal("https://example.com")],
  ["openPath", "native.openPath", (n) => n.openPath("/tmp")],
  ["showItemInFolder", "native.showItemInFolder", (n) => n.showItemInFolder("/tmp")],
  ["clipboardWrite", "native.clipboard", (n) => n.clipboardWrite("text")],
  ["notify", "native.notify", (n) => n.notify({ title: "t", body: "b" })],
]

describe("CapabilityError", () => {
  it("carries a stable code, the capability and the runtime kind", () => {
    const error = new CapabilityError("native.pickDirectory", "node-server")
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe("CAPABILITY_UNSUPPORTED")
    expect(error.capability).toBe("native.pickDirectory")
    expect(error.runtime).toBe("node-server")
    expect(error.name).toBe("CapabilityError")
    expect(error.message).toContain("native.pickDirectory")
    expect(error.message).toContain("node-server")
  })

  it("is recognised structurally, e.g. after a module reload", () => {
    expect(isCapabilityError(new CapabilityError("native.notify", "test"))).toBe(true)
    expect(isCapabilityError({ code: "CAPABILITY_UNSUPPORTED", capability: "native.notify" })).toBe(true)
    expect(isCapabilityError(new Error("nope"))).toBe(false)
    expect(isCapabilityError({ code: "CAPABILITY_UNSUPPORTED" })).toBe(false)
    expect(isCapabilityError(null)).toBe(false)
  })
})

describe("node NativeOps", () => {
  it.each(UNSUPPORTED_ON_SERVER)("%s rejects with a typed CapabilityError", async (_name, capability, call) => {
    const native = createNodeNativeOps({ trashDir: tempDir() })
    const failure = await call(native).then(
      () => null,
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(CapabilityError)
    expect((failure as CapabilityError).capability).toBe(capability)
    expect((failure as CapabilityError).runtime).toBe("node-server")
  })

  describe("trash()", () => {
    const now = () => new Date("2026-10-16T12:00:00Z")

    it("moves a file into <trash>/<date>/ instead of deleting it", async () => {
      const root = tempDir()
      const trashDir = join(root, "trash")
      const file = join(root, "note.txt")
      writeFileSync(file, "keep me")
      await createNodeNativeOps({ trashDir, now }).trash(file)
      expect(existsSync(file)).toBe(false)
      expect(readFileSync(join(trashDir, "2026-10-16", "note.txt"), "utf8")).toBe("keep me")
    })

    it("moves directories and avoids name collisions", async () => {
      const root = tempDir()
      const trashDir = join(root, "trash")
      const native = createNodeNativeOps({ trashDir, now })
      for (const content of ["first", "second"]) {
        const dir = join(root, "folder")
        mkdirSync(dir)
        writeFileSync(join(dir, "a.txt"), content)
        await native.trash(dir)
      }
      expect(readdirSync(join(trashDir, "2026-10-16")).sort()).toEqual(["folder", "folder.1"])
      expect(readFileSync(join(trashDir, "2026-10-16", "folder", "a.txt"), "utf8")).toBe("first")
      expect(readFileSync(join(trashDir, "2026-10-16", "folder.1", "a.txt"), "utf8")).toBe("second")
    })

    it("rejects a missing path and leaves nothing half-moved", async () => {
      const root = tempDir()
      const native = createNodeNativeOps({ trashDir: join(root, "trash"), now })
      await expect(native.trash(join(root, "missing"))).rejects.toMatchObject({ code: "ENOENT" })
    })

    it("refuses to trash something that is already in the trash", async () => {
      const root = tempDir()
      const trashDir = join(root, "trash")
      mkdirSync(join(trashDir, "2026-10-16"), { recursive: true })
      const inside = join(trashDir, "2026-10-16", "old.txt")
      writeFileSync(inside, "x")
      const native = createNodeNativeOps({ trashDir, now })
      await expect(native.trash(inside)).rejects.toThrow(/already in the trash/)
      await expect(native.trash(trashDir)).rejects.toThrow(/already in the trash/)
      expect(existsSync(inside)).toBe(true)
    })
  })
})

describe("test NativeOps", () => {
  it("is unsupported by default and lets a test override single operations", async () => {
    const native = createTestNativeOps({ pickDirectory: async () => "/tmp/project" })
    await expect(native.pickDirectory({})).resolves.toBe("/tmp/project")
    await expect(native.pickFiles({})).rejects.toMatchObject({
      capability: "native.pickFiles",
      runtime: "test",
    })
    expect(createTestRuntime().native).toBeDefined()
  })
})

describe("openPathBestEffort", () => {
  it("ignores OS failures like the old unchecked shell.openPath call", async () => {
    const native = createTestNativeOps({
      openPath: async () => {
        throw new Error("Failed to open path")
      },
    })
    await expect(openPathBestEffort(native, "/nope")).resolves.toBeUndefined()
  })

  it("still reports a missing capability", async () => {
    const native = createNodeNativeOps({ trashDir: tempDir() })
    await expect(openPathBestEffort(native, "/tmp")).rejects.toBeInstanceOf(CapabilityError)
  })
})

describe("tRPC error formatter", () => {
  const appRouter = router({
    pick: publicProcedure.mutation(async () => {
      await createNodeNativeOps({ trashDir: tempDir() }).pickDirectory({})
    }),
    broken: publicProcedure.mutation(() => {
      throw new Error("plain failure")
    }),
    wrapped: publicProcedure.mutation(() => {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "wrapped",
        cause: new CapabilityError("native.openExternal", "node-server"),
      })
    }),
  })
  const caller = appRouter.createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } })

  function shapeFor(error: unknown, path: string) {
    return getErrorShape({
      config: appRouter._def._config,
      error: error as TRPCError,
      type: "mutation",
      path,
      input: undefined,
      ctx: { getWindow: () => null, identity: { kind: "internal", source: "test" } },
    })
  }

  async function failure(call: () => Promise<unknown>): Promise<TRPCError> {
    const error = await call().then(
      () => null,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(TRPCError)
    return error as TRPCError
  }

  it("turns a CapabilityError into PRECONDITION_FAILED with data.capability", async () => {
    const error = await failure(() => caller.pick())
    expect(error.cause).toBeInstanceOf(CapabilityError)
    const shape = shapeFor(error, "pick")
    expect(shape.code).toBe(-32012)
    expect(shape.data).toMatchObject({
      code: "PRECONDITION_FAILED",
      httpStatus: 412,
      capability: "native.pickDirectory",
      path: "pick",
    })
    expect(shape.message).toContain("native.pickDirectory")
  })

  it("finds a CapabilityError wrapped inside another TRPCError", async () => {
    const error = await failure(() => caller.wrapped())
    const shape = shapeFor(error, "wrapped")
    expect(shape.code).toBe(-32012)
    expect(shape.data).toMatchObject({ code: "PRECONDITION_FAILED", capability: "native.openExternal" })
  })

  it("leaves every other error untouched", async () => {
    const error = await failure(() => caller.broken())
    const shape = shapeFor(error, "broken")
    expect(shape.code).toBe(-32603)
    expect(shape.data).toMatchObject({ code: "INTERNAL_SERVER_ERROR", httpStatus: 500 })
    expect("capability" in shape.data).toBe(false)
  })

  it("keeps the development stack behaviour", async () => {
    vi.stubEnv("NODE_ENV", "development")
    try {
      const error = await failure(() => caller.broken())
      expect(typeof shapeFor(error, "broken").data.stack).toBe("string")
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
