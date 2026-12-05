/**
 * The environment of everything the server starts: agent engines (Claude,
 * ACP agents, Codex) and their shells, project checks of an integration,
 * previews and terminals. All of them are built from `process.env`.
 *
 * The image sets NODE_ENV=production for the server itself. Inherited by an
 * agent's shell it makes package managers skip devDependencies and test
 * runners load production builds, so the owner's projects fail to install,
 * typecheck and test. The server bundle has its own NODE_ENV compiled in
 * (scripts/build-server.mjs `define`) and does not read the variable at run
 * time, so it is removed here once, before anything is spawned.
 */
export function releaseOwnNodeEnv(env: NodeJS.ProcessEnv = process.env): void {
  delete env.NODE_ENV
}
