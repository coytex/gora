import { describe, expect, it } from "vitest"
import { RejectionCode } from "../../../../shared/executor-protocol"
import { inspectPersistenceArgv, inspectPersistenceInput } from "../persistence-policy"

describe("broad terminal persistence policy", () => {
  it.each([
    ["/bin/launchctl", "bootstrap", "gui/501", "/tmp/job.plist"],
    ["launchctl", "load", "job.plist"],
    ["launchctl", "enable", "gui/501/job"],
    ["/usr/bin/crontab", "-"],
    ["/usr/bin/osascript", "-e", 'tell application "System Events" to make new login item at end with properties {path:"/tmp/a"}'],
    ["nohup", "/bin/sleep", "30"], ["setsid", "/bin/sleep", "30"],
    ["/usr/bin/at", "now"], ["/usr/bin/batch"],
    ["tmux", "new-session", "-d"], ["screen", "-dmS", "agent"], ["screen", "-R"],
    ["tmux", "-v", "new-session", "-d"], ["tmux", "new-session", "-d", "-s", "list-sessions"],
    ["tmux", "-L", "list-sessions"], ["screen", "-r", "-R"],
    ["tmux", "list-sessions", ";", "new-s", "-d"],
    ["ssh", "-fN", "host"], ["ssh", "-R8080:localhost:80", "host"],
    ["caffeinate", "-s", "/tmp/daemon"],
    ["defaults", "write", "com.apple.loginwindow", "AutoLaunchedApplicationDictionary", "x"],
    ["/bin/sh", "-c", "echo data > ~/Library/LaunchAgents/a.plist"],
    ["/bin/cp", "/tmp/job", "/Library/LaunchDaemons/a.plist"],
    ["/bin/sh", "-c", "printf data > /Library/LaunchAgents/job.plist"],
    ["/bin/sh", "-c", "sleep 30 & disown"],
    ["/bin/sh", "-c", "env FOO=1 /usr/bin/at now"],
    ["/bin/sh", "-c", "laun'ch'ctl bootstrap gui/501 /tmp/job"],
    ["/bin/sh", "-c", "n\\ohup sleep 30"],
    // Narrowing for text-only programs does not let a command hide behind them: each simple command is judged on its own.
    ["/bin/sh", "-c", "echo start; nohup sleep 30"], ["/bin/sh", "-c", "echo hi | xargs nohup sleep"], ["/bin/sh", "-c", "grep x f && crontab -"],
    // Programs that can run a command from an option are not text-only: rg --pre runs its argument on every file.
    ["rg", "--pre", "crontab", "x", "/Users/me/cron.txt"], ["rg", "--pre", "nohup", "x", "."], ["ag", "--pager", "setsid", "x"], ["man", "-P", "nohup", "ls"],
    ["/bin/sh", "-c", "PIP_INDEX_URL=https://x pip install a && nohup sleep 30"],
  ])("blocks a known persistence request: %j", (...argv) => {
    expect(inspectPersistenceArgv(argv)).toMatchObject({ allowed: false, code: RejectionCode.PERSISTENCE_REJECTED })
  })

  it.each([
    "launchctl bootstrap gui/501 /tmp/job\n",
    "echo x > \"$HOME/Library/LaunchAgents/job.plist\"\n",
    "crontab -\n", "sleep 30 & disown\n", "at now\n", "batch\n",
    "osascript -e 'tell application \"System Events\" to make new login item'\n",
  ])("checks shell input before it is written: %s", input => {
    expect(inspectPersistenceInput(input).allowed).toBe(false)
  })

  it.each([
    ["/bin/sh", "-c", "sleep 30"], ["/usr/bin/printf", "%s", "at"],
    ["/bin/launchctl", "list"], ["/bin/sh", "-c", "printf hello; sleep 1"],
    ["/usr/bin/defaults", "read", "com.apple.loginwindow"],
    ["/bin/ls", "/tmp/LaunchAgentsExample"],
    ["ssh", "-V"], ["ssh", "-F", "/tmp/config", "host"], ["tmux", "list-sessions"], ["tmux", "-V"], ["screen", "-ls"],
    // Plain environment variables in a one-off command are not persistence (the owner saw «(PIP_INDEX_URL)» in a card).
    ["/bin/zsh", "-lc", "PIP_INDEX_URL=https://pypi.example/simple pip install requests"],
    ["/bin/zsh", "-lc", "export PIP_INDEX_URL=https://pypi.example/simple && pip install -r requirements.txt 2>&1 | tail -5"],
    ["/bin/zsh", "-lc", "env PIP_INDEX_URL=https://pypi.example/simple PIP_NO_CACHE_DIR=1 pip install x"],
    // A persistence word that is only text for a program that prints or searches it.
    ["/bin/sh", "-c", "grep -rn nohup ~/notes"], ["/bin/sh", "-c", "which crontab"], ["/bin/sh", "-c", "grep -r setsid ~/notes | head -5"], ["/bin/sh", "-c", "echo caffeinate && cat notes.txt | grep disown"],
  ])("allows ordinary work without a policy hit: %j", (...argv) => {
    expect(inspectPersistenceArgv(argv)).toEqual({ allowed: true })
  })

  it("returns fixed rule identifiers, never command text", () => {
    const result = inspectPersistenceArgv(["nohup", "secret-token-that-must-not-be-logged"])
    expect(result).toEqual({ allowed: false, code: "PERSISTENCE_REJECTED", rule: "detached-job" })
  })

  it("fails closed on input too large to inspect synchronously", () => {
    expect(inspectPersistenceArgv(["/bin/sh", "-c", "word ".repeat(5000)])).toEqual({ allowed: false, code: "PERSISTENCE_REJECTED", rule: "inspection-limit" })
    expect(inspectPersistenceInput("a".repeat(256 * 1024 + 1)).allowed).toBe(false)
  })
})
