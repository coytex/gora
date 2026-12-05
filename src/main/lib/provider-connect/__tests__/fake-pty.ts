import { LoginSessionManager, type LoginSessionView, type PtyLike } from "../login-sessions"

/** In-memory pseudo-terminal for login-session tests: no CLI is ever spawned. */
export class FakePty implements PtyLike {
  dataListeners: Array<(data: string) => void> = []
  exitListeners: Array<(event: { exitCode: number }) => void> = []
  written: string[] = []
  killed = false
  onData(listener: (data: string) => void) {
    this.dataListeners.push(listener)
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.push(listener)
  }
  write(data: string) {
    this.written.push(data)
  }
  kill() {
    this.killed = true
  }
  emit(data: string) {
    for (const listener of this.dataListeners) listener(data)
  }
  exit(exitCode: number) {
    for (const listener of this.exitListeners) listener({ exitCode })
  }
}

export interface SpawnCall {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

/** A manager over fake PTYs that records every spawn and every view it published. */
export function fakeLoginSessions() {
  const ptys: FakePty[] = []
  const spawns: SpawnCall[] = []
  const opened: string[] = []
  const published: LoginSessionView[] = []
  const manager = new LoginSessionManager({
    spawn: (command, args, options) => {
      spawns.push({ command, args, cwd: options.cwd, env: options.env })
      const pty = new FakePty()
      ptys.push(pty)
      return pty
    },
    openExternal: (url) => {
      opened.push(url)
    },
  })
  manager.subscribe((view) => published.push(view))
  return { manager, ptys, spawns, opened, published }
}
