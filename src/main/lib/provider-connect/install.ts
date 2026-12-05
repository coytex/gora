import { customAcpTemplates } from "../../../shared/custom-acp"
import { tm } from "../i18n"
import { findCommandPath } from "./command-path"

/**
 * Install recipes for provider CLIs that Gora does not bundle. Each recipe is
 * a single shell line the user sees before running it in-app.
 */

export type InstallTarget = "kimi" | "cursor" | `template:${string}`

export interface InstallRecipe {
  id: string
  label: string
  /** Shell line shown to the user and executed in a login shell. */
  shell: string
  via: "brew" | "npm" | "script" | "uv"
}

export interface InstallTools {
  brew: boolean
  npm: boolean
  uv: boolean
  curl: boolean
  platform: NodeJS.Platform
}

export function detectInstallTools(envPath: string | undefined): InstallTools {
  return {
    brew: Boolean(findCommandPath("brew", envPath)),
    npm: Boolean(findCommandPath("npm", envPath)),
    uv: Boolean(findCommandPath("uv", envPath)),
    curl: Boolean(findCommandPath("curl", envPath)),
    platform: process.platform,
  }
}

function fromCommandLine(id: string, shell: string, tools: InstallTools): InstallRecipe | null {
  const line = shell.trim()
  if (/^npm\s+(?:install|i)\s+-g\s+\S+/.test(line)) {
    return tools.npm ? { id, label: "npm", shell: line, via: "npm" } : null
  }
  if (/^brew\s+install\s+\S+/.test(line)) {
    return tools.brew ? { id, label: "Homebrew", shell: line, via: "brew" } : null
  }
  if (/^uv\s+tool\s+install\s+\S+/.test(line)) {
    return tools.uv ? { id, label: "uv", shell: line, via: "uv" } : null
  }
  return null
}

export function getInstallRecipes(target: InstallTarget, tools: InstallTools): InstallRecipe[] {
  const unix = tools.platform !== "win32"
  const recipes: Array<InstallRecipe | null> = []
  if (target === "kimi") {
    recipes.push(
      tools.brew ? { id: "kimi-brew", label: "Homebrew", shell: "brew install kimi-code", via: "brew" } : null,
      tools.npm
        ? { id: "kimi-npm", label: "npm", shell: "npm install -g @moonshot-ai/kimi-code", via: "npm" }
        : null,
      unix && tools.curl
        ? {
            id: "kimi-script",
            label: tm("srvMisc.install.officialInstaller"),
            shell: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
            via: "script",
          }
        : null,
    )
  } else if (target === "cursor") {
    recipes.push(
      unix && tools.curl
        ? { id: "cursor-script", label: tm("srvMisc.install.officialInstaller"), shell: "curl https://cursor.com/install -fsS | bash", via: "script" }
        : null,
    )
  } else {
    const template = customAcpTemplates(tm).find((t) => `template:${t.id}` === target)
    if (template?.install) recipes.push(fromCommandLine(`template-${template.id}`, template.install, tools))
  }
  return recipes.filter((recipe): recipe is InstallRecipe => recipe !== null)
}

/** Manual instructions shown when nothing can be run in-app. */
export function manualInstallHint(target: InstallTarget): string {
  if (target === "kimi") return "Install Kimi Code CLI: brew install kimi-code, or npm install -g @moonshot-ai/kimi-code."
  if (target === "cursor") return "Install Cursor CLI: curl https://cursor.com/install -fsS | bash"
  const template = customAcpTemplates(tm).find((t) => `template:${t.id}` === target)
  return template?.install || "Install the agent's command-line tool, then check again."
}

/** argv that runs a recipe line in the user's login shell (PATH from their profile). */
export function shellCommandFor(recipe: InstallRecipe, platform: NodeJS.Platform = process.platform): {
  command: string
  args: string[]
} {
  if (platform === "win32") return { command: "cmd.exe", args: ["/d", "/s", "/c", recipe.shell] }
  const shell = process.env.SHELL && /\/(zsh|bash)$/.test(process.env.SHELL) ? process.env.SHELL : "/bin/bash"
  return { command: shell, args: ["-l", "-c", recipe.shell] }
}
