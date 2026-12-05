import type { Messages } from "../../index"
import type { structureLook as source } from "../ru/structure-look"

export const structureLook: Messages<typeof source> = {
  look: {
    kind: { app: "App", endpoint: "Endpoint", module: "Module", table: "Table", service: "Service", queue: "Queue", unit: "Server", group: "Group", screen: "Screen", process: "Process" },
    planned: "planned",
    attention: "needs attention",
  },
}
