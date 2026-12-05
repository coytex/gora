/**
 * «Дать доступ к папке»: the existing signed access request, for one folder only (`files.rw`, the mirror's Mac folder,
 * mode rw). The owner answers on the Mac, like for an agent's own request; the server never approves on his behalf.
 */
import { ExecutorDelegationSigner } from "../../../server/mac-executor/delegation-signer"
import { requestMacAccess } from "../../../server/mac-executor/tool"
import { getServerExecutorEndpoint } from "../trpc/routers/runtime-services"
import { MIRROR_TASK_PREFIX } from "./mac-port"

let profileIdOfServer = ""
export function setMirrorProfileId(profileId: string): void {
  profileIdOfServer = profileId
}

export async function requestMirrorFolderAccess(input: { deviceId: string; macRoot: string; projectId: string }): Promise<{ approved: boolean }> {
  const endpoint = getServerExecutorEndpoint()
  if (!endpoint) return { approved: false }
  const profileId = profileIdOfServer
  if (!profileId) return { approved: false }
  const runId = `mirror-${input.projectId}-${Date.now().toString(36)}`
  const signer = new ExecutorDelegationSigner({ identity: endpoint.identity, ledger: endpoint.ledger })
  const decision = await requestMacAccess(
    endpoint.clientFor(input.deviceId),
    signer,
    {
      profileId, ownerId: profileId, deviceId: input.deviceId,
      taskId: `${MIRROR_TASK_PREFIX}${input.projectId}`, runId, chatId: input.projectId,
      agent: { agentId: "gora-mac-mirror", engine: "gora", name: "Gora Mac mirror" }, lineageRoot: [runId],
    },
    { scopes: ["files.rw"], intent: `Write finished work of a mirror project into ${input.macRoot}`, fileRoots: [{ path: input.macRoot, mode: "rw" }] },
  )
  return { approved: decision.decision === "approved" }
}
