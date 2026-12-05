import { registerPhoneSheet } from "../../phone-registry"
import "./theme.css"
import { AgentsSheet } from "./agents-sheet"

// Area «sheets-theme»: the agents sheet of the pill (sheet 14). theme.css holds its styles, the dark pass and the density sweep.
registerPhoneSheet("agents", AgentsSheet)
