import { describe, expect, it } from "vitest"
import { detectHostKind, evaluateHost, parseProbe, tierOf, type HostFacts } from "../../../../shared/server-installer"
import { buildSshArgs } from "../../../server-connection/tunnel"
import { buildMagicPacket, buildMdnsQuery, collectHosts, parseMdnsResponse, parseTailscaleStatus, detectLocalTailscale } from "../lan"
import { buildEnvFile, failureCode, launchStepCommand, parseStatus, redactSecrets, stepOutcome, uploadCommand, validHost } from "../remote"
import { bundledAssets } from "../assets"
import { buildSshExecArgs, classifySshError } from "../ssh-transport"
import { GOOD_PROBE } from "./fake-host"

const facts = (probe = GOOD_PROBE, extra: Partial<HostFacts> = {}): HostFacts => ({ ...parseProbe(probe, { isRoot: true, sudoOk: false }), ...extra })
const ids = (f: HostFacts, own = false) => evaluateHost(f, { own }).checks.map((c) => `${c.id}:${c.level}`)

describe("evaluateHost", () => {
  it("accepts a supported server and reports the tier, other services and the pending reboot", () => {
    const evaluation = evaluateHost(facts(), { own: false })
    expect(evaluation.canInstall).toBe(true)
    expect(evaluation.tier).toBe("solo")
    expect(ids(facts())).toEqual(expect.arrayContaining(["os:ok", "memory:ok", "disk:ok", "otherServices:warn", "reboot:warn"]))
  })

  it.each([
    ["unsupported distribution", { osId: "centos", osVersion: "9" }, "osUnsupported"],
    ["old ubuntu", { osId: "ubuntu", osVersion: "18.04" }, "osUnsupported"],
    ["arm", { arch: "aarch64" }, "arch"],
    ["openvz", { virt: "openvz" }, "virt"],
    ["container host", { container: "lxc" }, "virt"],
    ["no systemd", { systemd: false }, "systemd"],
    ["no cgroup v2", { cgroup2: false }, "cgroup"],
    ["tiny memory", { memMb: 1000 }, "memoryLow"],
    ["tiny disk", { diskFreeGb: 10 }, "diskLow"],
    ["offline", { internet: false }, "internet"],
    ["port 4820 busy", { busyPorts: [4820] }, "port4820"],
    ["no rights", { isRoot: false, sudoOk: false }, "admin"],
    ["already installed", { goraInstalled: true }, "installed"],
  ] as const)("stops: %s", (_name, patch, id) => {
    const evaluation = evaluateHost(facts(GOOD_PROBE, patch as Partial<HostFacts>), { own: false })
    expect(evaluation.canInstall).toBe(false)
    expect(evaluation.checks.some((c) => c.id === id && c.level === "stop")).toBe(true)
  })

  it("a newer Ubuntu or Debian is allowed with a warning", () => {
    expect(ids(facts(GOOD_PROBE, { osId: "ubuntu", osVersion: "25.04" }))).toContain("osUntested:warn")
    expect(evaluateHost(facts(GOOD_PROBE, { osId: "debian", osVersion: "13" }), { own: false }).canInstall).toBe(true)
  })

  it("an own machine that can sleep gets the sleep warning; a rented one does not", () => {
    const sleepy = facts(GOOD_PROBE, { sleepPossible: true, laptop: true })
    expect(ids(sleepy, true)).toContain("sleep:warn")
    expect(ids(sleepy, false)).not.toContain("sleep:warn")
  })

  it("macOS and Windows hosts are detected and explained, never installed", () => {
    expect(detectHostKind("Darwin\n")).toBe("macos")
    expect(detectHostKind("Microsoft Windows [Version 10.0.1]")).toBe("windows")
    expect(detectHostKind("MINGW64_NT-10.0")).toBe("windows")
    expect(detectHostKind("Linux")).toBe("other-linux")
    const mac = evaluateHost({ ...facts(), os: "macos" }, { own: true })
    expect(mac.canInstall).toBe(false)
    expect(mac.checks[0].id).toBe("hostMac")
  })

  it("tiers follow the design table", () => {
    expect(tierOf({ cpus: 2, memMb: 3900, diskFreeGb: 30 })).toBe("trial")
    expect(tierOf({ cpus: 8, memMb: 16000, diskFreeGb: 150 })).toBe("team")
    expect(tierOf({ cpus: 1, memMb: 1000, diskFreeGb: 10 })).toBe("none")
  })

  it("parseProbe reads the host's key=value lines", () => {
    const f = facts()
    expect(f).toMatchObject({ osId: "ubuntu", memMb: 7900, busyPorts: [80, 443], sshPort: 2222, lanIps: ["192.168.1.20"], mac: "aa:bb:cc:dd:ee:ff", tailscale: "absent" })
  })
})

