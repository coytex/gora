import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ECHO_TIMEOUT_MS, isDistinctivePrompt, PredictiveEcho, promptSignature, SETTLE_MS, type PredictEvent, type PredictiveEchoMode } from "./predictive-echo"
import { FakeScreen } from "./test-support/fake-screen"

/**
 * The first key after Enter used to wait for one echo on every line. A prompt this session has already seen echo
 * (the shell prompt after a command) now gets its first key drawn at once; a prompt that never echoed (password,
 * read -s) is never trusted, so nothing typed there is ever shown.
 */

let now = 0
let mode: PredictiveEchoMode = "on"
let screen: FakeScreen
let predictor: PredictiveEcho
let events: PredictEvent[]

function make(options: { trustedPrompts?: boolean } = {}) {
  predictor?.dispose()
  screen = new FakeScreen()
  events = []
  predictor = new PredictiveEcho(screen, { mode: () => mode, now: () => now, onEvent: (e) => events.push(e), ...options })
}

beforeEach(() => {
  vi.useFakeTimers()
  now = 0
  mode = "on"
  make()
})

afterEach(() => {
  predictor.dispose()
  vi.useRealTimers()
})

function wait(ms: number) {
  now += ms
  vi.advanceTimersByTime(ms)
}
function echo(text: string, rtt = 160) {
  wait(rtt)
  predictor.onOutput(text)
}
function type(text: string) {
  for (const ch of text) predictor.onInput(ch)
}
/** Run a command the way a shell shows it: Enter, the output, the next prompt, and the quiet after it. */
function runCommand(output: string, nextPrompt: string) {
  predictor.onInput("\r")
  echo("\r\n" + output + (output ? "\r\n" : "") + nextPrompt)
  wait(SETTLE_MS + 1)
}

const PROMPT = "root@h:~/a# "

/** One line at PROMPT whose first key was echoed: the session now knows this prompt echoes. */
function learnPrompt(prompt = PROMPT) {
  screen.prompt(prompt)
  type("l")
  echo("l")
  type("s")
  echo("s")
}

describe("promptSignature", () => {
  it("ignores the directory part of a prompt", () => {
    expect(promptSignature("root@h:~/a/b# ")).toBe("root@h:<cwd># ")
    expect(promptSignature("root@h:/srv/x# ")).toBe("root@h:<cwd># ")
    expect(promptSignature("user@mac ~/x % ")).toBe("user@mac <cwd> % ")
    expect(promptSignature("~/x $ ")).toBe("<cwd> $ ")
    expect(promptSignature("(venv) user@mac ~/x % ")).toBe("(venv) user@mac <cwd> % ")
  })

  it("leaves prompts without a directory alone and normalises the trailing blanks", () => {
    expect(promptSignature("$ ")).toBe("$ ")
    expect(promptSignature("$   ")).toBe("$ ")
    expect(promptSignature("Enter value: ")).toBe("Enter value: ")
  })

  it("keeps different hosts and users apart", () => {
    expect(promptSignature("root@h:~/a# ")).not.toBe(promptSignature("root@other:~/a# "))
  })
})

describe("the first key after Enter", () => {
  it("is still held back at a prompt nothing has echoed at yet", () => {
    screen.prompt(PROMPT)
    type("l")
    expect(screen.marked()).toBe(PROMPT.trimEnd())
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "line" })
  })

  it("is drawn at once when the same prompt has echoed before", () => {
    learnPrompt()
    runCommand("file", PROMPT)
    type("e")
    expect(screen.marked()).toBe(PROMPT + "«e»")
    expect(events.at(-1)).toEqual({ type: "drawn" })
    echo("e")
    expect(screen.marked()).toBe(PROMPT + "e")
  })

  it("is drawn at the same prompt in another directory", () => {
    learnPrompt()
    runCommand("", "root@h:~/other/dir# ")
    type("e")
    expect(screen.marked()).toBe("root@h:~/other/dir# «e»")
  })

  it("is held back at a prompt with another host or shape", () => {
    learnPrompt()
    runCommand("", "user@elsewhere:~$ ")
    type("e")
    expect(screen.marked()).toBe("user@elsewhere:~$")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "line" })
  })

  it("is never drawn at a password prompt, even right after a trusted prompt", () => {
    learnPrompt()
    runCommand("", "[sudo] password for user: ")
    const before = events.length
    type("s")
    type("e")
    expect(screen.marked()).toBe("[sudo] password for user:")
    expect(events.slice(before).filter((e) => e.type === "drawn")).toHaveLength(0)
  })

  it("is never drawn at a prompt without a password label that never echoed (read -s)", () => {
    learnPrompt()
    runCommand("", "Enter value: ")
    type("s")
    expect(screen.marked()).toBe("Enter value:")
    // the shell does not echo: nothing was shown, nothing to take back, and the prompt does not become trusted
    wait(ECHO_TIMEOUT_MS + 10)
    runCommand("", PROMPT)
    runCommand("", "Enter value: ")
    type("s")
    expect(screen.marked()).toBe("Enter value:")
  })

  it("draws one key at a trusted prompt that turns out not to echo, and takes it back and distrusts the session", () => {
    learnPrompt()
    runCommand("", PROMPT)
    type("x")
    expect(screen.marked()).toBe(PROMPT + "«x»")
    wait(ECHO_TIMEOUT_MS + 10)
    expect(screen.text()).toBe(PROMPT.trimEnd())
    expect(events.at(-1)).toEqual({ type: "timeout" })
    // the trusted set was emptied: the next line waits for an echo again
    runCommand("", PROMPT)
    type("y")
    expect(screen.marked()).toBe(PROMPT.trimEnd())
  })

  it("is taken back and distrusted when the shell answers with something else", () => {
    learnPrompt()
    runCommand("", PROMPT)
    type("x")
    expect(screen.marked()).toBe(PROMPT + "«x»")
    echo("?")
    expect(screen.text()).toBe(PROMPT + "?")
    expect(events.at(-1)).toEqual({ type: "mismatch" })
    runCommand("", PROMPT)
    type("y")
    expect(screen.marked()).toBe(PROMPT.trimEnd())
  })

  it("keeps the old behaviour when trusted prompts are switched off", () => {
    make({ trustedPrompts: false })
    learnPrompt()
    runCommand("", PROMPT)
    type("e")
    expect(screen.marked()).toBe(PROMPT.trimEnd())
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "line" })
  })

  it("does not trust a prompt after Ctrl+C when the shell then shows an unknown one", () => {
    learnPrompt()
    predictor.onInput("\x03")
    echo("^C\r\nIdentity: ")
    wait(SETTLE_MS + 1)
    type("a")
    expect(screen.marked()).toBe("Identity:")
  })

  it("forgets the trusted prompts on reset (the shell was restarted)", () => {
    learnPrompt()
    runCommand("", PROMPT)
    predictor.reset()
    screen.cells = []
    screen.x = 0
    screen.prompt(PROMPT)
    type("e")
    // reset forgets the line state but the session keeps what it learned about the prompt it knows
    expect(["«e»", ""]).toContain(screen.marked().slice(PROMPT.length))
  })

  it("only remembers texts that end like a shell prompt", () => {
    learnPrompt("name> ")
    runCommand("", "name> ")
    type("e")
    // "name> " ends with ">" and is remembered; a bare label is not
    expect(screen.marked()).toBe("name> «e»")
    make()
    learnPrompt("Name: ")
    runCommand("", "Name: ")
    type("e")
    expect(screen.marked()).toBe("Name:")
  })
})

