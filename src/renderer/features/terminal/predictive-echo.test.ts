import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  advanceParser,
  AUTO_RTT_OFF_MS,
  createXtermPredictorScreen,
  ECHO_TIMEOUT_MS,
  isPredictableChar,
  PredictiveEcho,
  promptSignature,
  SETTLE_MS,
  type PredictiveEchoMode,
} from "./predictive-echo"
import { FakeScreen } from "./test-support/fake-screen"

let now = 0
let mode: PredictiveEchoMode = "on"
let screen: FakeScreen
let predictor: PredictiveEcho

beforeEach(() => {
  vi.useFakeTimers()
  now = 0
  mode = "on"
  screen = new FakeScreen()
  predictor = new PredictiveEcho(screen, { mode: () => mode, now: () => now })
})

afterEach(() => {
  predictor.dispose()
  vi.useRealTimers()
})

/** Advance both clocks (the predictor's `now` and the fake timers). */
function wait(ms: number) {
  now += ms
  vi.advanceTimersByTime(ms)
}

/** The server's echo of what was typed, after `rtt` ms. */
function echo(text: string, rtt = 160) {
  wait(rtt)
  predictor.onOutput(text)
}

/**
 * A prompt on a line where the shell has already echoed a key (the first key after Enter is never drawn, see
 * the header of predictive-echo.ts); the typed probe is erased again.
 */
function proven(text: string) {
  screen.prompt(text)
  type("x")
  echo("x")
  predictor.onInput("\x7f")
  echo("\b \b")
}

function type(text: string) {
  for (const ch of text) predictor.onInput(ch)
}

describe("typing", () => {
  it("draws a typed character at once, dimmed, and keeps it when the echo arrives", () => {
    proven("$ ")
    type("l")
    expect(screen.marked()).toBe("$ «l»")
    echo("l")
    expect(screen.marked()).toBe("$ l")
    expect(predictor.pendingCount).toBe(0)
  })

  it("draws a whole word before any echo and confirms it key by key", () => {
    proven("$ ")
    type("echo")
    expect(screen.marked()).toBe("$ «echo»")
    echo("e")
    expect(screen.marked()).toBe("$ e«cho»")
    echo("c")
    expect(screen.marked()).toBe("$ ec«ho»")
    echo("ho", 0)
    expect(screen.marked()).toBe("$ echo")
    expect(predictor.pendingCount).toBe(0)
  })

  it("keeps predictions the echo did not reach yet when typing outruns the round trip", () => {
    proven("$ ")
    type("ab")
    wait(100)
    type("cd")
    echo("ab", 60)
    expect(screen.marked()).toBe("$ ab«cd»")
    echo("cd", 100)
    expect(screen.marked()).toBe("$ abcd")
  })

  it("lets output after the echo through in the same write", () => {
    proven("$ ")
    type("a")
    echo("a\r\nout\r\n$ ")
    expect(screen.text()).toBe("$")
    expect(predictor.pendingCount).toBe(0)
  })

  it("predicts Cyrillic and Latin-1 letters but not wide or composed characters", () => {
    expect(isPredictableChar("я")).toBe(true)
    expect(isPredictableChar("é")).toBe(true)
    expect(isPredictableChar("日")).toBe(false)
    expect(isPredictableChar("😀")).toBe(false)
    expect(isPredictableChar("ab")).toBe(false)
    expect(isPredictableChar("\x03")).toBe(false)
    proven("$ ")
    type("привет")
    expect(screen.marked()).toBe("$ «привет»")
  })
})

