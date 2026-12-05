/**
 * «Автоматизации» on the server: the runner with its real dependencies, hung
 * on the scheduler timer reminders already run (one timer for both), and the
 * webhook endpoint. Only the headless server starts it (src/server/main.ts):
 * that is where the profile and the agents live.
 */
import { EventEmitter } from "node:events"
import { isDemoMode } from "../demo"
import { registerSchedulerJob } from "../reminders/agent-runs"
import { createProbes, realProbeReaders } from "./probes"
import { createAutomationRunner, type AutomationRunner, type FinishedNotice } from "./runner"
import { reattachRun, startAutomationRun } from "./start-run"
import { getAutomationStore } from "./store"
import { createAutomationWebhookHandler } from "./webhook"

/** "changed": the list or a run changed (clients refetch). */
export const automationEvents = new EventEmitter()
automationEvents.setMaxListeners(100)

/** A finished run with «на телефон» on: wake the phones that are not connected now. */
function wakePhones(notice: FinishedNotice): void {
  if (!notice.automation.notifyMobile) return
  void import("../push").then(({ wakeDevices }) => wakeDevices()).catch(() => { /* a failed wake is not retried */ })
}

let runner: AutomationRunner | null = null

export function getAutomationRunner(): AutomationRunner {
  return (runner ??= createAutomationRunner({
    start: startAutomationRun,
    probes: createProbes(realProbeReaders()),
    reattach: reattachRun,
    onFinished: wakePhones,
    onChanged: () => automationEvents.emit("changed"),
  }))
}

let unregister: (() => void) | null = null

/** Server only. Demo mode never runs automations. */
export function startAutomations(): void {
  if (unregister || isDemoMode()) return
  unregister = registerSchedulerJob("automations", async () => { await getAutomationRunner().tick() })
}

export function stopAutomations(): void {
  unregister?.()
  unregister = null
}

export function createServerAutomationWebhook() {
  return createAutomationWebhookHandler({
    find: (token) => getAutomationStore().findByWebhookToken(token),
    fire: (id, context) => getAutomationRunner().fire(id, context),
  })
}