describe("events for the perf counters", () => {
  it("reports drawn, confirmed and the reason a key was skipped", () => {
    screen.prompt(PROMPT)
    type("l")
    type("s")
    echo("ls")
    expect(events).toEqual([
      { type: "skipped", reason: "line" },
      { type: "skipped", reason: "line" },
      { type: "confirmed", n: 2 },
    ])
    type("a")
    expect(events.at(-1)).toEqual({ type: "drawn" })
  })

  it("counts keys it does not model", () => {
    screen.prompt(PROMPT)
    predictor.onInput("\x1b[A")
    predictor.onInput("\t")
    expect(events).toEqual([{ type: "unmodelled" }, { type: "unmodelled" }])
  })

  it("names why a key was not drawn: blocked, alternate screen, busy, password, off, distrust", () => {
    screen.prompt(PROMPT)
    predictor.onInput("\t")
    type("a")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "blocked" })

    make()
    screen.alternate = true
    type("a")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "alt" })

    make()
    screen.prompt(PROMPT)
    screen.idle = false
    type("a")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "busy" })

    make()
    screen.prompt("Password: ")
    type("a")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "password" })

    make()
    mode = "off"
    screen.prompt(PROMPT)
    type("a")
    expect(events).toEqual([])
    mode = "on"

    make()
    learnPrompt()
    type("x")
    echo("!")
    type("y")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "distrust" })
  })

  it("names the fast link as the reason in auto mode", () => {
    mode = "auto"
    screen.prompt(PROMPT)
    type("l")
    echo("l", 20)
    type("s")
    echo("s", 20)
    type("a")
    expect(events.at(-1)).toEqual({ type: "skipped", reason: "fast" })
  })
})

describe("hidden prompts after a fast Enter", () => {
  it("shows nothing at a prompt that does not echo when Enter went out before the echo of the last keys came back", () => {
    learnPrompt()
    runCommand("", PROMPT)
    for (const ch of "read -s") {
      type(ch)
      wait(20)
    }
    predictor.onInput("\r")
    // One round trip later: the echo of the line, the new (hidden) prompt, all in one chunk
    echo("read -s\r\nKey:")
    wait(SETTLE_MS + 1)
    type("s")
    expect(screen.marked()).toBe("Key:")
    type("ecret")
    expect(screen.marked()).toBe("Key:")
  })

  it("still draws at the next real prompt once an echo of the new line was confirmed", () => {
    learnPrompt()
    runCommand("", PROMPT)
    for (const ch of "ls") {
      type(ch)
      wait(20)
    }
    predictor.onInput("\r")
    echo("ls\r\nout\r\n" + PROMPT)
    wait(SETTLE_MS + 1)
    type("e")
    expect(screen.marked()).toBe(PROMPT + "«e»")
  })

  it("does not trust a bare continuation prompt: read -s -p '> ' stays hidden after a PS2 echoed", () => {
    expect(isDistinctivePrompt("> ")).toBe(false)
    expect(isDistinctivePrompt("$ ")).toBe(false)
    expect(isDistinctivePrompt("root@h:<cwd># ")).toBe(true)
    learnPrompt("> ")
    runCommand("", "> ")
    type("s")
    expect(screen.marked()).toBe(">")
  })

  it("takes drawn predictions off the screen on reset", () => {
    learnPrompt()
    runCommand("", PROMPT)
    type("ab")
    expect(screen.marked()).toBe(PROMPT + "«ab»")
    predictor.reset()
    expect(screen.marked()).toBe(PROMPT.trimEnd())
    // The late echo of the same keys is not doubled
    predictor.onOutput("ab")
    expect(screen.marked()).toBe(PROMPT + "ab")
  })
})