describe("backspace", () => {
  it("erases a character the user typed, at once", () => {
    proven("$ ")
    type("ab")
    echo("ab")
    predictor.onInput("\x7f")
    expect(screen.marked()).toBe("$ a")
    echo("\b \b")
    expect(screen.marked()).toBe("$ a")
    expect(predictor.pendingCount).toBe(0)
  })

  it("accepts the other ways shells echo a backspace", () => {
    for (const reply of ["\b \b", "\x1b[D\x1b[K", "\b\x1b[K", "\x1b[D\x1b[P"]) {
      screen = new FakeScreen()
      predictor.dispose()
      predictor = new PredictiveEcho(screen, { mode: () => mode, now: () => now })
      proven("$ ")
      type("ab")
      echo("ab")
      predictor.onInput("\x7f")
      echo(reply)
      expect(screen.text()).toBe("$ a")
      expect(predictor.pendingCount).toBe(0)
    }
  })

  it("takes back a predicted character before its echo arrived", () => {
    proven("$ ")
    type("a")
    predictor.onInput("\x7f")
    expect(screen.marked()).toBe("$")
    echo("a")
    echo("\b \b", 0)
    expect(screen.text()).toBe("$")
  })

  it("never erases the prompt: a backspace with nothing typed is not predicted", () => {
    screen.prompt("$ ")
    predictor.onInput("\x7f")
    expect(screen.text()).toBe("$")
    expect(screen.log).toEqual(["$ "])
    expect(predictor.pendingCount).toBe(0)
  })

  it("does not erase text it did not see typed (history recall, completion)", () => {
    screen.prompt("$ git status")
    predictor.onInput("\x1b[A")
    echo("")
    predictor.onInput("\x7f")
    expect(screen.text()).toBe("$ git status")
  })
})

describe("mismatch", () => {
  it("rolls predictions back when the shell prints something else, and stops predicting until the echo is proven", () => {
    proven("$ ")
    type("ab")
    expect(screen.marked()).toBe("$ «ab»")
    // The shell answers with a bell and no echo, say (a completion menu, a read -s).
    echo("\x07")
    expect(screen.text()).toBe("$")
    expect(predictor.pendingCount).toBe(0)

    // Unproven now: keys are tracked but not drawn.
    type("c")
    expect(screen.marked()).toBe("$")
    echo("c")
    type("d")
    expect(screen.marked()).toBe("$ c")
    echo("d")
    // Two echoes confirmed: drawing resumes.
    type("e")
    expect(screen.marked()).toBe("$ cd«e»")
  })

  it("restores what a predicted backspace erased when the shell did not erase it", () => {
    proven("$ ")
    type("ab")
    echo("ab")
    predictor.onInput("\x7f")
    expect(screen.text()).toBe("$ a")
    echo("\x07")
    expect(screen.text()).toBe("$ ab")
  })

  it("writes the server's output as it came when predictions were wrong", () => {
    proven("$ ")
    type("x")
    echo("y")
    expect(screen.text()).toBe("$ y")
  })
})

describe("keys it cannot model", () => {
  it("does not predict after an arrow key until the shell has answered and gone quiet", () => {
    screen.prompt("$ abc")
    predictor.onInput("\x1b[D")
    type("x")
    expect(screen.marked()).toBe("$ abc")
    echo("\x1b[D")
    // The answer arrived but the settle time has not passed.
    type("y")
    expect(screen.marked()).toBe("$ abc")
    wait(SETTLE_MS)
    echo("")
  })

  it("predicts again after the settle time", () => {
    proven("$ ")
    predictor.onInput("\t")
    echo("\r\n")
    proven("$ ")
    wait(SETTLE_MS)
    type("z")
    expect(screen.marked()).toBe("$ «z»")
  })

  it("does not predict Enter, Ctrl+C, Escape sequences or pasted text", () => {
    screen.prompt("$ ")
    for (const data of ["\r", "\x03", "\x1b[A", "hello world", "\x1b[200~paste\x1b[201~"]) {
      predictor.onInput(data)
    }
    expect(screen.text()).toBe("$")
    expect(screen.log).toEqual(["$ "])
  })

  it("starts predicting again if the shell never answers after a modelled-out key", () => {
    proven("$ ")
    predictor.onInput("\x1b[D")
    wait(2100)
    type("a")
    expect(screen.marked()).toBe("$ «a»")
  })
})

