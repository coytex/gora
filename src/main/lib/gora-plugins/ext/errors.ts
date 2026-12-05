import { type ExtErrorReason } from "../../../../shared/plugin-ext"

/** A failure of the plugin screens with a reason code only: the screen maps the code to its own Russian text. */
export class ExtError extends Error {
  constructor(readonly reason: ExtErrorReason, detail = "") {
    super(detail ? `${reason}: ${detail}` : reason)
    this.name = "ExtError"
  }
}
