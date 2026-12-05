/**
 * The default agent tools. Everything an installer runs comes from here:
 * sources are pinned to a commit and a PyPI version, and only the hosts in
 * the allow-lists below are ever contacted.
 */
import { AgentToolError, type AgentToolSpec } from "./types"

export const ALLOWED_GIT_REPOS: readonly string[] = ["https://github.com/HKUDS/CLI-Anything"]
/** The only package index a managed pip talks to. */
export const PYPI_INDEX_URL = "https://pypi.org/simple"

const CLI_ANYTHING_COMMIT = "34f519533bc175d2fe287ab8316b0dd99bb9cc43"

const CLI_ANYTHING_GUIDE =
  // i18n-ignore: instruction for the model
  "Для работы с программами (GIMP, LibreOffice, Blender и др.) есть cli-hub: `cli-hub search …`, `cli-hub install …`, `cli-hub launch …`; новый CLI для программы — навык cli-anything. На Mac cli-hub запускается через терминал Mac."

/** CLI-Anything (HKUDS, Apache-2.0): cli-hub installs ready-made agent CLIs for real apps; the cli-anything skill builds a new one. */
export const CLI_ANYTHING: AgentToolSpec = {
  id: "cli-anything",
  name: "CLI-Anything",
  description:
    "cli-hub: a package manager for ready-made agent CLIs of real apps (GIMP, LibreOffice, Blender, …), and the cli-anything skill that builds a CLI harness for any software.",
  homepage: "https://github.com/HKUDS/CLI-Anything",
  python: { min: [3, 10] },
  pypi: { packages: [{ name: "cli-anything-hub", version: "0.4.1" }], binaries: ["cli-hub"] },
  git: { repo: "https://github.com/HKUDS/CLI-Anything", commit: CLI_ANYTHING_COMMIT },
  skills: [
    { name: "cli-hub-meta-skill", copy: [{ from: "cli-hub-meta-skill/SKILL.md", to: "SKILL.md" }] },
    {
      // The Codex skill is the self-contained SKILL.md form of the generator: the plugin's methodology is vendored
      // into it exactly as the repository's own codex-skill/scripts/install.sh does.
      name: "cli-anything",
      copy: [
        { from: "codex-skill/SKILL.md", to: "SKILL.md" },
        { from: "codex-skill/agents/openai.yaml", to: "agents/openai.yaml" },
        { from: "cli-anything-plugin/HARNESS.md", to: "references/HARNESS.md" },
        { from: "cli-anything-plugin/commands", to: "references/commands", ext: ".md" },
        { from: "cli-anything-plugin/guides", to: "references/guides", ext: ".md" },
        { from: "docs/PREVIEW_PROTOCOL.md", to: "references/docs/PREVIEW_PROTOCOL.md" },
        { from: "cli-anything-plugin/repl_skin.py", to: "scripts/repl_skin.py" },
        { from: "cli-anything-plugin/preview_bundle.py", to: "scripts/preview_bundle.py" },
        { from: "cli-anything-plugin/skill_generator.py", to: "scripts/skill_generator.py" },
        { from: "cli-anything-plugin/templates", to: "scripts/templates" },
      ],
    },
  ],
  targets: ["server", "mac"],
  guide: CLI_ANYTHING_GUIDE,
}

export const AGENT_TOOLS: readonly AgentToolSpec[] = [CLI_ANYTHING]

export function findAgentTool(id: string): AgentToolSpec | undefined {
  return AGENT_TOOLS.find((tool) => tool.id === id)
}

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const SAFE_VERSION = /^\d+(\.\d+){1,3}$/
const SAFE_RELATIVE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/

function unsafeRelative(path: string): boolean {
  return !SAFE_RELATIVE.test(path) || path.split("/").some((part) => part === ".." || part === "." || part === "")
}

/** Refuse a spec whose sources are not pinned or not on the allow-lists. Run before every install. */
export function assertSpecSafe(spec: AgentToolSpec): void {
  const fail = (why: string): never => {
    throw new AgentToolError("unavailable", `${spec.id}: ${why}`)
  }
  if (!SAFE_NAME.test(spec.id)) fail("bad id")
  if (spec.pypi.packages.length === 0) fail("no packages")
  for (const pkg of spec.pypi.packages) {
    if (!SAFE_NAME.test(pkg.name) || !SAFE_VERSION.test(pkg.version)) fail(`package ${pkg.name} is not pinned`)
  }
  for (const binary of spec.pypi.binaries) if (!SAFE_NAME.test(binary)) fail(`bad binary ${binary}`)
  if (spec.git) {
    if (!ALLOWED_GIT_REPOS.includes(spec.git.repo)) fail(`repository ${spec.git.repo} is not allowed`)
    if (!/^[0-9a-f]{40}$/.test(spec.git.commit)) fail("the commit is not pinned")
  }
  if (spec.skills?.length && !spec.git) fail("skills need a pinned checkout")
  for (const skill of spec.skills ?? []) {
    if (!SAFE_NAME.test(skill.name)) fail(`bad skill name ${skill.name}`)
    for (const rule of skill.copy) {
      if (unsafeRelative(rule.from) || unsafeRelative(rule.to)) fail(`bad path in ${skill.name}`)
      if (rule.ext !== undefined && !/^\.[a-z0-9]{1,8}$/.test(rule.ext)) fail("bad extension")
    }
  }
}