describe("screen state", () => {
  it("does not predict in the alternate screen (TUIs)", () => {
    screen.prompt("$ ")
    screen.alternate = true
    type("abc")
    expect(screen.log).toEqual(["$ "])
    expect(predictor.pendingCount).toBe(0)
  })

  it("does not predict when text is to the right of the cursor", () => {
    screen.prompt("$ abc")
    screen.x = 2
    type("x")
    expect(screen.text()).toBe("$ abc")
    expect(screen.log).toEqual(["$ abc"])
  })

  it("does not predict while the terminal still has writes queued", () => {
    screen.prompt("$ ")
    screen.idle = false
    type("a")
    expect(screen.text()).toBe("$")
    screen.idle = true
  })

  it("stops drawing before the right margin", () => {
    screen.cols = 8
    proven("$ ")
    type("abcdefgh")
    expect(screen.x).toBeLessThanOrEqual(6)
    echo("abcdefgh")
    expect(screen.text()).toBe("$ abcdefgh")
  })

  it("does not predict at a password prompt, and does not remember what was typed there", () => {
    for (const prompt of ["[sudo] password for user: ", "Enter passphrase for key '/home/user/.ssh/id': ", "Пароль: ", "Verification code: "]) {
      screen = new FakeScreen()
      predictor.dispose()
      predictor = new PredictiveEcho(screen, { mode: () => mode, now: () => now })
      screen.prompt(prompt)
      type("hunter2")
      expect(screen.text()).toBe(prompt.trimEnd())
      predictor.onInput("\x7f")
      expect(screen.text()).toBe(prompt.trimEnd())
    }
  })

  it("takes back a prediction when no echo ever comes (echo off without a recognisable prompt)", () => {
    proven("$ ")
    predictor.onInput("\r")
    echo("\r\n")
    wait(SETTLE_MS)
    screen.prompt("Enter value> ")
    type("s")
    // the first key after Enter is not drawn: nothing shows until an echo has been seen
    expect(screen.marked()).toBe("Enter value>")
    expect(predictor.pendingCount).toBe(1)
    wait(ECHO_TIMEOUT_MS + 10)
    expect(screen.text()).toBe("Enter value>")
    expect(predictor.pendingCount).toBe(0)
    // Unproven: nothing is drawn for the next key either.
    type("t")
    expect(screen.text()).toBe("Enter value>")
  })

  it("forgets everything on reset", () => {
    screen.prompt("$ ")
    type("ab")
    predictor.reset()
    expect(predictor.pendingCount).toBe(0)
    predictor.onInput("\x7f")
    expect(predictor.pendingCount).toBe(0)
  })
})

describe("modes", () => {
  it("off never draws and gives back what it had drawn", () => {
    mode = "off"
    screen.prompt("$ ")
    type("abc")
    expect(screen.log).toEqual(["$ "])
    mode = "on"
    type("d")
    mode = "off"
    predictor.onInput("e")
    expect(screen.text()).toBe("$")
  })

  it("auto predicts while the round trip is unknown or long, and switches off when it measures short", () => {
    mode = "auto"
    proven("$ ")
    type("a")
    expect(screen.marked()).toBe("$ «a»")
    echo("a", 200)
    expect(predictor.roundTripMs!).toBeGreaterThan(110)

    // A fast link: several confirmed echoes at 20 ms pull the average under the threshold.
    for (let i = 0; i < 10; i += 1) {
      type("b")
      echo("b", 20)
    }
    expect(predictor.roundTripMs!).toBeLessThan(AUTO_RTT_OFF_MS)
    type("c")
    expect(screen.marked().endsWith("«c»")).toBe(false)
    echo("c", 20)
    expect(screen.text().endsWith("c")).toBe(true)
  })

  it("on predicts regardless of the measured round trip", () => {
    mode = "on"
    proven("$ ")
    for (let i = 0; i < 10; i += 1) {
      type("b")
      echo("b", 5)
    }
    type("c")
    expect(screen.marked().endsWith("«c»")).toBe(true)
  })

  it("auto starts predicting again when the link slows down", () => {
    mode = "auto"
    proven("$ ")
    for (let i = 0; i < 10; i += 1) {
      type("b")
      echo("b", 20)
    }
    for (let i = 0; i < 12; i += 1) {
      type("b")
      echo("b", 300)
    }
    type("c")
    expect(screen.marked().endsWith("«c»")).toBe(true)
  })
})

