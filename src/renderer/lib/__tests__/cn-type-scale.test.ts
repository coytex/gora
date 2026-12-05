import { expect, it } from "vitest"
import { cn } from "../utils"
it("keeps scale sizes next to text colours", () => {
  expect(cn("text-meta", "text-foreground")).toBe("text-meta text-foreground")
  expect(cn("text-body text-muted-foreground", "text-caption")).toBe("text-muted-foreground text-caption")
})
it("lets shadow-none and other shadows override the named shadows", () => {
  expect(cn("shadow-soft", "shadow-none")).toBe("shadow-none")
  expect(cn("shadow-float", "shadow-none")).toBe("shadow-none")
  expect(cn("shadow-soft", "shadow-float")).toBe("shadow-float")
  expect(cn("shadow-float", "shadow-lg")).toBe("shadow-lg")
  expect(cn("shadow-soft", "shadow-primary")).toBe("shadow-soft shadow-primary")
})
