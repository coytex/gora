# Dock layout engine: the D0 decision (dockview or flexlayout)

Date: 2026-11-18. Branch `feat/dock-layout-v2`. Spec: «резиновый режим проекта», branches D0 and D.

## Decision

**`dockview-react` 8.8.3**, pinned exactly (`dockview`, `dockview-core`, `dockview-react` all `8.8.3`, no caret).
`flexlayout-react` 0.11.2 stays the fallback. `dockview-enterprise` is never imported: a test
(`dockview-license.test.ts`) fails the build if it appears in `package.json` or in any source file.

## Why dockview

| Criterion | dockview 8.8.3 | flexlayout-react 0.11.2 |
|---|---|---|
| React 19 | peer `^16.8 ... ^19`, zero runtime dependencies in core | peer `^18 \|\| ^19` |
| Drag a tab to another group, split by dropping on an edge, resize by sash | built in (`moveTo`, edge drop targets, `proportionalLayout`) | built in |
| Serialize | `toJSON` / `fromJSON` of a documented tree | model JSON |
| Drop-target overlay and edge docking drawn by the library | yes, themeable by `--dv-*` variables | yes |
| Events the overlay needs (layout, active panel, panel visibility, group change) | all public | partly through model actions |
| Bundle, minified (esbuild, react external, CSS excluded) | **424 KB**, 99.5 KB gzip | 198 KB, 51 KB gzip |
| CSS | 160 KB raw (all themes; ours replaces the theme, see `dock-engine.css`) | 28 KB per theme |
| Floating and popout groups | present, switched off (`disableFloatingGroups`) | present |

The size difference is 226 KB minified (49 KB gzip) in an Electron renderer that loads from disk: no network cost, a few
milliseconds of parse time. It does not decide anything. What decides it is the editing model and the events: dockview
reports every layout, active-panel and visibility change as a public event, which is what the overlay layer needs to follow
a slot that moved without changing size.

The choice is cheap to reverse. Our own tree (`dock-layout-v2.ts`) is the saved form, not dockview's JSON, and only two
files know dockview: `dock-engine.tsx` and `dock-engine-convert.ts`. Moving to flexlayout means rewriting those two, with the
saved layouts, the migration and the tests untouched.

## Webview overlay compatibility (the `<webview>` must never reload while panels move)

Architecture, not luck: dockview draws only the geometry (groups, strips, sashes, drop targets). Every panel body is
rendered once into a stable DOM node (`DockPortalSource`) that lives in an overlay layer of the engine and is laid over
the empty slot of the group that shows its tab (`DockOverlaySlot`). Moving a tab, splitting a group, resetting the
layout, entering the narrow mode and switching chat all move or recreate the slot, never the node. Electron restarts a
webview's guest page when its element is reparented; the node is never reparented.

Automated check (jsdom, `dock-engine.test.tsx`, a real dockview instance):

- a tab moved to another group, then split off to the side: the node of «Превью» is never removed from the DOM, keeps its
  layer as parent, keeps its content element (same instance);
- an arrangement written from outside (another window, reset): content elements are the same instances;
- the narrow window (level C) shows one group and writes nothing, going back restores the saved arrangement;
- a chat without a working copy parks the tabs it cannot show and gets them back in the same group, or beside the same
  neighbour when the whole group went (`dock-layout-v2.test.ts`).

Drag: dockview's drop targets are drawn inside the group, under the overlay, and a drag over a `<webview>` never reaches
the host document. So while a tab is dragged the overlay nodes get `visibility: hidden` (the guest is not reloaded by
that, the same state as a hidden tab) and come back on `dragend`, `drop` or `pointerup`. During a sash drag the
nodes follow their slots on every animation frame (`placeAllOverlayNodes`), and on every dockview layout event.

## What was measured, and what was not

Measured here (server, no display):

- bundle sizes of both candidates (table above);
- DOM invariants listed above, including node identity across moves;
- dockview's grid convention (checked against `toJSON()` of a real instance, covered by round-trip tests).

**Not measured here, needs the Mac** (the server has no Electron display, and the owner's window is not touched):

- zero `did-start-loading` on the webview while dragging a tab, collapsing and resizing;
- frame/slot desync of at most 1 px per frame, at least 50 FPS while resizing;
- the feel of the HTML5 drag with the overlay hidden.

`scripts/dock-d0-probe.js` measures all three: paste it into the DevTools console of the Gora window (project chat with
«Превью» open), run `__dockProbe.start()`, drag tabs and sashes for ten seconds, then `__dockProbe.stop()` prints the
report. Pass criteria are the ones above. If the probe fails on «Превью» reloads or FPS, the fallback is flexlayout-react
(see above); nothing else changes.

The other D0 questions (CSS transform against `setZoomFactor` for the preview scale, `Overlay.setInspectMode` inside a
`<webview>`, `wc.debugger` with DevTools) belong to branches A and C, which own the preview host. They are not part of
the layout decision and are left open here.

## What the engine gives, and where the old dock stays

- The engine is the only dock. The flag «Свободная раскладка панелей» and the old `RightDock`, `DockHalf` and
  `DockSection` are gone (branch E). Before the engine has reported what it shows, the v1 model's own view stands in.
- `gora:dock:v2`: per project `{ v: 2, tree, rails, parked, chatSide, rev }`. `gora:dock:v1` is not written by the layout, so an
  older build keeps working. Open or closed, width, maximized and the narrow level stay in the v1 model; v2 decides only
  what is inside the dock area. A project the owner arranged with the old dock is derived from its v1 layout on read
  (every generation of v1 is already folded into the v1 store by `migrate.ts`).
- Several windows: writes are debounced (300 ms, at most one second late), every project layout carries `rev`, a `storage`
  event with a higher `rev` is applied and never written back.
- A damaged store or tree starts from the default, with a toast. A reset has an undo.
- The chat stays a column and can be on the left or the right (menu in the dock header). The chat as a draggable panel is
  branch G, after rails (E).

## Rails and the peek (branch E)

- Any group folds to a 36 px icon rail (the button in the group's header, or ⌘⌥\\ for the group in front). Its tabs leave
  `tree` and go to `rails` with the side of the dock the rail sits on and where the group sat (`at`: neighbour tab,
  edge, share). «Закрепить» puts the group back there; with the neighbour gone it takes a third below the rest. The last
  group cannot fold. Rails exist on both edges of the dock. A tab that does not apply to a chat stays on its rail, unseen.
- A click on an icon (or «Открыть X» for a folded tab) peeks the tab over the chat, next to the dock. Esc closes only the
  peek and the focus goes back to the icon; a click outside closes it too. The peek is only a frame: the tab's node is
  laid over its slot, so the preview webview is never reparented.
- The layers that lay tab bodies over their slots now live in a row-level host (`data-dock-overlay-host`, above the peek
  host), so a node can sit over the chat. The row, not the engine, owns them.
- In a narrow window (level C) every tab is shown in one group and the rails are hidden; the saved layout is untouched.
