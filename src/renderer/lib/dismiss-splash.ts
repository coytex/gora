/**
 * The static loading splash in index.html fades out once React has rendered, but a node that is only
 * transparent keeps its 60 fps pulse animation (and a full-window fixed layer) alive for the whole session.
 * Remove it after the fade so an idle window costs nothing.
 */
export const SPLASH_FADE_MS = 150
const MAX_WAIT_FRAMES = 600

export function dismissSplash(doc: Document = document): void {
  let frames = 0
  const waitForContent = () => {
    const root = doc.getElementById("root")
    if (root && root.childElementCount === 0 && frames++ < MAX_WAIT_FRAMES) {
      requestAnimationFrame(waitForContent)
      return
    }
    setTimeout(() => {
      for (const node of Array.from(doc.querySelectorAll(".loading-container"))) node.remove()
    }, SPLASH_FADE_MS + 50)
  }
  waitForContent()
}
