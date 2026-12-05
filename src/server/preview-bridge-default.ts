/** Production wiring of the preview bridge: the capability service as transport, the profile database for projects, the preview port registry and runner. */
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../main/lib/db"
import { getPreviewPorts } from "../main/lib/preview"
import { getPreviewRunner } from "../main/lib/preview-runner"
import { requestAgentSnap } from "../main/lib/preview-results/agent-snaps"
import { createFileShotStore, createPreviewBridge, type MacPreviewTransport } from "./preview-bridge"

export function createDefaultPreviewBridge(transport: MacPreviewTransport) {
  return createPreviewBridge({
    transport,
    projectOf: (chatId) => {
      const row = getDatabase().select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()
      return row?.projectId ? { projectId: row.projectId } : null
    },
    projectPorts: async (projectId) => (await getPreviewPorts().listForProject(projectId)).map((entry) => entry.port),
    runner: {
      status: (projectId) => getPreviewRunner().status(projectId, { viewing: true }),
      start: (projectId) => getPreviewRunner().start(projectId),
      stop: (projectId) => getPreviewRunner().stop(projectId),
      logs: (projectId, lines) => getPreviewRunner().logs(projectId, lines),
    },
    shots: createFileShotStore(),
    desktopSnap: (chatId, input) => requestAgentSnap({ chatId, path: input.path, width: input.width }),
  })
}