describe("never shows what the server does not echo", () => {
  /** Enter was pressed and the shell started something that reads without echoing. */
  function afterEnter(prompt: string) {
    proven("$ ")
    type("cmd")
    echo("cmd")
    predictor.onInput("\r")
    echo("\r\n")
    wait(SETTLE_MS)
    screen.cells = []
    screen.x = 0
    screen.prompt(prompt)
  }

  it("draws nothing for the first keys at a no-echo prompt that has no label (read -s, stty -echo; cat)", () => {
    afterEnter("")
    const logged = screen.log.length
    type("hunter2")
    expect(screen.cells.some((cell) => cell.ch !== " ")).toBe(false)
    wait(ECHO_TIMEOUT_MS + 10)
    expect(screen.text()).toBe("")
    expect(screen.log.slice(logged)).toEqual([])
  })

  it("draws nothing at password prompts in other languages", () => {
    for (const prompt of ["Passwort f\u00fcr user: ", "Mot de passe : ", "Contrase\u00f1a: "]) {
      afterEnter(prompt)
      type("hunter2")
      expect(screen.text()).toBe(prompt.trimEnd())
      wait(ECHO_TIMEOUT_MS + 10)
      expect(screen.text()).toBe(prompt.trimEnd())
    }
  })

  it("draws the keys that were held back as soon as the first echo is confirmed", () => {
    // a prompt no echo was ever seen at (the one proven() used is trusted for its first key since the session knows it)
    afterEnter("name> ")
    type("ab")
    expect(screen.marked()).toBe("name>")
    echo("a")
    expect(screen.marked()).toBe("name> a«b»")
    type("c")
    expect(screen.marked()).toBe("name> a«bc»")
  })
})

describe("escape sequences cut by the server's chunking", () => {
  it("never writes into the middle of an unfinished sequence", () => {
    proven("$ ")
    predictor.onOutput("\x1b[3")
    type("k")
    expect(screen.log.at(-1)).toBe("\x1b[3")
    predictor.onOutput("1mRED\x1b[0m")
    expect(screen.text()).toBe("$ RED")
    echo("k", 0)
    expect(screen.text()).toBe("$ REDk")
  })

  it("holds predictions back while a chunk ends inside a sequence, and draws them once it is complete", () => {
    proven("$ ")
    type("ab")
    expect(screen.marked()).toBe("$ «ab»")
    echo("a\x1b[3")
    expect(screen.log.at(-1)!.endsWith("\x1b[3")).toBe(true)
    type("c")
    expect(screen.log.at(-1)!.endsWith("\x1b[3")).toBe(true)
    echo("1mREDb")
    expect(screen.text()).toBe("$ aREDb")
    expect(predictor.pendingCount).toBe(0)
  })

  it("redraws the held predictions after the sequence ended and the echo goes on", () => {
    proven("$ ")
    type("ab")
    echo("a\x1b]0;ti")
    expect(screen.marked()).toBe("$ a")
    echo("tle\x07b", 0)
    expect(screen.text()).toBe("$ ab")
  })

  it("follows sequences across chunks", () => {
    expect(advanceParser("ground", "plain text")).toBe("ground")
    expect(advanceParser("ground", "x\x1b")).toBe("esc")
    expect(advanceParser("esc", "[3")).toBe("csi")
    expect(advanceParser("csi", "1m")).toBe("ground")
    expect(advanceParser("ground", "\x1b[38;2;1;2;3m")).toBe("ground")
    expect(advanceParser("ground", "\x1b]0;title")).toBe("osc")
    expect(advanceParser("osc", "\x07")).toBe("ground")
    expect(advanceParser("ground", "\x1b]0;t\x1b")).toBe("oscEsc")
    expect(advanceParser("oscEsc", "\\")).toBe("ground")
    expect(advanceParser("ground", "\x1b(")).toBe("escInt")
    expect(advanceParser("escInt", "B")).toBe("ground")
    expect(advanceParser("ground", "\x1bPq\x1b\\")).toBe("ground")
    expect(advanceParser("ground", "\ud83d")).toBe("surrogate")
    expect(advanceParser("surrogate", "\ude00")).toBe("ground")
    // a new ESC abandons an unfinished sequence
    expect(advanceParser("ground", "\x1b[3\x1b[0m")).toBe("ground")
  })

  it("replays history through the predictor, so a history that ends inside a sequence is known", () => {
    const done = vi.fn()
    predictor.replay("old\x1b[3", done)
    expect(screen.log).toEqual(["old\x1b[3"])
    expect(done).toHaveBeenCalled()
    type("k")
    expect(screen.log).toEqual(["old\x1b[3"])
  })
})

