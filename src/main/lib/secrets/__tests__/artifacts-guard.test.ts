import { describe, expect, it } from "vitest"
import { denyReason, type GuardContext } from "../guard"

const ctx = (): GuardContext => ({
  cwd: "/srv/work/b",
  protectedDirs: ["/prof/data", "/prof/task-artifacts"],
  ownWritableDirs: ["/prof/task-artifacts/projB"],
  secretNames: [],
  home: "/home/x",
  scope: null,
})

describe("task artifacts folder", () => {
  it("is closed to other projects but open (read and write) to the owning project", () => {
    expect(denyReason("Read", { file_path: "/prof/task-artifacts/projA/chat1/shot.png" }, ctx())).toBeTruthy()
    expect(denyReason("Bash", { command: "ls /prof/task-artifacts/" }, ctx())).toBeTruthy()
    expect(denyReason("Bash", { command: "cat /prof/task-artifacts/projA/chat1/log.txt" }, ctx())).toBeTruthy()
    expect(denyReason("Read", { file_path: "/prof/task-artifacts/projB/chat2/shot.png" }, ctx())).toBeNull()
    expect(denyReason("Write", { file_path: "/prof/task-artifacts/projB/chat2/new.png", content: "x" }, ctx())).toBeNull()
    expect(denyReason("Bash", { command: "cp /tmp/a.png /prof/task-artifacts/projB/chat2/a.png" }, ctx())).toBeNull()
  })
})
