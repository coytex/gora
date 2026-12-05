/** File stem of a screenshot: the caller's name made safe, else `screenshot-<time>`. */
export function createScreenshotName(name: string | undefined, now: Date = new Date()): string {
  const cleaned = (name ?? "").replace(/\.png$/i, "").replace(/[^\w\- ()]+/g, "_").replace(/^[_.\s]+|[_.\s]+$/g, "").slice(0, 80)
  return cleaned || `screenshot-${now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}`
}
