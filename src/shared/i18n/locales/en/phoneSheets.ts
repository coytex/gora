/** English strings of the phone area «sheets-theme». */
import type { Messages } from "../../index"
import type { phoneSheets as ru } from "../ru/phoneSheets"

export const phoneSheets: Messages<typeof ru> = {
  agents: {
    title: "Agents at work",
    empty: "Nobody is working and nobody is waiting for an answer",
    waiting: "waiting for an answer",
    waitFor: "waiting {age}",
    age: { min: "{n} min", hour: "{n} h", day: "{n} d" },
    doneAt: "finished at {time}",
    reply: "Reply",
    stop: "Stop",
    finished: "Finished lately",
    all: "All agents and roles",
  },
}
