export interface PhoneAgentRow { projectId: string; projectName: string; chatId: string; chatName: string | null; state: "work" | "wait" }

/**
 * Runs the server reports as active that the project data does not already show as working: one row per project (or one for
 * Gora itself, whose chat is no project). `owner` maps every chat and task chat to its project.
 */
export function strayRunRows(
  runChatIds: readonly string[],
  shown: ReadonlySet<string>,
  owner: ReadonlyMap<string, { id: string; name: string }>,
): PhoneAgentRow[] {
  const rows = new Map<string, PhoneAgentRow>()
  for (const chatId of runChatIds) {
    const project = owner.get(chatId)
    const key = project?.id ?? ""
    if ((project && shown.has(project.id)) || rows.has(key)) continue
    rows.set(key, { projectId: key, projectName: project?.name ?? "Gora", chatId, chatName: null, state: "work" })
  }
  return [...rows.values()]
}
