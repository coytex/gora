/**
 * gray-matter without code execution. gray-matter picks the front matter's
 * language from the opening fence (`---js`, `---javascript`, `---coffee`) and
 * its JavaScript engine runs that block with `eval`. Commands, agents, skills
 * and plugin files come from cloned projects, installed links and plugins, so
 * every parse goes through `safeMatter`, which replaces the executable engines
 * with ones that refuse. Passing options also keeps gray-matter from caching
 * every parsed text.
 */
import matter from "gray-matter"

function refuse(): never {
  throw new Error("Executable front matter is disabled")
}

/** Engines that would evaluate code (names and gray-matter's aliases). */
const DISABLED_ENGINES = { js: refuse, javascript: refuse, coffee: refuse, coffeescript: refuse, cson: refuse }

type MatterOptions = NonNullable<Parameters<typeof matter>[1]>

export function safeMatter(input: string, options: MatterOptions = {}): ReturnType<typeof matter> {
  return matter(input, { ...options, engines: { ...(options.engines ?? {}), ...DISABLED_ENGINES } })
}
