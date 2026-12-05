import type { PredictorScreen } from "../predictive-echo"

/**
 * A one-row terminal that understands what the predictor and a shell write: printable text, \r, \b, CSI D / C / K / P,
 * SGR 2 (dim) and 22, and the alternate screen switch. Cells remember whether they were drawn dim.
 */
export class FakeScreen implements PredictorScreen {
  cols = 40
  idle = true
  alternate = false
  cells: { ch: string; dim: boolean }[] = []
  x = 0
  dim = false
  log: string[] = []

  isAlternate() {
    return this.alternate
  }
  isIdle() {
    return this.idle
  }
  row() {
    const before = Array.from({ length: this.x }, (_, i) => this.cells[i]?.ch ?? " ").join("")
    const restBlank = this.cells.slice(this.x).every((cell) => cell.ch === " ")
    return { cursorX: this.x, before, restBlank }
  }
  /** Parser position between writes, like xterm's: a write may arrive in the middle of an escape sequence. */
  private mode: "ground" | "esc" | "csi" | "osc" | "oscEsc" = "ground"
  private params = ""
  write(data: string, done?: () => void) {
    this.log.push(data)
    for (const c of data) {
      if (this.mode === "osc") {
        if (c === "\x07") this.mode = "ground"
        else if (c === "\x1b") this.mode = "oscEsc"
        continue
      }
      if (this.mode === "oscEsc") {
        this.mode = c === "\\" ? "ground" : "esc"
        continue
      }
      if (c === "\x1b") {
        // ESC always starts over: an unfinished sequence is abandoned and its tail is printed as text
        this.mode = "esc"
        continue
      }
      if (this.mode === "esc") {
        this.mode = c === "[" ? "csi" : c === "]" ? "osc" : "ground"
        this.params = ""
        continue
      }
      if (this.mode === "csi") {
        if (/[A-Za-z]/.test(c)) {
          this.mode = "ground"
          this.csi(this.params, c)
        } else this.params += c
        continue
      }
      this.print(c)
    }
    done?.()
  }
  private csi(params: string, final: string) {
    const match = /^(\?)?(\d*)/.exec(params)!
    const priv = match[1]
    const digits = match[2]
    const n = digits ? Number(digits) : 1
    if (final === "D") this.x = Math.max(0, this.x - n)
    else if (final === "C") this.x += n
    else if (final === "K") this.cells.length = Math.min(this.cells.length, this.x)
    else if (final === "P") this.cells.splice(this.x, n)
    else if (final === "m") this.dim = digits === "2" ? true : digits === "22" || digits === "0" ? false : this.dim
    else if (priv && final === "h" && digits === "1049") this.alternate = true
    else if (priv && final === "l" && digits === "1049") this.alternate = false
  }
  private print(c: string) {
    if (c === "\x07") return
    if (c === "\r") this.x = 0
    else if (c === "\b") this.x = Math.max(0, this.x - 1)
    else if (c === "\n") {
      this.cells = []
      this.x = 0
    } else {
      while (this.cells.length < this.x) this.cells.push({ ch: " ", dim: false })
      this.cells[this.x] = { ch: c, dim: this.dim }
      this.x += 1
    }
  }
  /** What is on the row, trailing blanks trimmed. */
  text() {
    return this.cells.map((cell) => cell.ch).join("").trimEnd()
  }
  /** Row with every dim cell wrapped in «». */
  marked() {
    let out = ""
    let open = false
    const cells = [...this.cells]
    while (cells.length > 0 && cells[cells.length - 1]!.ch === " " && !cells[cells.length - 1]!.dim) cells.pop()
    for (const cell of cells) {
      if (cell.dim && !open) out += "«"
      if (!cell.dim && open) out += "»"
      open = cell.dim
      out += cell.ch
    }
    return out + (open ? "»" : "")
  }
  /** The shell has printed this prompt (not a prediction). */
  prompt(text: string) {
    this.write(text)
  }
}
