/**
 * Installing a skill from a link with an injected git remote whose repository
 * is a fixture folder (no git, no network), and once with real git against a
 * local repository (no network either). Every folder is temporary; HOME points
 * at a temporary folder too, so a missed injection cannot reach the real ~/.claude.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest"
import {
  DownloadLimitError,
  gitRemote,
  installSkillFromSource,
  listSharedSkills,
  parseSkillSource,
  readSkillFrontmatter,
  removeSkill,
  sanitizeSkillName,
  type RemoteRef,
  type RepoFile,
} from "../install-skill"

let root: string
let tmpRoot: string
let skillsDir: string
let ensureLayout: Mock<() => Promise<unknown>>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gora-install-skill-"))
  vi.stubEnv("HOME", join(root, "home"))
  tmpRoot = join(root, "tmp")
  mkdirSync(tmpRoot)
  skillsDir = join(root, "home", ".claude", "skills")
  ensureLayout = vi.fn<() => Promise<unknown>>(async () => undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function skillMd(name: string, description = `Навык ${name}`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`
}

/** Write files (relative path → content) under `dir`. */
function write(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), content)
  }
}

const COMMIT = "c0ffee1c0ffee1c0ffee1c0ffee1c0ffee1c0ffe"
const REFS: RemoteRef[] = [
  { name: "refs/heads/main", commit: COMMIT },
  { name: "refs/heads/dev", commit: "d".repeat(40) },
]

/** Every file under `dir` (not .git, as in a git tree) with its git mode. */
function treeOf(dir: string, prefix = ""): RepoFile[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.name === ".git") return []
    if (entry.isDirectory()) return treeOf(dir, path)
    if (entry.isSymbolicLink()) return [{ path, mode: "120000" }]
    return [{ path, mode: lstatSync(join(dir, path)).mode & 0o111 ? "100755" : "100644" }]
  })
}

/**
 * Installer dependencies whose remote repository is a folder built with
 * `build`; `downloads` records what each checkout asked for.
 */
function deps(build: (dest: string) => void, refs: RemoteRef[] = REFS) {
  const remote = mkdtempSync(join(root, "remote-"))
  build(remote)
  const downloads: string[][] = []
  const fetch = vi.fn(async ({ dir }: { url: string; ref?: string; dir: string; maxBytes: number }) => {
    mkdirSync(dir, { recursive: true })
    return {
      commit: COMMIT,
      files: treeOf(remote),
      checkout: async (paths: string[], maxBytes: number) => {
        downloads.push(paths)
        let bytes = 0
        for (const path of paths) {
          const from = join(remote, path)
          bytes += lstatSync(from).size
          if (bytes > maxBytes) throw new DownloadLimitError()
          mkdirSync(dirname(join(dir, path)), { recursive: true })
          if (lstatSync(from).isSymbolicLink()) {
            symlinkSync(readlinkSync(from), join(dir, path))
          } else {
            copyFileSync(from, join(dir, path))
            chmodSync(join(dir, path), lstatSync(from).mode)
          }
        }
      },
    }
  })
  const git = { refs: vi.fn(async () => refs), fetch }
  return { git, downloads, now: () => new Date("2026-11-03T10:00:00.000Z"), tmpRoot, skillsDir, ensureLayout }
}

function sourceRecord(skill: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(skillsDir, skill, ".gora-source.json"), "utf8"))
}

