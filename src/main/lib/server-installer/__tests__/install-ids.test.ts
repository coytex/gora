/**
 * The container must run as the image's own user (999:995), never as the host service user's uid.
 * Sources gora-install.sh without running main and drives resolve_ids with a fake docker.
 */
import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"

const SCRIPT = join(__dirname, "../../../../../deploy/installer/gora-install.sh")
const work = mkdtempSync(join(tmpdir(), "gora-ids-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

function ids(fakeDocker: string | null, imageRef = "img:test"): string {
  const bin = join(work, `bin-${Math.random().toString(36).slice(2)}`)
  spawnSync("mkdir", ["-p", bin])
  if (fakeDocker !== null) {
    writeFileSync(join(bin, "docker"), `#!/bin/bash\n${fakeDocker}\n`)
    chmodSync(join(bin, "docker"), 0o755)
  }
  const body = readFileSync(SCRIPT, "utf8").replace(/^main "\$@"$/m, "")
  const file = join(work, "install-nomain.sh")
  writeFileSync(file, body)
  // The fake docker is first on PATH; `have docker` is false when none is written.
  const out = spawnSync("bash", ["-c", `. "${file}"; resolve_ids; echo "$SVC_UID:$SVC_GID"`], {
    encoding: "utf8",
    env: { PATH: `${bin}:/usr/bin:/bin`, GORA_IMAGE_REF: imageRef, GORA_HOME_DIR: join(work, "home") },
  })
  return out.stdout.trim().split("\n").pop() ?? ""
}

const dockerWith = (u: string, g: string, inspectOk = 1) => `
if [ "$1" = image ]; then exit ${inspectOk ? 0 : 1}; fi
if [ "$1" = run ]; then case " $* " in *" -u "*) echo ${u};; *" -g "*) echo ${g};; esac; exit 0; fi
exit 0`

describe("gora-install.sh container ids", () => {
  it("defaults to 999:995 without docker or without the image", () => {
    expect(ids(null)).toBe("999:995")
    expect(ids(dockerWith("1234", "5678", 0))).toBe("999:995")
  })
  it("reads the ids from the image when it is present", () => {
    expect(ids(dockerWith("999", "995"))).toBe("999:995")
    expect(ids(dockerWith("1234", "5678"))).toBe("1234:5678")
  })
  it("ignores garbage and a root image", () => {
    expect(ids(dockerWith("", ""))).toBe("999:995")
    expect(ids(dockerWith("abc", "def"))).toBe("999:995")
    expect(ids(dockerWith("0", "0"))).toBe("999:995")
  })
  it("never takes the ids from the host service user", () => {
    const src = readFileSync(SCRIPT, "utf8")
    expect(src).not.toMatch(/id -u "\$SERVICE_USER"/)
    expect(src).toMatch(/echo "GORA_UID=\$SVC_UID"; echo "GORA_GID=\$SVC_GID"/)
    // compose alone (the retry button) repairs ids and ownership
    const compose = src.slice(src.indexOf("step_compose() {"), src.indexOf("step_firewall() {"))
    expect(compose).toContain("resolve_ids")
    expect(compose).toContain("fix_ownership")
  })
})
