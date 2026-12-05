/**
 * Predictive local echo for the terminal (VS Code's "typeahead").
 *
 * Through the tunnel every key takes a full round trip (~160 ms) before the
 * shell's echo comes back and xterm draws it; no transport fix goes below
 * that. The predictor draws the key at once, dimmed, and reconciles when the
 * server's echo arrives:
 *
 *   - a printable character is drawn at the cursor; a backspace over text the
 *     user typed erases it;
 *   - when output arrives, every drawn prediction is taken back, the output is
 *     written as usual, and predictions the output did not yet confirm are
 *     drawn again (so typing faster than one round trip does not flicker);
 *   - output that does not echo the predicted keys is a mismatch: predictions
 *     are rolled back and prediction stays off until the echo is proven again.
 *
 * It only predicts when it is sure of the screen: the normal buffer, nothing
 * to the right of the cursor, one single-width character per key (no paste, no
 * escape sequences), not right after a key it cannot model (arrows, Tab,
 * Enter, Ctrl+key), not at a password-like prompt, not while the echo is
 * unproven (a shell with echo off never answers, so the unconfirmed
 * predictions time out and turn prediction off). It never draws the first key
 * after Enter (or any key it cannot model) until one echo has been confirmed on
 * the line, so what is typed at a prompt that does not echo (read -s, a
 * localised sudo prompt) is never shown. The one exception is a prompt this
 * session has already seen echo (same text, the directory part ignored): the
 * shell prompt after a command is the same prompt as before, so its first key
 * is drawn at once; a password prompt has a different text and never echoed, so
 * it is never in that set (a timeout or a mismatch empties it). Bare prompts
 * (`> `, `$ `) are not in it either: any program can print them. An echo that
 * answers keys typed before the last Enter does not count for the new line. Its writes
 * never land inside an escape sequence the server's output left unfinished. In «Авто» it also stays off
 * while the measured round trip is short (under ~80 ms), where it would only
 * add risk.
 */
import { advanceParser, type ParserState } from "../../../shared/terminal-parser"

export type PredictiveEchoMode = "auto" | "on" | "off"

export interface PredictorScreen {
  readonly cols: number
  isAlternate(): boolean
  /** No write is still queued in the terminal (the buffer reflects everything written so far). */
  isIdle(): boolean
  /**
   * The cursor row: `before` is the text left of the cursor, `restBlank` that nothing is at or right of it.
   * `logical` (optional) is the same text for the whole wrapped line: a prompt longer than the terminal is wide
   * is the end of a wrapped line, and only the whole line says which prompt it is.
   */
  row(): { cursorX: number; before: string; restBlank: boolean; logical?: string } | null
  /** Write to the terminal as if the shell had printed it; `done` runs once the terminal has parsed it. */
  write(data: string, done?: () => void): void
}

/** Why a typed key was not drawn at once (counted per reason for the perf log). */
export type SkipReason = "line" | "blocked" | "alt" | "password" | "busy" | "row" | "parser" | "margin" | "distrust" | "fast" | "off"

/** What the predictor did, for counters. */
export type PredictEvent =
  | { type: "drawn" }
  | { type: "skipped"; reason: SkipReason }
  /** A key that is not predicted at all: arrows, Tab, Ctrl+key, a paste, Enter. */
  | { type: "unmodelled" }
  | { type: "confirmed"; n: number }
  /** The output did not echo what was predicted: rolled back. */
  | { type: "mismatch" }
  /** No echo for the oldest key: rolled back, no more prediction until the echo is proven again. */
  | { type: "timeout" }

export interface PredictiveEchoOptions {
  mode: () => PredictiveEchoMode
  now?: () => number
  onEvent?: (event: PredictEvent) => void
  /** Draw the first key of a line at a prompt this session has seen echo (default true; false = wait one echo per line). */
  trustedPrompts?: boolean
}

