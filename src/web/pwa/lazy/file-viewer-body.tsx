/** Lazy stand-in for features/file-viewer/components/file-viewer-body (web build): Monaco loads when a file is opened. */
import { Suspense, lazy, type ComponentProps } from "react"
import type { FileViewerBody as RealFileViewerBody } from "@/features/file-viewer/components/file-viewer-body"

const Real = lazy(() => import("@/features/file-viewer/components/file-viewer-body").then((module) => ({ default: module.FileViewerBody })))

export function FileViewerBody(props: ComponentProps<typeof RealFileViewerBody>) {
  return (
    <Suspense fallback={<div className="h-full w-full" aria-busy="true" />}>
      <Real {...props} />
    </Suspense>
  )
}