describe("parseSkillSource", () => {
  const repo = { repo: "o/r", cloneUrl: "https://github.com/o/r.git", at: [] }

  it("reads repository, folder, SKILL.md and raw links and owner/repo", () => {
    expect(parseSkillSource("https://github.com/o/r")).toEqual(repo)
    expect(parseSkillSource(" https://github.com/o/r.git/ ")).toEqual(repo)
    expect(parseSkillSource("https://github.com/o/r?tab=readme-ov-file#readme")).toEqual(repo)
    expect(parseSkillSource("https://user:ghp_secret@github.com/o/r")).toEqual(repo)
    expect(parseSkillSource("github.com/o/r")).toEqual(repo)
    expect(parseSkillSource("o/r")).toEqual(repo)
    expect(parseSkillSource("https://github.com/o/r/tree/main/skills/pdf")).toEqual({ ...repo, at: ["main", "skills", "pdf"] })
    expect(parseSkillSource("https://github.com/o/r/tree/v1.2")).toEqual({ ...repo, at: ["v1.2"] })
    expect(parseSkillSource("https://github.com/o/r/tree/feature/x/skills")).toEqual({ ...repo, at: ["feature", "x", "skills"] })
    expect(parseSkillSource("https://github.com/o/r/blob/main/skills/pdf/SKILL.md")).toEqual({ ...repo, at: ["main", "skills", "pdf"] })
    expect(parseSkillSource("https://raw.githubusercontent.com/o/r/main/skills/pdf/SKILL.md")).toEqual({
      ...repo,
      at: ["main", "skills", "pdf"],
    })
    expect(parseSkillSource("https://raw.githubusercontent.com/o/r/refs/heads/dev/SKILL.md")).toEqual({ ...repo, at: ["dev"] })
  })

  it("refuses everything else with a Russian message", () => {
    for (const link of [
      "",
      "просто текст",
      "https://gitlab.com/o/r",
      "ftp://github.com/o/r",
      "https://github.com/o",
      "https://github.com/-o/r",
      "https://github.com/o/r/issues",
      "https://github.com/o/r/tree/-x/skills",
      "https://github.com/o/r/tree/main/..%2F..%2Fetc",
      "https://raw.githubusercontent.com/o/r",
    ]) {
      expect(() => parseSkillSource(link), link).toThrow(/^Ссылка не поддерживается/)
    }
    expect(() => parseSkillSource("https://github.com/o/r/blob/main/README.md")).toThrow(/ведёт не на SKILL\.md/)
    // A token in a refused link is not repeated back.
    expect(() => parseSkillSource("https://user:ghp_secret@gitlab.com/o/r?token=t2")).toThrow("«https://gitlab.com/o/r»")
  })
})

describe("readSkillFrontmatter and sanitizeSkillName", () => {
  it("reads plain YAML only, never JavaScript frontmatter", () => {
    expect(readSkillFrontmatter("﻿---\r\nname: a\r\ndescription: b\r\n---\r\n")).toEqual({ name: "a", description: "b" })
    expect(readSkillFrontmatter("# no frontmatter")).toBeNull()
    const marker = globalThis as { goraSkillEval?: string }
    expect(readSkillFrontmatter("---js\n{ name: (globalThis.goraSkillEval = 'ran', 'js'), description: 'x' }\n---\n")).toBeNull()
    expect(marker.goraSkillEval).toBeUndefined()
  })

  it("keeps lowercase latin letters, digits and single dashes, at most 64", () => {
    expect(sanitizeSkillName("  --My Cool_Skill!--  ")).toBe("my-cool-skill")
    expect(sanitizeSkillName(`${"a".repeat(63)}-${"b".repeat(10)}`)).toBe("a".repeat(63))
    expect(sanitizeSkillName("Навык")).toBe("")
  })
})

