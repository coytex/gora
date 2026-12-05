/** At server start: every project's generations that were pending when the process stopped are polled again (state is in their meta.json). */
import { getDatabase, projects } from "../../db"
import { createLogger } from "../../log"
import { getDesignService } from "./service"

const log = createLogger("design-plugin-boot")

export async function resumeDesignJobsAtBoot(listRoots: () => string[] = () => getDatabase().select({ path: projects.path }).from(projects).all().map((row) => row.path).filter((path): path is string => !!path)): Promise<number> {
  let started = 0
  const service = getDesignService()
  for (const root of listRoots()) {
    try { started += await service.jobs.resumeRoot(root) } catch (error) { log.warn(`not resumed in a project: ${error instanceof Error ? error.message : String(error)}`) }
  }
  if (started) log.info(`resumed ${started} design generation(s)`)
  return started
}
