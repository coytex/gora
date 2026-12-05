import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const outputPath = resolve(process.cwd(), "out/main/index.js")
const output = readFileSync(outputPath, "utf8")
const forbiddenPaths = [
  'require("../../boards/remote-sync-runtime")',
  "../../boards/remote-sync-runtime",
]

for (const forbiddenPath of forbiddenPaths) {
  if (output.includes(forbiddenPath)) {
    throw new Error(
      `Packaged main output contains unresolved board runtime path: ${forbiddenPath}`,
    )
  }
}

console.log(
  "Board runtime bundle contract passed: no unresolved remote-sync-runtime path.",
)
