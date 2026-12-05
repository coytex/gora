/** Builds dist/code.js and dist/ui.html (script and style inlined: Figma loads the UI as one file). */
import { build } from "esbuild"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(fileURLToPath(import.meta.url))
const dist = join(root, "dist")
mkdirSync(dist, { recursive: true })

await build({ entryPoints: [join(root, "src/code.ts")], bundle: true, outfile: join(dist, "code.js"), format: "iife", target: "es2017", platform: "neutral", logLevel: "warning" })
const ui = await build({ entryPoints: [join(root, "src/ui/ui.ts")], bundle: true, write: false, format: "iife", target: "es2019", minify: false, logLevel: "warning" })
const script = ui.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")
const style = readFileSync(join(root, "src/ui/ui.css"), "utf8")
const html = readFileSync(join(root, "src/ui/ui.html"), "utf8").replace("/*__STYLE__*/", () => style).replace("/*__SCRIPT__*/", () => script)
writeFileSync(join(dist, "ui.html"), html)
console.log(`built dist/code.js and dist/ui.html (${Math.round(html.length / 1024)} KB)`)
