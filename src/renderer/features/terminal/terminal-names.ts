import type { TerminalInstance } from "./types"
import { translate } from "../../lib/i18n"

/** «Терминал 3»; the old English «Terminal 2» names still count towards the number. */
export function getNextTerminalName(terminals: TerminalInstance[]): string {
  const existingNumbers = terminals
    .map((t) => {
      // i18n-ignore: matches terminal names stored in either language
      const match = t.name.match(/^(?:Terminal|Терминал) (\d+)$/)
      return match ? parseInt(match[1]!, 10) : 0
    })
    .filter((n) => n > 0)
  const maxNumber = existingNumbers.length > 0 ? Math.max(...existingNumbers) : 0
  return translate("shell.terminal.name", { n: maxNumber + 1 })
}
