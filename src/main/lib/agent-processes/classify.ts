/**
 * What kind of process an agent left behind, from its command line alone. Pure.
 *
 *  - `dev-server`: a long-running developer server or watcher (next dev, vite, webpack-dev-server, nodemon, tsx watch,
 *    uvicorn --reload, http.server, `npm run dev`...): survives a turn only while its chat is active, capped per project.
 *  - `service`: a database, proxy, container engine or the like. Listed, never stopped by the janitor: somebody set
 *    it up on purpose and other things depend on it.
 *  - `engine`: an agent engine or its MCP helper: owned by a run, never touched here.
 *  - `short`: anything else (a test run, a build, a shell of a finished command): goes when its chat has no run.
 */
export type ProcessKind = "dev-server" | "service" | "engine" | "short"

const SERVICE = /(^|[\s/])(postgres:?|postgresql|pg_ctl|redis-server|mysqld|mariadbd|mongod|memcached|mailpit|mailhog|caddy|nginx|haproxy|traefik|dockerd|containerd|docker-proxy|rootlesskit|sshd|elasticsearch|minio|rabbitmq-server|etcd)(\s|$)/
const ENGINE = /(kimi-code|claude-code|\/claude(\s|$)|^claude(\s|$)|codex(\s|-acp)|opencode|gemini-cli|blender-mcp|MCP Protocol|mcp-server|@modelcontextprotocol|gora-server|\/opt\/gora\/)/
const ONE_SHOT = /\b(vite|next|nuxt|nuxi|astro|webpack|storybook|expo)(\.js)?\s+(build|export|lint|info|telemetry|generate|typegen|prebuild)\b/

const DEV_SERVER: RegExp[] = [
  /\bnext\s+(dev|start)\b/,
  /\bnext\/dist\/(bin\/next|server|compiled)/,
  /\.next\/(dev|server)\//,
  /\bnuxt(\.js)?\s+dev\b|\bnuxi\s+dev\b/,
  /\bvite(\.js)?(\s+(dev|serve|preview)\b|\s+--|\s*$)|\/vite\/bin\/vite(\.js)?(\s+(dev|serve|preview)\b|\s+--|\s*$)|\bvitest\s+(--watch|watch)\b/,
  /\bwebpack(-dev-server|\s+serve|\s+--watch)\b/,
  /\b(astro|remix|svelte-kit|sveltekit|storybook|expo|metro)\s+(dev|start|serve)\b/,
  /\bnodemon\b|\bts-node-dev\b|\btsx\s+(watch|-w)\b|\bnode\s+--watch\b|\bbun\s+--(watch|hot)\b/,
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|watch|storybook)\b/,
  /\buvicorn\b|\bgunicorn\b|\bhypercorn\b|\bflask\s+run\b|\bmanage\.py\s+runserver\b|\bpython3?\s+-m\s+(http\.server|flask|uvicorn|streamlit)\b|\bstreamlit\s+run\b|\bgradio\b/,
  /\brails\s+(s|server)\b|\bphp\s+(-S|artisan\s+serve)\b|\bhugo\s+server\b|\bjekyll\s+serve\b/,
  /\bcargo\s+watch\b/,
  /\b(live-server|http-server|browser-sync|json-server|ngrok|cloudflared|localtunnel)(\s|$)/,
  /\s--(watch|reload|hot)(\s|$)|\s--(watch|reload|hot)=(?!false|0\b|no\b)/,
  /--loop(\s|=|$)/,
]

export function classifyCommand(cmd: string): ProcessKind {
  const text = cmd.trim()
  if (!text) return "short"
  if (ENGINE.test(text)) return "engine"
  // A one-shot build or export of a dev tool is not a server.
  if (ONE_SHOT.test(text) && !/\s--(watch|reload|hot)(\s|$)/.test(text)) return "short"
  if (SERVICE.test(text)) return "service"
  if (DEV_SERVER.some((pattern) => pattern.test(text))) return "dev-server"
  return "short"
}

/** A group's kind: the most protective kind of any member (engine > service) else dev-server if any member is one. */
export function classifyGroup(commands: string[], hasPort: boolean): ProcessKind {
  const kinds = commands.map(classifyCommand)
  if (kinds.includes("engine")) return "engine"
  if (kinds.includes("service")) return "service"
  if (kinds.includes("dev-server")) return "dev-server"
  // A listener the patterns do not know is still a server for the cap and the listing.
  return hasPort ? "dev-server" : "short"
}

/** The command as shown to people and models: values of secret-looking flags and variables replaced. */
export function redactCommand(cmd: string): string {
  return cmd
    .replace(/((?:--?|\b)[A-Za-z_-]*(?:token|secret|password|passwd|api[-_]?key|apikey|auth)[A-Za-z_-]*)(=|\s+)(\S+)/gi, "$1$2***")
    .replace(/(Bearer\s+)\S+/gi, "$1***")
}
