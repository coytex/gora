import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execute = promisify(execFile)

export interface NativeMount {
  source: string
  mountPoint: string
  filesystem: string
}
export type NativeCommand = (
  command: string,
  args: readonly string[],
) => Promise<string>
export const runNativeCommand: NativeCommand = async (command, args) =>
  (
    await execute(command, [...args], {
      timeout: 20_000,
      maxBuffer: 256 * 1024,
    })
  ).stdout
const unescapeMount = (value: string) =>
  value.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(parseInt(octal, 8)),
  )
/** Parses the `mount` table of macOS (`<source> on <mount point> (<fs>, …)`). */
export function parseNativeMounts(table: string): NativeMount[] {
  return table.split("\n").flatMap((line) => {
    const match = /^(.*?) on (.*?) \(([^,)]+)(?:,.*)?\)$/.exec(line)
    return match
      ? [
          {
            source: unescapeMount(match[1]),
            mountPoint: unescapeMount(match[2]),
            filesystem: match[3],
          },
        ]
      : []
  })
}
