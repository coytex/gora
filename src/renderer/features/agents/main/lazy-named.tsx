import { lazy, Suspense, type ComponentType } from "react"

/**
 * Code-split a named export (Suspense fallback null). Heavy panels — Monaco
 * file viewer, xterm terminal, diff renderer (shiki) and preview — load only
 * when first rendered instead of in the entry chunk. Refs are forwarded
 * (React 19 passes ref as a prop; lazy forwards it to the resolved component).
 */
export function lazyNamed<T extends ComponentType<any>>(load: () => Promise<T>): T {
  const LazyComponent = lazy(async () => ({ default: await load() }))
  const Wrapped = (props: any) => (
    <Suspense fallback={null}>
      <LazyComponent {...props} />
    </Suspense>
  )
  return Wrapped as unknown as T
}
