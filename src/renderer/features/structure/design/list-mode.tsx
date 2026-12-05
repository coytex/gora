import { DesignList } from "../design-list"
import type { DesignModeViewProps } from "./registry"

/** The view a mode shows until its own folder fills it in: the existing design list. */
export function DesignListMode({ projectId }: DesignModeViewProps) {
  return <DesignList projectId={projectId} />
}
