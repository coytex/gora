/**
 * «Запустить всё»: every item of the board that was not started becomes a project task of the project's main chat
 * (the same `project_tasks` create path agents use: each in its own version, independent ones together, the ones
 * that share files or name a prerequisite one after another).
 */
import { getPassport } from "../passport"
import { passportLines } from "../../../shared/passport"
import { getTaskByIdempotencyKey, ensureProjectChat, findActiveProjectChat } from "../project-orchestrator/repository"
import { runProjectTasksTool } from "../project-orchestrator/tools"
import { loadBoard, saveBoard } from "./store"
import { goalTaskKey } from "./view"

export async function launchGoal(projectId: string): Promise<{ ok: true; started: number } | { ok: false; error: string }> {
  const board = loadBoard(projectId)
  const todo = board.items.filter((item) => !item.taskKey)
  if (todo.length === 0) return { ok: true, started: 0 }
  const chat = findActiveProjectChat(projectId) ?? ensureProjectChat(projectId).chat
  const facts = board.questions.filter((q) => q.answer).map((q) => `${q.label} ${q.answer}`)
  const passport = passportLines(getPassport(projectId))
  const tasks = todo.map((item) => ({
    title: item.title.slice(0, 200),
    objective: item.objective,
    context: [
      `Goal of the owner: ${board.goal || "(not stated)"}.`,
      `Why this item matters: ${item.why}`,
      facts.length ? `Facts the owner gave: ${facts.join("; ")}.` : "",
      passport.length ? "The project passport (facts about the business) is in your instructions; use it, never invent a phone, address, price or link. If a fact is missing, leave a visible placeholder and declare the need with the passport tool." : "",
    ].filter(Boolean).join("\n"),
    scopePaths: item.scopePaths,
    dependsOn: item.dependsOn.map(goalTaskKey),
    idempotencyKey: goalTaskKey(item.key),
  }))
  const result = await runProjectTasksTool({ action: "create", tasks }, { chatId: chat.id })
  if (result.ok === false) return { ok: false, error: typeof result.error === "string" ? result.error : "Could not start the tasks." }
  let started = 0
  const fresh = loadBoard(projectId)
  for (const item of fresh.items) {
    if (item.taskKey) continue
    if (getTaskByIdempotencyKey(chat.id, goalTaskKey(item.key))) {
      item.taskKey = goalTaskKey(item.key)
      started += 1
    }
  }
  fresh.chatId = chat.id
  saveBoard(projectId, fresh)
  return { ok: true, started }
}
