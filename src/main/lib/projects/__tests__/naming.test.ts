import { describe, expect, it } from "vitest"
import { cleanProjectName, parseGitAddress, projectFolderName, requireProjectFolderName } from "../naming"

describe("project names", () => {
  it("derives safe folder names from any name", () => {
    expect(projectFolderName("Сайт студии")).toBe("sayt-studii")
    expect(projectFolderName("Мой ёжик / v2")).toBe("moy-ezhik-v2")
    expect(projectFolderName("Café Déjà Vu")).toBe("cafe-deja-vu")
    expect(projectFolderName("  ..hidden  ")).toBe("hidden")
    expect(projectFolderName("../../etc/passwd")).toBe("etc-passwd")
    expect(projectFolderName("a".repeat(200))).toHaveLength(64)
    expect(projectFolderName("my_app.v1")).toBe("my_app.v1")
    expect(projectFolderName("🚀🚀")).toBeNull()
    expect(projectFolderName("..")).toBeNull()
    expect(() => requireProjectFolderName("🚀")).toThrow(/буквы или цифры/)
  })

  it("cleans display names and refuses empty or long ones in Russian", () => {
    expect(cleanProjectName("  Сайт \n студии ")).toBe("Сайт студии")
    expect(() => cleanProjectName("   ")).toThrow("Введите название проекта")
    expect(() => cleanProjectName("x".repeat(121))).toThrow(/длиннее/)
  })
})

describe("git addresses", () => {
  it("accepts https, ssh, scp form, host/owner/repo and GitHub shorthand", () => {
    expect(parseGitAddress("https://gitlab.com/group/sub/app.git")).toEqual({ url: "https://gitlab.com/group/sub/app.git", host: "gitlab.com", repoName: "app" })
    expect(parseGitAddress("ssh://git@git.example.org:2222/team/tool.git")).toMatchObject({ host: "git.example.org", repoName: "tool" })
    expect(parseGitAddress("git@github.com:owner/repo.git")).toMatchObject({ url: "git@github.com:owner/repo.git", host: "github.com", repoName: "repo" })
    expect(parseGitAddress("github.com/owner/repo")).toMatchObject({ url: "https://github.com/owner/repo", repoName: "repo" })
    expect(parseGitAddress("owner/repo.js")).toEqual({ url: "https://github.com/owner/repo.js.git", host: "github.com", repoName: "repo.js" })
  })

  it("refuses shell tricks, option injection, local paths, other transports and embedded secrets", () => {
    for (const bad of [
      "",
      "owner/repo\"; rm -rf ~; echo \"",
      "$(touch /tmp/pwned)/repo",
      "`id`/repo",
      "-uhttps://x",
      "--upload-pack=touch /tmp/x",
      "ext::sh -c touch% /tmp/x",
      "ext::foo",
      "file:///etc",
      "/srv/gora/profile",
      "../other",
      "c:repo",
      "https://user:token@github.com/o/r.git",
      "https://token@github.com/o/r.git",
      "git@-oProxyCommand=x:repo",
      "http://example.com/o/r.git",
      "https://github.com/",
      "a b/c",
    ]) {
      expect(() => parseGitAddress(bad), bad).toThrow()
    }
    expect(() => parseGitAddress("http://example.com/o/r.git")).toThrow(/https/)
    expect(() => parseGitAddress("https://u:p@example.com/o/r.git")).toThrow(/токен/)
  })
})