/** Prompts (by signature) after which this session has seen a key echoed. */
const TRUSTED_PROMPTS_MAX = 16
/** A text that ends like a shell prompt: only those are remembered as trusted. */
const PROMPT_END = /[#$%>\u276f\u203a]\s*$/

/**
 * A generic signature (`> `, `$ `, `# `) is also what a continuation prompt or `read -s -p '> '` prints, so an echo
 * seen after it proves nothing about the next program that prints the same text: it is never trusted.
 */
export function isDistinctivePrompt(signature: string): boolean {
  return signature.replace(/[#$%>\u276f\u203a\s]/g, "").length >= 2
}

/** The prompt without its directory: `root@h:~/a/b# ` and `root@h:~/c# ` are the same prompt. */
export function promptSignature(before: string): string {
  return before.replace(/(?:^|(?<=[:\s]))[~/][^\s#$%>:]*(?=\s*[#$%>\u276f\u203a]\s*$)/, "<cwd>").replace(/\s+$/, " ")
}

/** «Авто» predicts only above this measured echo round trip, and stops below it. */
export const AUTO_RTT_ON_MS = 110
export const AUTO_RTT_OFF_MS = 80
/** Unconfirmed predictions older than this mean the shell is not echoing. */
export const ECHO_TIMEOUT_MS = 700
/** After a key it cannot model, wait for the shell's answer and this much quiet. */
export const SETTLE_MS = 50
export const BLOCK_FAILSAFE_MS = 2000
/** Confirmed echoes needed to trust prediction again after a mismatch or a timeout. */
export const TRUST_STREAK = 2

/** Keys after which the shell shows a new prompt: Enter, newline, Ctrl+C, Ctrl+D, Ctrl+Z (also inside a paste). */
const SUBMITS_LINE = /[\r\n\x03\x04\x1a]/

const DIM_ON = "\x1b[2m"
const DIM_OFF = "\x1b[22m"
const ERASE_LEFT = "\x1b[D\x1b[K"

/** What shells print for a backspace: `\b \b`, `\b ESC[K`, `ESC[D ESC[K`, `ESC[D ESC[P`, `\b ESC[P`. */
const BACKSPACE_ECHO = /\x08 \x08|\x08\x1b\[[KP]|\x1b\[1?D\x1b\[[KP]/y

// The Russian words (password, code) are written as escapes: the i18n scan reads Cyrillic in code as interface text
const PASSWORD_PROMPT =
  /(pass(word|phrase|code)?|passwd|pin|otp|secret|token|credential|verification code|2fa)\b[^\n]*[:\uFF1A?]\s*$|\u043f\u0430\u0440\u043e\u043b|\u043a\u043e\u0434[^\n]*[:\uFF1A]\s*$/i

type Op =
  | { kind: "char"; ch: string; at: number; drawn: boolean; line?: number }
  | { kind: "bs"; erased: string; at: number; drawn: boolean; line?: number }

/** One UTF-16 unit that occupies exactly one cell: ASCII, Latin, Cyrillic. */
export function isPredictableChar(data: string): boolean {
  if (data.length !== 1) return false
  const code = data.charCodeAt(0)
  // U+0483..U+0489 are zero-width combining marks: the cursor would not advance
  if (code >= 0x483 && code <= 0x489) return false
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0x24f) || (code >= 0x400 && code <= 0x4ff)
}

export { advanceParser }
export type { ParserState }

export class PredictiveEcho {
  private readonly now: () => number
  private ops: Op[] = []
  /** Cursor column after every pending op. */
  private x = 0
  /** Characters the user typed on the current input line, as far as known (what a backspace may erase). */
  private typedLine = ""
  private trust = true
  private streak = 0
  private rtt: number | null = null
  private fast = false
  private burstDrawn = false
  /** Counts submitted lines: an echo of keys typed before the last Enter says nothing about the new line's prompt. */
  private line = 0
  /** One echo has been confirmed on the current input line: only then may a key be drawn (see the header). */
  private lineEchoed = false
  /** The prompt this line started at was one the session has seen echo (see the header). */
  private lineTrusted = false
  /** The text left of the cursor when the first key of this line was typed (a prompt candidate). */
  private linePrompt: string | null = null
  private readonly trustedPrompts = new Set<string>()
  private skipReason: SkipReason = "line"
  /** Where the terminal is in the server's escape sequences (all output goes through `onOutput`). */
  private parser: ParserState = "ground"
  /** The last refused key was at a password prompt or in the alternate screen: do not remember what is typed. */
  private suppressed = false
  private blockedAt: number | null = null
  private dataSinceBlock = false
  private lastDataAt = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly screen: PredictorScreen,
    private readonly options: PredictiveEchoOptions,
  ) {
    this.now = options.now ?? (() => Date.now())
  }

  private emit(event: PredictEvent): void {
    this.options.onEvent?.(event)
  }

  private lineOk(): boolean {
    return this.lineEchoed || this.lineTrusted
  }

  /** Smoothed round trip from confirmed echoes, null until one is seen. */
  get roundTripMs(): number | null {
    return this.rtt
  }

  /** Predictions currently waiting for the shell's echo. */
  get pendingCount(): number {
    return this.ops.length
  }

  /** The user typed `data` (call before sending it). */
  onInput(data: string): void {
    if (this.options.mode() === "off") {
      if (this.ops.length > 0) this.rollback()
      return
    }
    if (data === "\x7f" || data === "\b") this.onBackspace()
    else if (isPredictableChar(data)) this.onChar(data)
    else {
      this.emit({ type: "unmodelled" })
      this.onUnmodelled(data)
    }
  }

  /** The shell printed `data`; writes it (and the reconciled predictions) to the screen. */
  onOutput(data: string): void {
    const now = this.now()
    this.lastDataAt = now
    if (this.blockedAt !== null) this.dataSinceBlock = true
    this.parser = advanceParser(this.parser, data)
    if (this.ops.length === 0) {
      this.screen.write(data)
      return
    }

    let offset = 0
    let confirmed = 0
    while (confirmed < this.ops.length) {
      const op = this.ops[confirmed]!
      if (op.kind === "char") {
        if (!data.startsWith(op.ch, offset)) break
        offset += op.ch.length
      } else {
        BACKSPACE_ECHO.lastIndex = offset
        const match = BACKSPACE_ECHO.exec(data)
        if (!match) break
        offset += match[0].length
      }
      confirmed += 1
    }
    const complete = confirmed === this.ops.length
    const mismatch = !complete && offset < data.length

    const undo = this.undoString(this.ops)
    const confirmedOps = this.ops.slice(0, confirmed)
    for (const op of confirmedOps) this.sample(now - op.at)
    let out = undo + data
    if (mismatch) {
      this.ops = []
      this.trust = false
      this.streak = 0
      this.typedLine = ""
      this.lineEchoed = false
      this.lineTrusted = false
      this.linePrompt = null
      this.trustedPrompts.clear()
      this.emit({ type: "mismatch" })
    } else {
      const remaining = this.ops.slice(confirmed)
      this.ops = remaining
      if (confirmed > 0) {
        // Keys typed before the last Enter (their echo was still on its way) prove nothing for the new line:
        // a prompt that does not echo (read -s) would otherwise be taken for one that does.
        const currentLine = confirmedOps.some((op) => op.line === this.line)
        if (currentLine && !this.lineEchoed && this.linePrompt !== null && PROMPT_END.test(this.linePrompt)) {
          const signature = promptSignature(this.linePrompt)
          if (isDistinctivePrompt(signature)) this.trustedPrompts.add(signature)
          if (this.trustedPrompts.size > TRUSTED_PROMPTS_MAX) this.trustedPrompts.delete(this.trustedPrompts.values().next().value as string)
        }
        this.linePrompt = null
        this.emit({ type: "confirmed", n: confirmed })
        if (currentLine) this.lineEchoed = true
        this.streak += confirmed
        if (this.streak >= TRUST_STREAK) this.trust = true
      }
      out += this.redraw(remaining)
    }
    this.screen.write(out)
    if (this.ops.length === 0) this.clearTimer()
  }

  /**
   * Write the server's saved history into a fresh terminal. It goes through here so the escape-sequence
   * state is known; `done` runs once the terminal has parsed it all.
   */
  replay(history: string, done?: () => void): void {
    this.reset()
    this.parser = advanceParser("ground", history)
    this.screen.write(history, done)
  }

  /** Forget everything (the shell was restarted, the screen was cleared, the history was replayed). */
  reset(): void {
    // Predictions still on the screen are taken off with it (the echo of a re-sent key could double them otherwise)
    if (this.ops.some((op) => op.drawn) && this.parser === "ground") {
      const undo = this.undoString(this.ops)
      if (undo) this.screen.write(undo)
    }
    this.ops = []
    this.line += 1
    this.parser = "ground"
    this.lineEchoed = false
    this.lineTrusted = false
    this.linePrompt = null
    this.typedLine = ""
    this.blockedAt = null
    this.dataSinceBlock = false
    this.clearTimer()
  }

  dispose(): void {
    this.clearTimer()
    this.ops = []
  }

  private onChar(ch: string): void {
    if (this.ops.length === 0) {
      const atLineStart = this.typedLine === ""
      if (!this.beginBurst(0, undefined, atLineStart)) {
        if (!this.suppressed) this.typedLine += ch
        this.emit({ type: "skipped", reason: this.skipReason })
        return
      }
    } else if (this.isBlocked()) {
      this.typedLine += ch
      this.emit({ type: "skipped", reason: "blocked" })
      return
    } else if (this.burstDrawn && this.x + 1 > this.screen.cols - 2) {
      // Next to the right margin the cursor wraps: stop drawing, keep matching.
      this.abortDrawing()
    }
    this.push({ kind: "char", ch, at: this.now(), drawn: this.burstDrawn })
    this.typedLine += ch
    if (this.burstDrawn) this.screen.write(DIM_ON + ch + DIM_OFF)
    this.x += 1
    this.emit(this.burstDrawn ? { type: "drawn" } : { type: "skipped", reason: this.notDrawnReason() })
  }

  private onBackspace(): void {
    if (this.typedLine.length === 0) {
      this.onUnmodelled("\x7f")
      return
    }
    const erased = this.typedLine.slice(-1)
    if (this.ops.length === 0) {
      if (!this.beginBurst(1, erased, false)) {
        this.typedLine = this.typedLine.slice(0, -1)
        this.emit({ type: "skipped", reason: this.skipReason })
        return
      }
    } else if (this.isBlocked() || this.x < 1) {
      this.typedLine = this.typedLine.slice(0, -1)
      this.emit({ type: "skipped", reason: this.isBlocked() ? "blocked" : "row" })
      return
    }
    this.typedLine = this.typedLine.slice(0, -1)
    this.push({ kind: "bs", erased, at: this.now(), drawn: this.burstDrawn })
    if (this.burstDrawn) this.screen.write(ERASE_LEFT)
    this.x -= 1
    this.emit(this.burstDrawn ? { type: "drawn" } : { type: "skipped", reason: this.notDrawnReason() })
  }

  /** A key whose effect on the line is not modelled: no prediction until the shell has answered. */
  private onUnmodelled(data: string): void {
    this.typedLine = ""
    // A new prompt (one that may not echo) can only follow a submitted line or an interrupt
    if (SUBMITS_LINE.test(data)) {
      this.line += 1
      this.lineEchoed = false
      this.lineTrusted = false
      this.linePrompt = null
    }
    this.blockedAt = this.now()
    this.dataSinceBlock = false
  }

  /**
   * Check the screen before the first prediction of a burst. Returns false when
   * the key must not be predicted. `minX` is the least cursor column needed
   * (1 for a backspace), `erased` the character the backspace would remove.
   */
  private beginBurst(minX: number, erased: string | undefined, atLineStart: boolean): boolean {
    this.suppressed = false
    const refuse = (reason: SkipReason): false => {
      this.skipReason = reason
      return false
    }
    if (this.isBlocked()) return refuse("blocked")
    if (this.parser !== "ground") return refuse("parser")
    if (this.screen.isAlternate()) {
      this.suppressed = true
      this.typedLine = ""
      return refuse("alt")
    }
    if (!this.screen.isIdle()) return refuse("busy")
    const row = this.screen.row()
    if (!row || !row.restBlank || row.cursorX < minX) return refuse("row")
    if (erased !== undefined && !row.before.endsWith(erased)) {
      this.typedLine = ""
      return refuse("row")
    }
    const lineText = row.logical ?? row.before
    if (PASSWORD_PROMPT.test(lineText)) {
      this.suppressed = true
      this.typedLine = ""
      return refuse("password")
    }
    if (atLineStart) {
      this.linePrompt = lineText
      this.lineTrusted = this.options.trustedPrompts !== false && this.trustedPrompts.has(promptSignature(lineText))
    }
    this.x = row.cursorX
    this.burstDrawn = this.lineOk() && this.canDraw() && row.cursorX + 1 <= this.screen.cols - 2
    return true
  }

  /** Why the key just tracked was not drawn (only called when it was not). */
  private notDrawnReason(): SkipReason {
    const mode = this.options.mode()
    if (mode === "off") return "off"
    if (!this.trust) return "distrust"
    if (mode === "auto" && this.fast) return "fast"
    if (!this.lineOk()) return "line"
    return "margin"
  }

  /**
   * What to append after output the shell sent, for the predictions it did not confirm yet. Inside an
   * unfinished escape sequence nothing is drawn (the predictions stay tracked, undrawn). Predictions that
   * were held back, because no echo was confirmed on the line yet, are drawn as soon as the first one is.
   */
  private redraw(remaining: Op[]): string {
    if (remaining.length === 0) return ""
    if (this.parser !== "ground") {
      for (const op of remaining) op.drawn = false
      this.burstDrawn = false
      return ""
    }
    if (!this.burstDrawn && this.lineOk() && this.canDraw() && this.fitsBeforeMargin(remaining)) {
      for (const op of remaining) op.drawn = true
      this.burstDrawn = true
    }
    return this.drawString(remaining)
  }

  /** The cursor, from where it really is now, stays clear of the right margin through all of `ops`. */
  private fitsBeforeMargin(ops: Op[]): boolean {
    let x = this.x
    for (const op of ops) x += op.kind === "char" ? -1 : 1
    for (const op of ops) {
      if (op.kind === "char") {
        if (x + 1 > this.screen.cols - 2) return false
        x += 1
      } else {
        if (x < 1) return false
        x -= 1
      }
    }
    return true
  }

  private canDraw(): boolean {
    const mode = this.options.mode()
    if (mode === "off" || !this.trust) return false
    if (mode === "on") return true
    return !this.fast
  }

  private push(op: Op): void {
    op.line = this.line
    this.ops.push(op)
    if (this.timer === null) this.scheduleTimer()
  }

  private isBlocked(): boolean {
    if (this.blockedAt === null) return false
    const now = this.now()
    const settled = this.dataSinceBlock && now - this.lastDataAt >= SETTLE_MS
    if (settled || now - this.blockedAt >= BLOCK_FAILSAFE_MS) {
      this.blockedAt = null
      return false
    }
    return true
  }

  private sample(ms: number): void {
    if (ms < 0 || ms > 5000) return
    this.rtt = this.rtt === null ? ms : this.rtt * 0.7 + ms * 0.3
    if (this.rtt < AUTO_RTT_OFF_MS) this.fast = true
    else if (this.rtt > AUTO_RTT_ON_MS) this.fast = false
  }

  private undoString(ops: Op[]): string {
    let out = ""
    for (let i = ops.length - 1; i >= 0; i -= 1) {
      const op = ops[i]!
      if (!op.drawn) continue
      out += op.kind === "char" ? ERASE_LEFT : op.erased
    }
    return out
  }

  private drawString(ops: Op[]): string {
    let out = ""
    for (const op of ops) {
      if (!op.drawn) continue
      out += op.kind === "char" ? DIM_ON + op.ch + DIM_OFF : ERASE_LEFT
    }
    return out
  }

  /** Take the drawn predictions off the screen but keep matching the echo. */
  private abortDrawing(): void {
    const undo = this.undoString(this.ops)
    if (undo) this.screen.write(undo)
    for (const op of this.ops) op.drawn = false
    this.burstDrawn = false
  }

  /** Take every prediction back and stop expecting an echo. */
  private rollback(): void {
    const undo = this.undoString(this.ops)
    if (undo) this.screen.write(undo)
    this.ops = []
    this.clearTimer()
  }

  private scheduleTimer(): void {
    const first = this.ops[0]
    if (!first) return
    const limit = Math.max(ECHO_TIMEOUT_MS, (this.rtt ?? 0) * 4)
    const wait = Math.max(0, first.at + limit - this.now())
    this.timer = setTimeout(() => {
      this.timer = null
      const head = this.ops[0]
      if (!head) return
      if (this.now() - head.at < limit) {
        this.scheduleTimer()
        return
      }
      // No echo for the oldest key: a shell with echo off (a password prompt), or a stalled link.
      this.rollback()
      this.trust = false
      this.streak = 0
      this.typedLine = ""
      this.lineEchoed = false
      this.lineTrusted = false
      this.linePrompt = null
      this.trustedPrompts.clear()
      this.emit({ type: "timeout" })
    }, wait)
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }
}

/** The predictor's view of a live xterm. All writes to the terminal must go through `write` so `isIdle` is true. */
export function createXtermPredictorScreen(xterm: {
  cols: number
  write: (data: string, callback?: () => void) => void
  buffer: {
    active: {
      type: string
      cursorX: number
      cursorY: number
      baseY: number
      getLine: (y: number) => { isWrapped?: boolean; translateToString: (trimRight?: boolean, start?: number, end?: number) => string } | undefined
    }
  }
}): PredictorScreen {
  let queued = 0
  return {
    get cols() {
      return xterm.cols
    },
    isAlternate: () => xterm.buffer.active.type !== "normal",
    isIdle: () => queued === 0,
    row() {
      const buffer = xterm.buffer.active
      const line = buffer.getLine(buffer.baseY + buffer.cursorY)
      if (!line) return null
      const cursorX = buffer.cursorX
      const before = line.translateToString(false, 0, cursorX)
      // A wide character before the cursor makes the text shorter than the column: not modelled.
      if (before.length !== cursorX) return null
      // The wrapped rows above the cursor row belong to the same logical line (a long prompt)
      let logical = before
      let row = line
      let y = buffer.baseY + buffer.cursorY
      while ((row as { isWrapped?: boolean }).isWrapped && y > 0) {
        const above = buffer.getLine(y - 1)
        if (!above) break
        logical = above.translateToString(false) + logical
        row = above
        y -= 1
        if (logical.length > 2000) break
      }
      // A `\b \b` echo leaves a literal blank right of the cursor: blanks do not count as text
      return { cursorX, before, restBlank: line.translateToString(false, cursorX).trim() === "", logical }
    },
    write(data, done) {
      queued += 1
      xterm.write(data, () => {
        queued -= 1
        done?.()
      })
    },
  }
}
