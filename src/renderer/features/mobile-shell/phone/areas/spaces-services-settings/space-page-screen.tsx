import { DiaryWorkspace } from "../../../../diary/workspace"

/**
 * A space page, full screen (mockup 15): the unchanged diary workspace, whose phone branch (diary/workspace.tsx) drops the
 * page tree and the tab strip and draws ✕, the page title, the AI chat button and «…». The page to show was put in
 * documentNavigationRequestAtom by useOpenSpacePage before this screen mounted.
 */
export function SpacePageScreen() {
  return <div className="gora-sp-pagehost" data-testid="space-page"><DiaryWorkspace /></div>
}
