/**
 * Area «files»: the Files page on a phone. `files` is a folder (the bar stays), `files-viewer` is a file in the viewer or an editor
 * (full screen, the bar hides). Both mount the same workspace, which reads its folder / file from the stack entry
 * (files-steps.ts), so Back, ‹ and a reload walk folders and the viewer. The old section entry (`#/files`, openSection("files"))
 * is turned into the `files` screen by the legacy view (features/dashboard/files-view.tsx).
 */
import { lazy, Suspense } from "react"
import { registerPhoneScreen } from "../../phone-registry"
import { FILES_SCREEN, FILES_VIEWER_SCREEN } from "./files-steps"
import "./files-phone.css"

const Workspace = lazy(() => import("../../../../files/files-workspace").then((m) => ({ default: m.FilesWorkspace })))

function FilesScreen() {
  return <Suspense fallback={null}><Workspace mount="screen" /></Suspense>
}

registerPhoneScreen(FILES_SCREEN, { component: FilesScreen })
registerPhoneScreen(FILES_VIEWER_SCREEN, { component: FilesScreen, fullscreen: true })