describe("installSkillFromSource", () => {
  it("installs the one skill of a repository without .git, records the source and lists the scripts", async () => {
    const d = deps((dest) => {
      write(dest, {
        ".git/HEAD": "ref: refs/heads/main\n",
        "SKILL.md": skillMd("pdf-tools", "Работа с PDF"),
        "reference.md": "# reference",
        "scripts/extract.py": "print(1)",
        "bin/run": "#!/bin/sh\necho run\n",
      })
      chmodSync(join(dest, "bin", "run"), 0o755)
    })

    const result = await installSkillFromSource({ url: "https://github.com/o/pdf" }, d)

    const dest = join(skillsDir, "pdf-tools")
    expect(result).toEqual({
      status: "installed",
      name: "pdf-tools",
      description: "Работа с PDF",
      path: dest,
      files: 4,
      scripts: ["bin/run", "scripts/extract.py"],
    })
    expect(d.git.fetch).toHaveBeenCalledWith({
      url: "https://github.com/o/pdf.git",
      ref: undefined,
      dir: expect.stringContaining(tmpRoot),
      maxBytes: 64 * 1024 * 1024,
    })
    expect(d.git.refs).not.toHaveBeenCalled()
    expect(readdirSync(dest).sort()).toEqual([".gora-source.json", "SKILL.md", "bin", "reference.md", "scripts"])
    expect(lstatSync(join(dest, "bin", "run")).mode & 0o111).not.toBe(0)
    expect(sourceRecord("pdf-tools")).toEqual({
      source: "https://github.com/o/pdf",
      repo: "o/pdf",
      ref: null,
      path: "",
      commit: COMMIT,
      installedAt: "2026-11-03T10:00:00.000Z",
    })
    expect(ensureLayout).toHaveBeenCalled()
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("lists the skills of a repository with several and installs one only when it is named", async () => {
    const build = (dest: string) =>
      write(dest, {
        "README.md": "# skills",
        "skills/beta/SKILL.md": skillMd("beta"),
        "skills/alpha/SKILL.md": skillMd("alpha"),
        "skills/alpha/templates/SKILL.md": skillMd("alpha-template"), // part of alpha
        ".claude/skills/gamma/SKILL.md": skillMd("gamma"),
        ".git/x/SKILL.md": skillMd("in-git"),
        "node_modules/dep/SKILL.md": skillMd("dep"),
        "x/1/2/3/SKILL.md": skillMd("four-deep"),
        "y/1/2/3/4/SKILL.md": skillMd("five-deep"),
      })

    expect(await installSkillFromSource({ url: "o/r" }, deps(build))).toEqual({
      status: "choose",
      candidates: [
        { name: "gamma", description: "Навык gamma", path: ".claude/skills/gamma" },
        { name: "alpha", description: "Навык alpha", path: "skills/alpha" },
        { name: "beta", description: "Навык beta", path: "skills/beta" },
        { name: "four-deep", description: "Навык four-deep", path: "x/1/2/3" },
      ],
    })
    expect(existsSync(skillsDir)).toBe(false)

    const d = deps(build)
    const picked = await installSkillFromSource({ url: "o/r", name: "Beta" }, d)
    expect(picked).toMatchObject({ status: "installed", name: "beta", path: join(skillsDir, "beta"), files: 1, scripts: [] })
    expect(readdirSync(skillsDir)).toEqual(["beta"])
    expect(sourceRecord("beta")).toMatchObject({
      source: "https://github.com/o/r/tree/HEAD/skills/beta",
      repo: "o/r",
      ref: null,
      path: "skills/beta",
    })
    // First the SKILL.md files of the candidates, then only the chosen folder.
    expect(d.downloads).toEqual([
      [".claude/skills/gamma/SKILL.md", "skills/alpha/SKILL.md", "skills/beta/SKILL.md", "x/1/2/3/SKILL.md"],
      ["skills/beta/SKILL.md"],
    ])

    await expect(installSkillFromSource({ url: "o/r", name: "delta" }, deps(build))).rejects.toThrow(
      "В o/r нет навыка «delta». Есть: gamma, alpha, beta, four-deep.",
    )
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("searches only the folder of a tree link, cloned at its branch", async () => {
    const build = (dest: string) => write(dest, { "skills/alpha/SKILL.md": skillMd("alpha"), "skills/beta/SKILL.md": skillMd("beta") })
    const d = deps(build)

    expect(await installSkillFromSource({ url: "https://github.com/o/r/tree/dev/skills/beta" }, d)).toMatchObject({
      status: "installed",
      name: "beta",
    })
    expect(d.git.fetch).toHaveBeenCalledWith(expect.objectContaining({ url: "https://github.com/o/r.git", ref: "refs/heads/dev" }))
    expect(sourceRecord("beta")).toMatchObject({ source: "https://github.com/o/r/tree/dev/skills/beta", ref: "dev", path: "skills/beta" })

    await expect(installSkillFromSource({ url: "https://github.com/o/r/tree/dev/skills/zeta" }, deps(build))).rejects.toThrow(
      "В репозитории o/r нет папки skills/zeta.",
    )
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("splits a ref with slashes by the repository's own branches and tags, and takes commit hashes", async () => {
    const build = (dest: string) =>
      write(dest, { "skills/beta/SKILL.md": skillMd("beta"), "x/skills/beta/SKILL.md": skillMd("beta-in-x") })
    const refs = [...REFS, { name: "refs/heads/feature", commit: "e".repeat(40) }, { name: "refs/heads/feature/x", commit: "f".repeat(40) }]
    const branch = deps(build, refs)
    expect(await installSkillFromSource({ url: "https://github.com/o/r/tree/feature/x/skills/beta" }, branch)).toMatchObject({
      status: "installed",
      name: "beta",
    })
    expect(branch.git.fetch).toHaveBeenCalledWith(expect.objectContaining({ ref: "refs/heads/feature/x" }))
    expect(sourceRecord("beta")).toMatchObject({ source: "https://github.com/o/r/tree/feature/x/skills/beta", ref: "feature/x", path: "skills/beta" })
    rmSync(skillsDir, { recursive: true })

    const full = deps(build)
    await installSkillFromSource({ url: `https://github.com/o/r/blob/${"A".repeat(40)}/skills/beta/SKILL.md` }, full)
    expect(full.git.refs).not.toHaveBeenCalled()
    expect(full.git.fetch).toHaveBeenCalledWith(expect.objectContaining({ ref: "a".repeat(40) }))
    expect(sourceRecord("beta")).toMatchObject({ ref: "a".repeat(40), path: "skills/beta" })
    rmSync(skillsDir, { recursive: true })

    const short = deps(build)
    await installSkillFromSource({ url: "https://github.com/o/r/tree/c0ffee1c/skills/beta" }, short)
    expect(short.git.fetch).toHaveBeenCalledWith(expect.objectContaining({ ref: COMMIT }))

    await expect(installSkillFromSource({ url: "https://github.com/o/r/tree/abcdef12/skills" }, deps(build))).rejects.toThrow(
      "В o/r не нашли коммит abcdef12: дайте ссылку с полным хешем коммита (40 знаков).",
    )
    await expect(installSkillFromSource({ url: "https://github.com/o/r/tree/nope/skills" }, deps(build))).rejects.toThrow(
      "В репозитории o/r нет ветки или тега «nope».",
    )
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("records a plain GitHub link: no login, token or query of the typed one", async () => {
    const d = deps((dest) => write(dest, { "skills/pdf/SKILL.md": skillMd("pdf") }))
    await installSkillFromSource({ url: "https://user:ghp_secret@github.com/o/r/tree/main/skills/pdf?token=t2#x" }, d)

    const record = readFileSync(join(skillsDir, "pdf", ".gora-source.json"), "utf8")
    expect(record).not.toMatch(/ghp_secret|token|user/)
    expect(JSON.parse(record)).toMatchObject({ source: "https://github.com/o/r/tree/main/skills/pdf", repo: "o/r", ref: "main", path: "skills/pdf" })
    expect((await listSharedSkills({ skillsDir }))[0].source).toBe("https://github.com/o/r/tree/main/skills/pdf")

    // A record written by an older version keeps its typed link; the list shows it without the token.
    writeFileSync(join(skillsDir, "pdf", ".gora-source.json"), JSON.stringify({ source: "https://u:ghp_old@github.com/o/r?x=1" }))
    expect((await listSharedSkills({ skillsDir }))[0].source).toBe("https://github.com/o/r")
  })

  it("refuses a missing or invalid SKILL.md and leaves nothing behind", async () => {
    const attempt = (url: string, files: Record<string, string>) => installSkillFromSource({ url }, deps((dest) => write(dest, files)))

    await expect(attempt("o/empty", { "README.md": "# nothing" })).rejects.toThrow("В o/empty нет SKILL.md")
    await expect(attempt("o/bare", { "SKILL.md": "# no frontmatter" })).rejects.toThrow(
      "В o/bare/SKILL.md нет заголовка YAML с name и description.",
    )
    await expect(attempt("o/nodesc", { "skills/x/SKILL.md": "---\nname: x\n---\n" })).rejects.toThrow(
      "В o/nodesc/skills/x/SKILL.md нет заголовка YAML с name и description.",
    )
    await expect(attempt("o/cyr", { "SKILL.md": skillMd("Навык") })).rejects.toThrow(
      "Имя навыка «Навык» в o/cyr/SKILL.md должно содержать латинские буквы или цифры.",
    )
    await expect(attempt("o/long", { "SKILL.md": skillMd("a".repeat(65)) })).rejects.toThrow(
      "Имя навыка в o/long/SKILL.md длиннее 64 знаков.",
    )
    await expect(attempt("o/wordy", { "SKILL.md": skillMd("wordy", "x".repeat(1025)) })).rejects.toThrow(
      "Описание навыка в o/wordy/SKILL.md длиннее 1024 знаков.",
    )
    await expect(attempt("o/js", { "SKILL.md": "---js\n{ name: 'js', description: 'x' }\n---\n" })).rejects.toThrow(
      "В o/js/SKILL.md нет заголовка YAML с name и description.",
    )
    // At the limits it installs.
    await expect(attempt("o/edge", { "SKILL.md": skillMd("a".repeat(64), "x".repeat(1024)) })).resolves.toMatchObject({
      status: "installed",
      name: "a".repeat(64),
    })
    rmSync(skillsDir, { recursive: true })
    expect(existsSync(skillsDir)).toBe(false)
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("installs under the sanitized name", async () => {
    const result = await installSkillFromSource({ url: "o/cool" }, deps((dest) => write(dest, { "SKILL.md": skillMd("My Cool_Skill!") })))
    expect(result).toMatchObject({ status: "installed", name: "my-cool-skill", path: join(skillsDir, "my-cool-skill") })
    expect(readdirSync(skillsDir)).toEqual(["my-cool-skill"])
  })

  it("keeps an installed skill unless replace is asked", async () => {
    const version = (v: string) => deps((dest) => write(dest, { "SKILL.md": skillMd("notes", v), [`${v}.md`]: v }))
    const dest = join(skillsDir, "notes")
    await installSkillFromSource({ url: "o/notes" }, version("v1"))

    expect(await installSkillFromSource({ url: "o/notes" }, version("v2"))).toEqual({ status: "exists", name: "notes", path: dest })
    expect(readdirSync(dest).sort()).toEqual([".gora-source.json", "SKILL.md", "v1.md"])

    expect(await installSkillFromSource({ url: "o/notes", replace: true }, version("v2"))).toMatchObject({
      status: "installed",
      description: "v2",
    })
    expect(readdirSync(dest).sort()).toEqual([".gora-source.json", "SKILL.md", "v2.md"])
    expect(readdirSync(skillsDir)).toEqual(["notes"]) // no temporary or replaced folder is left
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("does not download a skill that is installed, checking only after the layout is ensured", async () => {
    // The layout links a missing ~/.claude/skills to the shared folder, which already holds the skill.
    const shared = join(root, "home", ".agents", "skills")
    write(shared, { "notes/SKILL.md": skillMd("notes", "shared") })
    ensureLayout.mockImplementation(async () => {
      if (!existsSync(skillsDir)) {
        mkdirSync(dirname(skillsDir), { recursive: true })
        symlinkSync(shared, skillsDir)
      }
    })
    const d = deps((dest) => write(dest, { "SKILL.md": skillMd("notes", "new"), "big.md": "x" }))

    expect(await installSkillFromSource({ url: "o/notes" }, d)).toEqual({ status: "exists", name: "notes", path: join(skillsDir, "notes") })
    expect(d.downloads).toEqual([["SKILL.md"]])
    expect(readFileSync(join(shared, "notes", "SKILL.md"), "utf8")).toContain("shared")
  })

  it("leaves the installed skill as it was when a replacement fails", async () => {
    const dest = join(skillsDir, "notes")
    await installSkillFromSource({ url: "o/notes" }, deps((d) => write(d, { "SKILL.md": skillMd("notes", "v1"), "v1.md": "v1" })))

    const broken = {
      ...deps((d) => write(d, { "SKILL.md": skillMd("notes", "v2"), "v2.md": "v2" })),
      now: () => {
        throw new Error("часы сломались")
      },
    }
    await expect(installSkillFromSource({ url: "o/notes", replace: true }, broken)).rejects.toThrow(
      `Не удалось записать навык notes в ${skillsDir}: часы сломались`,
    )
    expect(readdirSync(skillsDir)).toEqual(["notes"])
    expect(readdirSync(dest).sort()).toEqual([".gora-source.json", "SKILL.md", "v1.md"])
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("enforces the file and size limits before downloading the skill", async () => {
    const many = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`files/${i}.txt`, "x"]))
    const crowded = deps((dest) => write(dest, { "SKILL.md": skillMd("many"), ...many }))
    await expect(installSkillFromSource({ url: "o/many" }, crowded)).rejects.toThrow("В навыке many больше 1000 файлов.")
    expect(crowded.downloads).toEqual([["SKILL.md"]])

    const big = deps((dest) => {
      write(dest, { "SKILL.md": skillMd("big"), "data.bin": "" })
      truncateSync(join(dest, "data.bin"), 25 * 1024 * 1024) // sparse; with SKILL.md over the limit
    })
    await expect(installSkillFromSource({ url: "o/big" }, big)).rejects.toThrow("Навык big больше 25 МБ.")
    expect(existsSync(skillsDir)).toBe(false)

    // A big file elsewhere in the repository is never downloaded.
    const elsewhere = deps((dest) => {
      write(dest, { "skills/small/SKILL.md": skillMd("small"), "assets/huge.bin": "" })
      truncateSync(join(dest, "assets", "huge.bin"), 100 * 1024 * 1024)
    })
    expect(await installSkillFromSource({ url: "o/r" }, elsewhere)).toMatchObject({ status: "installed", name: "small" })
    expect(elsewhere.downloads.flat()).not.toContain("assets/huge.bin")

    const tree = { ...deps(() => {}), git: { refs: vi.fn(async () => REFS), fetch: vi.fn(async () => Promise.reject(new DownloadLimitError())) } }
    await expect(installSkillFromSource({ url: "o/monorepo" }, tree)).rejects.toThrow(
      "Репозиторий o/monorepo слишком большой: даже без содержимого файлов он больше 64 МБ.",
    )
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("copies links to the skill's own files and refuses any other link", async () => {
    const linked = (target: string) =>
      deps((dest) => {
        write(dest, { "skills/link/SKILL.md": skillMd("link"), "skills/link/docs/a.md": "a", "skills/outside.txt": "out" })
        symlinkSync(target, join(dest, "skills", "link", "entry.md"))
      })
    for (const target of ["/etc/hostname", "../outside.txt", "docs/../../outside.txt", "docs", "missing.md"]) {
      await expect(installSkillFromSource({ url: "o/r" }, linked(target)), target).rejects.toThrow(
        "В навыке link есть ссылка entry.md, которая ведёт не на файл внутри его папки.",
      )
    }
    expect(existsSync(skillsDir)).toBe(false)

    expect(await installSkillFromSource({ url: "o/r" }, linked("docs/a.md"))).toMatchObject({ status: "installed", files: 3 })
    expect(readlinkSync(join(skillsDir, "link", "entry.md"))).toBe("docs/a.md")
    expect(readFileSync(join(skillsDir, "link", "entry.md"), "utf8")).toBe("a")
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("explains a failed download in Russian and removes the temporary folder", async () => {
    const failing = (stderr: string) =>
      vi.fn(async () => {
        throw Object.assign(new Error("Command failed: git fetch"), { code: 128, stderr })
      })
    const notFound = "remote: Repository not found.\nfatal: repository 'https://github.com/o/private.git/' not found\n"

    await expect(
      installSkillFromSource({ url: "https://github.com/o/private" }, { ...deps(() => {}), git: { refs: vi.fn(), fetch: failing(notFound) } }),
    ).rejects.toThrow("Не удалось скачать o/private: репозиторий не найден или закрыт")
    await expect(
      installSkillFromSource({ url: "https://github.com/o/private/tree/main" }, { ...deps(() => {}), git: { refs: failing(notFound), fetch: vi.fn() } }),
    ).rejects.toThrow("Не удалось скачать o/private: репозиторий не найден или закрыт")
    await expect(
      installSkillFromSource(
        { url: `https://github.com/o/r/tree/${"b".repeat(40)}` },
        { ...deps(() => {}), git: { refs: vi.fn(), fetch: failing(`fatal: couldn't find remote ref ${"b".repeat(40)}\n`) } },
      ),
    ).rejects.toThrow(`Не удалось скачать o/r (${"b".repeat(40)}): нет такой ветки или тега`)
    expect(readdirSync(tmpRoot)).toEqual([])
  })

  it("refuses an unsupported link before downloading", async () => {
    const d = deps(() => {})
    await expect(installSkillFromSource({ url: "https://gitlab.com/o/r" }, d)).rejects.toThrow(/^Ссылка не поддерживается/)
    expect(d.git.refs).not.toHaveBeenCalled()
    expect(d.git.fetch).not.toHaveBeenCalled()
    expect(readdirSync(tmpRoot)).toEqual([])
  })
})

describe("listSharedSkills and removeSkill", () => {
  it("lists the skills folder by folder name with descriptions and sources", async () => {
    await installSkillFromSource({ url: "https://github.com/o/pdf" }, deps((dest) => write(dest, { "SKILL.md": skillMd("pdf", "PDF") })))
    write(skillsDir, { "notes/SKILL.md": skillMd("notes", "Заметки"), "drafts/idea.md": "no SKILL.md", ".hidden/SKILL.md": skillMd("hidden") })

    expect(await listSharedSkills({ skillsDir })).toEqual([
      { name: "notes", description: "Заметки", path: join(skillsDir, "notes"), source: null },
      { name: "pdf", description: "PDF", path: join(skillsDir, "pdf"), source: "https://github.com/o/pdf" },
    ])
    expect(await listSharedSkills({ skillsDir: join(root, "nowhere") })).toEqual([])
  })

  it("removes a skill folder, or only the link of a linked one, and refuses names outside the folder", async () => {
    write(skillsDir, { "notes/SKILL.md": skillMd("notes") })
    write(join(root, "elsewhere"), { "linked/SKILL.md": skillMd("linked") })
    symlinkSync(join(root, "elsewhere", "linked"), join(skillsDir, "linked"))

    expect(await removeSkill("notes", { skillsDir, ensureLayout })).toEqual({ name: "notes", path: join(skillsDir, "notes") })
    expect(await removeSkill(" linked ", { skillsDir, ensureLayout })).toEqual({ name: "linked", path: join(skillsDir, "linked") })
    expect(readdirSync(skillsDir)).toEqual([])
    expect(existsSync(join(root, "elsewhere", "linked", "SKILL.md"))).toBe(true)
    expect(ensureLayout).toHaveBeenCalledTimes(2)

    for (const name of ["", "..", "../home", ".git", "a/b", "a\\b"]) {
      await expect(removeSkill(name, { skillsDir, ensureLayout }), name).rejects.toThrow(/^Некорректное имя навыка/)
    }
    await expect(removeSkill("ghost", { skillsDir, ensureLayout })).rejects.toThrow("Навык «ghost» не найден.")
  })
})

const hasGit = spawnSync("git", ["--version"]).status === 0

describe.skipIf(!hasGit)("installing with git from a local repository", () => {
  /** git with an identity, so that commits work on the temporary HOME. */
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Gora", "-c", "user.email=gora@example.invalid", ...args], { cwd, encoding: "utf8" }).trim()

  /** A bare repository served like GitHub (partial fetches, objects by hash) with two skills, one with a 3 MB file. */
  function bareRepository(): { url: string; head: string } {
    const work = join(root, "work")
    write(work, { "skills/alpha/SKILL.md": skillMd("alpha"), "skills/alpha/run.sh": "echo run\n", "skills/beta/SKILL.md": skillMd("beta") })
    writeFileSync(join(work, "skills", "beta", "big.bin"), randomBytes(3 * 1024 * 1024))
    chmodSync(join(work, "skills", "alpha", "run.sh"), 0o755)
    symlinkSync("SKILL.md", join(work, "skills", "alpha", "link.md"))
    git(root, "init", "-q", "-b", "main", work)
    git(work, "add", "-A")
    git(work, "commit", "-qm", "skills")
    git(work, "branch", "feature/x")
    git(work, "tag", "-a", "v1", "-m", "v1")
    const bare = join(root, "r.git")
    git(root, "clone", "-q", "--bare", work, bare)
    git(bare, "config", "uploadpack.allowFilter", "true")
    git(bare, "config", "uploadpack.allowAnySHA1InWant", "true")
    return { url: `file://${bare}`, head: git(work, "rev-parse", "HEAD") }
  }

  function objectBytes(dir: string): number {
    return readdirSync(dir, { withFileTypes: true }).reduce(
      (sum, entry) => sum + (entry.isDirectory() ? objectBytes(join(dir, entry.name)) : lstatSync(join(dir, entry.name)).size),
      0,
    )
  }

  it("lists refs, fetches the commit without file contents and only the asked files, under the limit", async () => {
    const { url, head } = bareRepository()

    expect(await gitRemote.refs(url)).toEqual(
      expect.arrayContaining([
        { name: "refs/heads/main", commit: head },
        { name: "refs/heads/feature/x", commit: head },
        { name: "refs/tags/v1", commit: head },
      ]),
    )

    const dir = join(root, "checkout")
    const repo = await gitRemote.fetch({ url, ref: "refs/heads/feature/x", dir, maxBytes: 1024 * 1024 })
    expect(repo.commit).toBe(head)
    expect(repo.files.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: "skills/alpha/SKILL.md", mode: "100644" },
      { path: "skills/alpha/link.md", mode: "120000" },
      { path: "skills/alpha/run.sh", mode: "100755" },
      { path: "skills/beta/SKILL.md", mode: "100644" },
      { path: "skills/beta/big.bin", mode: "100644" },
    ])
    expect(objectBytes(join(dir, ".git", "objects"))).toBeLessThan(256 * 1024)

    await repo.checkout(["skills/alpha/SKILL.md", "skills/alpha/link.md", "skills/alpha/run.sh"], 1024 * 1024)
    expect(readdirSync(join(dir, "skills"))).toEqual(["alpha"])
    expect(readlinkSync(join(dir, "skills", "alpha", "link.md"))).toBe("SKILL.md")
    expect(lstatSync(join(dir, "skills", "alpha", "run.sh")).mode & 0o111).not.toBe(0)

    await expect(repo.checkout(["skills/beta/big.bin"], 1024 * 1024)).rejects.toBeInstanceOf(DownloadLimitError)
    expect(existsSync(join(dir, "skills", "beta", "big.bin"))).toBe(false)

    const byCommit = await gitRemote.fetch({ url, ref: head, dir: join(root, "by-commit"), maxBytes: 1024 * 1024 })
    expect(byCommit.commit).toBe(head)
    const byTag = await gitRemote.fetch({ url, ref: "refs/tags/v1", dir: join(root, "by-tag"), maxBytes: 1024 * 1024 })
    expect(byTag.commit).toBe(head)
  }, 30_000)

  it("installs from a link whose branch holds a slash", async () => {
    const { url, head } = bareRepository()
    // The GitHub address of o/r leads to the local repository.
    vi.stubEnv("GIT_CONFIG_COUNT", "1")
    vi.stubEnv("GIT_CONFIG_KEY_0", `url.${url}.insteadOf`)
    vi.stubEnv("GIT_CONFIG_VALUE_0", "https://github.com/o/r.git")

    const result = await installSkillFromSource(
      { url: "https://github.com/o/r/tree/feature/x/skills/alpha" },
      { now: () => new Date("2026-11-03T10:00:00.000Z"), tmpRoot, skillsDir, ensureLayout },
    )

    expect(result).toEqual({
      status: "installed",
      name: "alpha",
      description: "Навык alpha",
      path: join(skillsDir, "alpha"),
      files: 3,
      scripts: ["run.sh"],
    })
    expect(readdirSync(join(skillsDir, "alpha")).sort()).toEqual([".gora-source.json", "SKILL.md", "link.md", "run.sh"])
    expect(sourceRecord("alpha")).toMatchObject({ source: "https://github.com/o/r/tree/feature/x/skills/alpha", ref: "feature/x", commit: head })
    expect(readdirSync(tmpRoot)).toEqual([])
  }, 30_000)
})
