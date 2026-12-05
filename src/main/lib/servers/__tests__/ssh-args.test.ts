import { describe, expect, it } from "vitest"
import {
  buildCheckArgs, buildExecArgs, buildForwardArgs, buildMasterArgs, buildProxyCommand, buildScpArgs,
  controlPath, identityPath, knownHostsPath, shQuote,
} from "../ssh-args"

const base = { user: "ops", host: "10.0.0.5", port: 2222, ctlPath: "/d/servers/ctl/abc" }

describe("ssh-args", () => {
  it("pins the master vector", () => {
    expect(buildMasterArgs({ ...base, identityFile: "/d/servers/keys/s1", knownHostsFile: "/d/servers/known_hosts/s1" })).toEqual([
      "-M", "-N", "-S", "/d/servers/ctl/abc", "-o", "ControlPersist=no",
      "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", "UserKnownHostsFile=/d/servers/known_hosts/s1", "-o", "GlobalKnownHostsFile=/dev/null",
      "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=10",
      "-o", "ServerAliveCountMax=3", "-o", "LogLevel=ERROR",
      "-i", "/d/servers/keys/s1", "-p", "2222", "ops@10.0.0.5",
    ])
  })

  it("adds a ProxyCommand through the jump host master", () => {
    const via = { user: "gora-ops", host: "1.2.3.4", port: 22, ctlPath: "/d/servers/ctl/via" }
    expect(buildProxyCommand(via)).toBe("ssh -S '/d/servers/ctl/via' -o ControlMaster=no -W %h:%p -p 22 gora-ops@1.2.3.4")
    const args = buildMasterArgs({ ...base, identityFile: "/k", knownHostsFile: "/kh", via })
    expect(args).toContain("ProxyCommand=ssh -S '/d/servers/ctl/via' -o ControlMaster=no -W %h:%p -p 22 gora-ops@1.2.3.4")
    expect(args[args.length - 1]).toBe("ops@10.0.0.5")
  })

  it("omits -p when no port and never passes key material", () => {
    const args = buildMasterArgs({ user: "u", host: "h", ctlPath: "/c", identityFile: "/k", knownHostsFile: "/kh" })
    expect(args).not.toContain("-p")
    expect(args.join(" ")).not.toMatch(/PRIVATE KEY/)
  })

  it("pins exec, check, forward and scp vectors", () => {
    expect(buildExecArgs({ ...base, command: "echo hi" })).toEqual([
      "-S", "/d/servers/ctl/abc", "-o", "ControlMaster=no", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", "ops@10.0.0.5", "--", "echo hi",
    ])
    expect(buildCheckArgs(base)).toEqual(["-S", "/d/servers/ctl/abc", "-O", "check", "ops@10.0.0.5"])
    expect(buildForwardArgs({ ...base, localPort: 5901, remoteHost: "127.0.0.1", remotePort: 5900, op: "forward" })).toEqual([
      "-S", "/d/servers/ctl/abc", "-O", "forward", "-L", "127.0.0.1:5901:127.0.0.1:5900", "ops@10.0.0.5",
    ])
    expect(buildForwardArgs({ ...base, localPort: 5901, remoteHost: "127.0.0.1", remotePort: 5900, op: "cancel" })[3]).toBe("cancel")
    expect(buildScpArgs({ ...base, direction: "upload", localPath: "/l/a", remotePath: "/r/a", recursive: true })).toEqual([
      "-o", "ControlPath=/d/servers/ctl/abc", "-o", "ControlMaster=no", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR",
      "-r", "-P", "2222", "--", "/l/a", "ops@10.0.0.5:/r/a",
    ])
    expect(buildScpArgs({ ...base, direction: "download", localPath: "/l/a", remotePath: "/r/a" }).slice(-2)).toEqual(["ops@10.0.0.5:/r/a", "/l/a"])
  })

  it("derives short per-server paths", () => {
    const ctl = controlPath("/data", "server-with-a-very-long-id")
    expect(ctl).toMatch(/^\/data\/servers\/ctl\/[0-9a-f]{12}$/)
    expect(identityPath("/data", "s1")).toBe("/data/servers/keys/s1")
    expect(knownHostsPath("/data", "s1")).toBe("/data/servers/known_hosts/s1")
  })

  it("quotes shell operands", () => {
    expect(shQuote("a'b")).toBe(`'a'\\''b'`)
  })
})
