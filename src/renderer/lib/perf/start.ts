/**
 * Side-effect module: `import "./lib/perf/start"` in App.tsx starts the
 * performance log of this window and keeps its view name current.
 */
import { desktopViewAtom, rootViewAtom } from "../../features/agents/atoms"
import { appStore } from "../jotai-store"
import { setPerfView, startPerfLog } from "./perf-log"

if (startPerfLog()) {
  const syncView = () => setPerfView(appStore.get(desktopViewAtom) ?? appStore.get(rootViewAtom))
  syncView()
  appStore.sub(desktopViewAtom, syncView)
  appStore.sub(rootViewAtom, syncView)
}
