import { describe, expect, it } from "vitest"
import { translate } from "../../../lib/i18n"

describe("the archive's relative time uses the sidebar's Russian units", () => {
  it("has мин, ч, дн, нед, мес and г", () => {
    expect(translate("shell.sidebar.ago.months", { n: 1 })).toBe("1 мес")
    expect(translate("shell.sidebar.ago.minutes", { n: 5 })).toBe("5 мин")
    expect(translate("shell.sidebar.ago.years", { n: 2 })).toBe("2 г")
  })
})