describe("remote helpers", () => {
  it("the env file quotes every value and refuses newlines", () => {
    expect(buildEnvFile({ A: "it's", B: undefined, C: "" })).toBe("A='it'\\''s'\n")
    expect(() => buildEnvFile({ A: "x\nB=1" })).toThrow()
    expect(() => buildEnvFile({ "bad name": "x" })).toThrow()
  })

  it("steps start detached and non-root accounts use passwordless sudo only", () => {
    const root = launchStepCommand("docker", true)
    expect(root).toContain("systemd-run --unit=gora-install-docker")
    expect(root).toContain("setsid")
    expect(root.startsWith("sh -c")).toBe(true)
    expect(launchStepCommand("docker", false).startsWith("sudo -n sh -c")).toBe(true)
    expect(uploadCommand("/var/lib/gora-installer/env", "0600", false)).toContain("sudo -n")
  })

  it("status marks become step outcomes", () => {
    const status = parseStatus("done.apt=1\nrunning.docker=5\nfailed.image=41\n---GORA-LOG---\nline one\nline two\n")
    expect(stepOutcome(status, "apt")).toEqual({ state: "done" })
    expect(stepOutcome(status, "docker")).toEqual({ state: "running" })
    expect(stepOutcome(status, "image")).toEqual({ state: "failed", rc: 41 })
    expect(stepOutcome(status, "user")).toEqual({ state: "pending" })
    expect(status.log).toEqual(["line one", "line two"])
  })

  it("failure codes follow screen 4e", () => {
    expect(failureCode("image", 41, "")).toBe("image-verify")
    expect(failureCode("image", 40, "")).toBe("image-download")
    expect(failureCode("apt", 21, "E: Could not get lock /var/lib/dpkg/lock")).toBe("busy-updates")
    expect(failureCode("apt", 22, "dpkg error")).toBe("apt-failed")
    expect(failureCode("docker", 26, "write error: No space left on device")).toBe("no-space")
    expect(failureCode("compose", 72, "")).toBe("not-started")
  })

  it("redactSecrets removes passwords, tokens, long blobs, private keys and the known secrets", () => {
    const text = "password=hunter2 token: abc123 key=zzz mysecretvalue -----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY----- " + "A".repeat(50)
    const out = redactSecrets(text, ["mysecretvalue"])
    for (const leak of ["hunter2", "abc123", "zzz", "mysecretvalue", "AAAA", "A".repeat(50)]) expect(out).not.toContain(leak)
  })

  it("validHost accepts names and addresses only", () => {
    for (const ok of ["203.0.113.10", "box.local", "my-host", "fe80::1"]) expect(validHost(ok)).toBe(true)
    for (const bad of ["", "-o", "a b", "a;b", "a$(x)", "a/b"]) expect(validHost(bad)).toBe(false)
  })
})

describe("ssh transport", () => {
  const endpoint = { host: "203.0.113.10", port: 2222, user: "root", knownHostsFile: "/data/known_hosts/x" }

  it("pins the host key to Gora's own known_hosts and never auto-accepts", () => {
    const args = buildSshExecArgs(endpoint, { identityFile: "/k" }, "true").join(" ")
    expect(args).toContain("StrictHostKeyChecking=yes")
    expect(args).toContain("UserKnownHostsFile=/data/known_hosts/x")
    expect(args).toContain("BatchMode=yes")
    expect(args).toContain("-p 2222")
  })

  it("a password never appears in the argument vector", () => {
    const args = buildSshExecArgs(endpoint, { password: "s3cret-pass" }, "true")
    expect(args.join(" ")).not.toContain("s3cret-pass")
    expect(args.join(" ")).toContain("PubkeyAuthentication=no")
    expect(args.join(" ")).toContain("BatchMode=no")
  })

  it("classifies ssh failures into the cases of screen 4b", () => {
    expect(classifySshError("ssh: connect to host x port 22: Connection refused", false)).toBe("refused")
    expect(classifySshError("ssh: connect to host x port 22: Operation timed out", false)).toBe("timeout")
    expect(classifySshError("ssh: Could not resolve hostname x", false)).toBe("dns")
    expect(classifySshError("Permission denied, please try again.", true)).toBe("auth")
    expect(classifySshError("root@x: Permission denied (publickey,password).", true)).toBe("auth")
    expect(classifySshError("root@x: Permission denied (publickey).", true)).toBe("password-disabled")
    expect(classifySshError("root@x: Permission denied (publickey).", false)).toBe("auth")
    expect(classifySshError("Host key verification failed.", false)).toBe("hostkey-unknown")
    expect(classifySshError("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@", false)).toBe("hostkey-changed")
    expect(classifySshError("Load key: incorrect passphrase supplied", false)).toBe("passphrase")
  })

  it("the managed tunnel reads Gora's own known_hosts when one is set, and is unchanged otherwise", () => {
    const base = { host: "h", identityFile: "/k", localPort: 1234 }
    expect(buildSshArgs(base).join(" ")).not.toContain("UserKnownHostsFile")
    const withFile = buildSshArgs({ ...base, knownHostsFile: "/data/known_hosts/x" }).join(" ")
    expect(withFile).toContain("UserKnownHostsFile=/data/known_hosts/x")
    expect(withFile).toContain("StrictHostKeyChecking=yes")
  })
})

