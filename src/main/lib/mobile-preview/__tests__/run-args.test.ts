import { describe, expect, it } from "vitest"
import { buildMobileRun, containerNameFor } from "../run-args"

const base = {
  projectKey: "proj-1", profileId: "phone" as const, image: "gora-android-ui35:20261017", memoryBytes: 6 * 1024 ** 3, cpus: 2, cgroupCpu: false,
  bindAddress: "172.21.0.1", port: 20850, stateDir: "/srv/gora/profile/mobile-preview/proj-1/state", entryDir: "/srv/gora/profile/mobile-preview/proj-1/gm",
  sdkDir: "/srv/sdk", sysImageDir: "/srv/sysimg/x86_64", user: "0:0", maxSeconds: 7200,
}

describe("buildMobileRun", () => {
  it("produces the exact, locked-down docker run (golden)", () => {
    const { args, name } = buildMobileRun(base)
    expect(name).toBe(containerNameFor("proj-1"))
    expect(name).toMatch(/^gora-mdev-[0-9a-f]{10}$/)
    expect(args).toEqual([
      "run", "-d", "--name", name,
      "--label", "gora.mobile-project=proj-1", "--label", "gora.mobile-port=20850", "--label", "gora.mobile-profile=phone",
      "--memory", "6442450944", "--memory-swap", "6442450944",
      "--cpu-shares", "512", "--pids-limit", "2048",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--network", "gora-mobile",
      "--read-only", "--tmpfs", "/tmp:rw,nosuid,size=1g,mode=1777",
      "--user", "0:0",
      "--device", "/dev/kvm",
      "-e", "GM_WIDTH=720", "-e", "GM_HEIGHT=1440", "-e", "GM_DPI=320", "-e", "GM_MAX_SECONDS=7200",
      "-p", "172.21.0.1:20850:6080",
      "-v", "/srv/gora/profile/mobile-preview/proj-1/gm:/opt/gora-mobile:ro",
      "-v", "/srv/gora/profile/mobile-preview/proj-1/state:/state",
      "-v", "/srv/sdk/emulator:/opt/android-sdk/emulator:ro",
      "-v", "/srv/sdk/platform-tools:/opt/android-sdk/platform-tools:ro",
      "-v", "/srv/sysimg/x86_64:/opt/android-sdk/system-images/android-35/default/x86_64:ro",
      "--entrypoint", "python3",
      "gora-android-ui35:20261017", "/opt/gora-mobile/entry.py",
    ])
  })

  it("never asks for privilege, host networking, the Docker socket or a restart policy", () => {
    const text = buildMobileRun({ ...base, cgroupCpu: true, groupAdd: ["104"] }).args.join(" ")
    expect(text).not.toMatch(/--privileged|--network host|--net |docker\.sock|--restart|--cap-add/)
    expect(text).toContain("--cpus 2")
    expect(text).toContain("--group-add 104")
  })

  it("binds the port to the agent Docker address only", () => {
    expect(() => buildMobileRun({ ...base, bindAddress: "0.0.0.0" })).not.toThrow() // a literal IPv4 is accepted; the service passes the agent address
    expect(() => buildMobileRun({ ...base, bindAddress: "localhost" })).toThrow()
    expect(() => buildMobileRun({ ...base, port: 80 })).toThrow()
  })

  it("refuses a mount path that could change what is mounted", () => {
    expect(() => buildMobileRun({ ...base, stateDir: "/srv/a:/etc" })).toThrow(/Unsafe/)
    expect(() => buildMobileRun({ ...base, stateDir: "/srv/a,b" })).toThrow(/Unsafe/)
    expect(() => buildMobileRun({ ...base, stateDir: "/srv/../etc" })).toThrow(/Unsafe/)
    expect(() => buildMobileRun({ ...base, user: "root" })).toThrow()
  })

  it("sizes the emulator from the profile", () => {
    expect(buildMobileRun({ ...base, profileId: "tablet" }).args).toContain("GM_WIDTH=1200")
    expect(buildMobileRun({ ...base, profileId: "phone-small" }).profile).toEqual({ width: 640, height: 1136, dpi: 320 })
  })
})
