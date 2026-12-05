import { afterEach, describe, expect, it, vi } from "vitest"

const info = vi.fn()
const homedir = vi.fn()
vi.mock("node:os", () => ({ userInfo: () => info(), homedir: () => homedir() }))

import { safeHomedir, safeUsername } from "../safe-user"

const enoent = () => { throw new Error("uv_os_get_passwd returned ENOENT") }

describe("safe user helpers", () => {
  const saved = { USER: process.env.USER, LOGNAME: process.env.LOGNAME, HOME: process.env.HOME }
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    info.mockReset(); homedir.mockReset()
  })

  it("uses os.userInfo when it works", () => {
    info.mockReturnValue({ username: "alice" })
    expect(safeUsername()).toBe("alice")
  })
  it("falls back USER, then LOGNAME, then gora", () => {
    info.mockImplementation(enoent)
    process.env.USER = "u1"; process.env.LOGNAME = "l1"
    expect(safeUsername()).toBe("u1")
    delete process.env.USER
    expect(safeUsername()).toBe("l1")
    delete process.env.LOGNAME
    expect(safeUsername()).toBe("gora")
  })
  it("home dir falls back to HOME and never throws", () => {
    homedir.mockImplementation(enoent)
    process.env.HOME = "/srv/gora/profile/home"
    expect(safeHomedir()).toBe("/srv/gora/profile/home")
    delete process.env.HOME
    expect(safeHomedir()).toBe("")
  })
})