describe("characters and screens it must not mispredict", () => {
  it("does not predict zero-width Cyrillic combining marks", () => {
    for (const code of [0x483, 0x484, 0x489]) expect(isPredictableChar(String.fromCharCode(code))).toBe(false)
    expect(isPredictableChar("\u0482")).toBe(true)
    expect(isPredictableChar("\u048a")).toBe(true)
    proven("$ ")
    type("a\u0483b")
    expect(screen.text()).toBe("$ a")
  })

  it("still predicts after a backspace left a literal blank right of the cursor (\\b \\b echo)", () => {
    const line = { text: "$ a ", cursorX: 3 }
    const xterm = {
      cols: 40,
      write: (_data: string, cb?: () => void) => cb?.(),
      buffer: {
        active: {
          type: "normal",
          get cursorX() {
            return line.cursorX
          },
          cursorY: 0,
          baseY: 0,
          getLine: () => ({
            translateToString: (trimRight?: boolean, start = 0, end = 40) => {
              const text = line.text.padEnd(40).slice(start, end)
              return trimRight ? text.trimEnd() : text
            },
          }),
        },
      },
    }
    const real = createXtermPredictorScreen(xterm)
    expect(real.row()).toEqual({ cursorX: 3, before: "$ a", restBlank: true, logical: "$ a" })
    line.text = "$ abc"
    line.cursorX = 3
    expect(real.row()!.restBlank).toBe(false)
  })

  it("reports the whole wrapped line, so a prompt longer than the terminal is wide is still one prompt", () => {
    const rows = [
      { text: "root@h:~/a/long/dir/n", isWrapped: false },
      { text: "ame# ", isWrapped: true },
    ]
    const xterm = {
      cols: 21,
      write: (_data: string, cb?: () => void) => cb?.(),
      buffer: {
        active: {
          type: "normal",
          cursorX: 5,
          cursorY: 1,
          baseY: 0,
          getLine: (y: number) => {
            const row = rows[y]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString: (trimRight?: boolean, start = 0, end = 21) => {
                const text = row.text.padEnd(21).slice(start, end)
                return trimRight ? text.trimEnd() : text
              },
            }
          },
        },
      },
    }
    const row = createXtermPredictorScreen(xterm).row()!
    expect(row.before).toBe("ame# ")
    expect(row.logical).toBe("root@h:~/a/long/dir/name# ")
    expect(promptSignature(row.logical!)).toBe("root@h:<cwd># ")
  })
})
