/**
 * Sub-chats an agent's Студия job will post its result note into. `projectOrchestrator.headlessRuns` lists them, so open
 * clients mirror the transcript while the job runs and show the note when it lands, as they do for a service job.
 * A module with no imports: the router reads it without loading the Студия agent, which registers itself when it is made.
 */
export interface LiveSubChat { chatId: string; subChatId: string }

let source: (() => LiveSubChat[]) | null = null

export function setStudioAgentLiveSource(next: (() => LiveSubChat[]) | null): void {
  source = next
}

export function activeStudioAgentSubChats(): LiveSubChat[] {
  try {
    return source ? source() : []
  } catch {
    return []
  }
}
