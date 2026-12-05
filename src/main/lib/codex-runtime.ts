import { existsSync } from "node:fs"
import { dirname, join, sep } from "node:path"
import { getRuntime } from "../runtime"

function unpacked(path: string) {
  const external = path.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`)
  return external !== path && existsSync(external) ? external : path
}
/** The official adapter is bundled JS; Electron's own Node runtime launches it. */
export function resolveCodexAdapterPath() {
  return unpacked(join(dirname(require.resolve("@agentclientprotocol/codex-acp/package.json")), "dist", "index.js"))
}
export function resolveCodexNativePath() {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : null
  const suffix = process.platform === "darwin" ? "apple-darwin" : process.platform === "linux" ? "unknown-linux-musl" : process.platform === "win32" ? "pc-windows-msvc" : null
  if (!arch || !suffix) throw new Error(`Unsupported Codex platform: ${process.platform}/${process.arch}`)
  const adapterRoot = dirname(require.resolve("@agentclientprotocol/codex-acp/package.json"))
  const cliRoot = dirname(require.resolve("@openai/codex/package.json", { paths: [adapterRoot] }))
  const packageRoot = dirname(require.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`, { paths: [cliRoot] }))
  const binary = unpacked(join(packageRoot, "vendor", `${arch}-${suffix}`, "bin", process.platform === "win32" ? "codex.exe" : "codex"))
  if (!existsSync(binary)) throw new Error("Bundled Codex executable is missing")
  return binary
}
export function codexAdapterLaunch() {
  const launcher = getRuntime().host.nodeLauncher()
  return { command: launcher.command, args: [resolveCodexAdapterPath()], env: { ...launcher.env, CODEX_PATH: resolveCodexNativePath() } }
}