describe("lan", () => {
  function name(n: string): Buffer {
    return Buffer.concat([...n.split(".").map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])])
  }
  function record(n: Buffer | string, type: number, rdata: Buffer): Buffer {
    const head = Buffer.alloc(10)
    head.writeUInt16BE(type, 0)
    head.writeUInt16BE(1, 2)
    head.writeUInt16BE(rdata.length, 8)
    return Buffer.concat([typeof n === "string" ? name(n) : n, head, rdata])
  }
  function response(records: Buffer[]): Buffer {
    const header = Buffer.alloc(12)
    header.writeUInt16BE(records.length, 6)
    return Buffer.concat([header, ...records])
  }

  it("builds a query the way a resolver would and reads a Bonjour answer", () => {
    const query = buildMdnsQuery([{ name: "_ssh._tcp.local", type: 12 }])
    expect(query.readUInt16BE(4)).toBe(1)
    const srv = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x00, 0x16]), name("macmini.local")])
    const packet = response([
      record("_ssh._tcp.local", 12, name("Mac mini._ssh._tcp.local")),
      record("_gora._tcp.local", 12, name("Office._gora._tcp.local")),
      record("Mac mini._ssh._tcp.local", 33, srv),
      record("Office._gora._tcp.local", 33, Buffer.concat([Buffer.from([0, 0, 0, 0, 0x00, 0x16]), name("office.local")])),
      record("macmini.local", 1, Buffer.from([192, 168, 1, 50])),
      record("office.local", 1, Buffer.from([192, 168, 1, 60])),
    ])
    const hosts = collectHosts(parseMdnsResponse(packet))
    expect(hosts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ host: "192.168.1.50", port: 22, service: "ssh", name: "Mac mini" }),
        expect.objectContaining({ host: "192.168.1.60", service: "gora" }),
      ]),
    )
  })

  it("a machine that advertises both is listed once as Gora; garbage packets are ignored", () => {
    const srv = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x00, 0x16]), name("box.local")])
    const packet = response([
      record("_ssh._tcp.local", 12, name("box._ssh._tcp.local")),
      record("_gora._tcp.local", 12, name("box._gora._tcp.local")),
      record("box._ssh._tcp.local", 33, srv),
      record("box._gora._tcp.local", 33, srv),
      record("box.local", 1, Buffer.from([10, 0, 0, 5])),
    ])
    expect(collectHosts(parseMdnsResponse(packet)).map((h) => h.service)).toEqual(["gora"])
    expect(parseMdnsResponse(Buffer.from([1, 2, 3]))).toEqual([])
    expect(parseMdnsResponse(Buffer.alloc(40, 0xff))).toEqual([])
  })

  it("magic packet is 6 x 0xFF then the MAC sixteen times", () => {
    const packet = buildMagicPacket("aa:bb:cc:dd:ee:ff")
    expect(packet).toHaveLength(102)
    expect([...packet.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255])
    expect(packet.subarray(96).toString("hex")).toBe("aabbccddeeff")
    expect(() => buildMagicPacket("nope")).toThrow()
  })

  it("reads Tailscale state", async () => {
    expect(parseTailscaleStatus('{"BackendState":"Running"}')).toBe("running")
    expect(parseTailscaleStatus('{"BackendState":"NeedsLogin"}')).toBe("installed")
    expect(await detectLocalTailscale(async () => null)).toBe("absent")
    expect(await detectLocalTailscale(async (bin) => (bin === "tailscale" ? '{"BackendState":"Running"}' : null))).toBe("running")
  })
})

describe("gora-install.sh regressions found on a real VM", () => {
  const script = bundledAssets().script
  const section = (name: string) => script.slice(script.indexOf(`${name}() {`), script.indexOf("\n}\n", script.indexOf(`${name}() {`)))

  it("the firewall step opens every real sshd port, not only the one the desktop connected through, and never rate-limits", () => {
    const fw = section("step_firewall")
    expect(script).toMatch(/ssh_ports\(\) \{[\s\S]*sshd -T[\s\S]*ssh_port\n/)
    expect(fw).toContain("$(ssh_ports)")
    expect(fw).toContain('ufw allow "$p/tcp"')
    expect(fw).not.toMatch(/^\s*ufw limit/m)
  })

  it("rollback keeps an already active firewall, removes only its own rules and does not run userdel on a live tunnel", () => {
    const rb = section("cmd_rollback")
    expect(rb).toContain("created.ufw-was-active")
    expect(rb).toContain("pkill -KILL -u")
    expect(rb).toContain('--env-file "$ENV_FILE" down')
    expect(rb).toContain("docker image rm")
    expect(section("step_firewall")).toContain("! marked created.ufw")
  })

  it("the tunnel key has no way to open a listener on the server", () => {
    expect(section("step_tunnel")).toContain('permitopen="127.0.0.1:4820",permitlisten="127.0.0.1:1"')
  })
})
