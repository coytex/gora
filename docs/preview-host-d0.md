# Preview host: D0 measurements and decisions

Branch `feat/preview-v2`, step 1 (D0 gate for the preview, then the preview host). The dock-engine measurements of D0
(dockview slots, resize FPS) belong to the dock branch and are not covered here.

## How it was measured

`scripts/preview-d0.cjs` is an Electron main script: a window with a `<webview>`, a throwaway loopback server, the
debugger attached the way `PreviewHost` attaches it. It prints one JSON line (`D0_RESULT`).

Run on 2026-11-18, Electron 39.4.0 (Chromium 142), Linux under Xvfb in a throwaway container, with OS-level mouse
events from `xdotool` (the only way to exercise the compositor hit test; `webContents.sendInputEvent` on the host
window does not reach a `<webview>` guest). To repeat, on the Mac or anywhere with a display:

    npx electron scripts/preview-d0.cjs

Not measured (needs the Mac): text sharpness of a scaled frame, IME composition inside a scaled webview, trackpad
pinch. The decisions below say what to watch for on the Mac.

## Results

| # | Question | Result |
|---|---|---|
| M1 | Raw CDP network events | `Authorization` (request) and `Set-Cookie` (response) are present in the raw events. Entries must be built from an allowlist. |
| M2 | `Emulation.setDeviceMetricsOverride` 390x844, DPR 3, mobile | `innerWidth` 390, `innerHeight` 844, `devicePixelRatio` 3, `(max-width:400px)` matches. Without a viewport meta tag a mobile page lays out at 980 px, as on a real phone. |
| M3 | `Overlay.setInspectMode` with CDP mouse at 390x844 | Resolves the right element (`a`). |
| M4 | Real mouse through a CSS `transform: scale(0.5)` wrapper | Host point (25, 55) reaches the page as (50, 110) on element `a`: hit testing is exact. `Overlay.setInspectMode` driven by the same real mouse resolves `a`. |
| M5 | `webContents.setZoomFactor(0.5)` under emulation | `innerWidth` stays 390: zoom does nothing to the emulated viewport; the same click lands at (25, 55) on no element. Not usable. |
| M6 | `scale` field of `setDeviceMetricsOverride` | `innerWidth` 390, visual viewport scale 1: ignored for the webview. Not usable. |
| M7 | DevTools and the debugger together | `openDevTools({mode:'detach'})` does not detach our debugger; CDP keeps working while DevTools is open and after it closes. No conflict. |
| M8 | `did-start-loading` while the frame is resized, hidden with `display:none`, shown, moved | 0 loads. Reparenting the `<webview>` node destroys the guest (`Object has been destroyed`): the page is lost, as the spec assumed. |

## Decisions

1. **Scale with CSS `transform: scale()` on a wrapper around the webview** (`ViewportFrame` in
   `preview-viewport.tsx`). The webview element is the real device size (w x h CSS px) and the wrapper is sized to
   w*s x h*s. `setZoomFactor` and the emulation `scale` field are not used (M5, M6). Watch on the Mac: blur at
   non-integer scales and IME; if either is bad, the fallback is to render the frame at scale 1 and offer only
   "fit" steps of 100/75/50 as emulated sizes.
2. **The element picker (branch C) uses `Overlay.setInspectMode`**, not an injected script (M3, M4). Highlight and
   hit-test were right at 390x844 and through the 50% transform. The label must be positioned with the same
   scale factor.
3. **No `PREVIEW_BUSY_DEVTOOLS` state.** DevTools and the debugger coexist (M7), so agent tools stay available while
   DevTools is open. The host still handles `detach`: it emits `detached` and the toolbar disables the console.
4. **The webview must never be remounted to change the viewport** (M8). One element tree for every viewport mode;
   only styles change. Moving the preview between dock slots must go through the slot-and-overlay design of the
   dock branch.
5. **Entries are text built from an allowlist.** Response headers kept: `content-type`, `content-length`,
   `cache-control`, `location` (redacted). No request headers, bodies or cookies are kept at all (M1).
6. **Keys.** `⌘⇧C` is taken (Open in: copy path, `open-in-button.tsx`), so the element picker is `⌘⇧E`. `⌘⌥P`
   (toggle preview) is free; `⌘⌥1..9` are used by the registry but `⌘⌥P` is not. The guest forwards
   `⌘⌥P`, `⌘⇧E`, `Esc`, `⌘+`, `⌘-`, `⌘0` through `before-input-event`; this branch only acts on the zoom keys, the
   others are emitted as `hotkey` events for the dock and picker branches.
7. **Per-project session.** The partition is `persist:preview:<projectId>` (a chat without a resolvable project
   falls back to `persist:preview:chat-<chatId>`). The old shared `persist:preview` session is no longer used by
   previews; cookies stored there are not migrated.

## What this branch built

- `src/main/lib/preview-host/` (`host`, `buffers`, `urls`, `guard`, `registry`), `routers/preview-host.ts`
  (`previewHost.*`, desktop-local), `windows/preview-webview-guard.ts` (`will-attach-webview`, guest policy).
- Renderer: `local-preview.tsx` split into `preview-toolbar`, `preview-viewport`, `preview-console-drawer`,
  `preview-servers-menu`, `preview-empty-states`, `use-preview-host`; the four dead components, their atoms and
  `agents/constants.ts` are removed.
- Container queries by hand: the toolbar switches layout at 368 px and the viewport row moves into the menu below
  520 px, measured with a `ResizeObserver` (the dropdown content is portalled out of any CSS container).
- Viewport state is stored per chat in `localStorage` (`agents:previewViewports`) and the last ten addresses in
  `agents:previewHistory`; the dock's chat record is not touched in this step.

## Manual smoke on the Mac (not CI)

1. Open a project chat, start the preview, open a dev server: the page loads, no `allowpopups`.
2. Phone: `window.innerWidth === 390` in DevTools; rotate gives 844; zoom 50% keeps clicks on the right element.
3. `console.error('x')` in the page: the badge shows 1, "Консоль" shows the line, no proxy address is visible.
4. Hard reload (Shift-click) reloads without the cache; "Очистить данные сайта" empties the project's session.
5. `window.open('https://example.com')` from the page asks before opening the browser; `window.open('/x')` stays in
   the tab.
