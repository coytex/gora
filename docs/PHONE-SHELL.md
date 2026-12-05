# Phone shell

The phone layout of Gora (the web version on a phone, under 768px). It is a shell AROUND the existing renderer: one navigation model, a
bottom bar, a sheet primitive and tokens. Tablet and desktop render exactly as before.

Code: `src/renderer/features/mobile-shell/` (`mobile-shell.tsx`, `viewport.ts`, `state.ts`, `mobile.css`) and
`src/renderer/features/mobile-shell/phone/` (the shell; areas live in `phone/areas/<area>/`).

## 1. The gate

`html[data-viewport="phone"]` is the one switch. `viewport.ts` writes it.

| Window | Class |
|---|---|
| browser, width <= 767 | `phone` |
| browser, 768-1023 | `tablet` (rail + drawer, unchanged) |
| browser, >= 1024 | `desktop` (unchanged) |
| Electron app, any width | never `phone`: a window narrower than 768 (its minimum is 720) is laid out as `tablet` |

Electron is `window.desktopApi` WITHOUT `window.goraWeb.web`. The web build installs a `desktopApi` shim (`src/web/desktop-api.ts`) and marks the page
with `goraWeb.web`, so `isElectronApp()` is false there. Use `usePhoneShell()` / `isPhoneShell()` (re-exported from `phone/index.ts`) in
components, and `html[data-viewport="phone"]` in CSS. Never test `window.innerWidth` yourself.

What the shell does on a phone:
- `MobileChrome` (rendered by `agents-layout.tsx`) draws `PhoneChrome`: the 4-tab bar, the agents pill, the sheet host.
- `ContentHost` wraps `AgentsContent` in `PhoneStage`. The desktop content stays MOUNTED the whole time and is only `hidden` while a tab
  root, a registered screen or a non-chat project segment is on top. A streaming chat is never torn down by navigation.
- The main sidebar stays mounted (its data hooks and the headless projects bridge live there) but is `display: none`. There is no drawer, no
  unfold button (`useSidebarFold().showUnfold` is false on phone), no «Ещё» sheet, no floating round agents button.

## 2. Navigation API

One stack of entries (`phone-model.ts`) in the atom `phoneNavAtom`; every step is ONE browser-history entry carrying the whole snapshot in
`history.state.goraPhone`, so system Back, the ✕/‹ buttons and a reload all walk the same stack. Import from `phone/index.ts`.

```ts
type PhoneEntry =
  | { kind: "tab"; tab }                                        // Главная, Чаты, Пространства, Сервисы
  | { kind: "chat"; tab }                                       // the Gora hub chat, full screen
  | { kind: "project"; tab; projectId; chatId|null; segment; sub? }   // project screen, segment row
  | { kind: "section"; tab; section }                           // a legacy section page (files, calendar, agents...) under the bar
  | { kind: "view"; tab; view: "settings"|"board"|"automations" }
  | { kind: "screen"; tab; id; params? }                        // a screen an area registered
```
`tab` is the bottom-bar tab the place belongs to (the bar highlights it).

| Call | Effect |
|---|---|
| `phoneNav.switchTab(tab)` | tap on the bar. Same root: nothing. Deeper in the tab: pops to its root in one jump. Other tab: a new step |
| `phoneNav.openHubChat()` | push the Gora chat |
| `phoneNav.openProject(id, { chatId?, segment? })` | push a project screen (chatId null = new-chat form) |
| `phoneNav.setSegment(seg)` | segment tap. chat -> other: push. other -> other: rewrite. other -> chat: pops the chat step |
| `phoneNav.pushProjectSub(sub)` | a sub-screen inside a segment (e.g. «Проект» -> Файлы); one history step |
| `phoneNav.openSection(section, tab?)` / `openView(view)` | push a legacy page |
| `phoneNav.openScreen(id, params?)` | push a registered screen |
| `phoneNav.push(entry)` / `replace(entry)` | raw |
| `phoneNav.back()` | system Back, programmatically |
| `phoneNav.leaveProject()` | the ✕ of the project screen: out of the project in one step from any segment or sub-screen (system Back still walks them one by one) |
| `phoneNav.close()` | the ✕ / ‹ of a screen. Same as Back; a deep-linked screen with nothing below goes onto its tab root |

Back order (all one mechanism): top sheet -> segment / sub-screen back to Чат -> leave the project -> previous screen / previous tab -> Главная.
Back at the bottom of the stack (Главная) leaves the page: that is the only exit. A deep link (`#/p/<id>/<chat>`, `#/files`) is opened ON TOP
of its tab root, so ✕/Back never exits the app. A navigation call made while a sheet is open REPLACES the sheet's history entry (Back skips it).

URL hashes: `#/home|chats|spaces|services`, `#/chat`, `#/p/<project>[/<chat|->[/<segment>[/<sub>]]]`, `#/files` (any section), `#/settings`,
`#/s/<screenId>?k=v`. `#token=` login links are never touched. A reload restores the stack from `history.state`; sheets do not survive it.

### Legacy bridge (`legacy-bridge.ts`)
The desktop views still read jotai atoms (`rootViewAtom`, `dashboardSectionAtom`, `desktopViewAtom`, `selectedProjectAtom`,
`selectedAgentChatIdAtom`, `selectedDraftIdAtom`, `showNewChatFormAtom`).
- stack -> atoms: the top `chat/section/view/project` entry writes them. A project entry is resolved to the project object by id.
- atoms -> stack: a legacy component that moves itself (a chat is created and opened, an «open memory» link, ...) becomes a push, a replace
  (same project, other chat) or a close (the project's chat went away) on the stack, so Back still walks it.
Do not write those atoms from phone code to navigate; call `phoneNav`. Reading them is fine.

## 3. Registry (extension points)

`phone-registry.ts`, imported through `phone/index.ts`. A later registration under the same key wins.

| Register | Where it shows |
|---|---|
| `registerPhoneTab("home"|"chats"|"spaces"|"services", Component)` | the tab root under the bar |
| `registerPhoneSegment("tasks"|"preview"|"changes"|"project", Component<{projectId, chatId, sub}>)` | project screen body (`chat` is the legacy chat view) |
| `registerPhoneProjectFrame(Component<{entry}>)` | the project header above the body |
| `registerPhoneScreen(id, { component<{params, entry}>, fullscreen? })` | `phoneNav.openScreen(id)`. `fullscreen` hides the bar (a viewer, a page) |
| `registerPhoneSheet(id, Component<{params, close}>)` | `openPhoneSheet(id, params)`: the shell wraps it in a PhoneSheet |

Registrations live in `phone/areas/<area>/register.ts[x]`; `phone/areas/index.ts` loads every one with `import.meta.glob`, so adding an
area adds no line to a shared file. Area CSS: a file next to `register.tsx`, imported from it (it loads after `phone.css`, so it can override tokens).

Bar and pill: hidden when the top entry is a `chat`, a `project`, or a `fullscreen` screen, and while the keyboard is up (`html[data-keyboard]`).
The pill «Агенты в работе · N» shows on tab screens when an agent works (N = chats in state `work`, from `usePhoneAgents()`, which reads the same
queries as «Рабочие проекты»); with nothing running but a chat waiting it reads «Ждут ответа · N». Tap opens the registered sheet `agents`.

## 4. Sheets

`PhoneSheet` (`phone-sheet.tsx`): drag handle, swipe-down to close (handle + header), a ✕, scrim tap, Escape, safe-area padding, focus trap with
focus return, `role="dialog" aria-modal`. Rows: `PhoneSheetRow` (52px).

```tsx
<PhoneSheet open={open} onOpenChange={setOpen} title="Модель"> ...rows... </PhoneSheet>
```
Each open sheet owns ONE history entry (`acquireSheetEntry` / `releaseSheetEntry` in `phone-nav.ts`; the snapshot's `sheets` counter). System Back
closes the top sheet first; closing by ✕/swipe/scrim goes through `history.back()` so there is never a stale entry. Several sheets stack.
Or register it once (`registerPhoneSheet`) and open it from anywhere: `const close = openPhoneSheet("agents", { ... })`.

### Menu adapter (Radix menus as sheets)
`usePhoneMenuProps()` + `<PhoneMenuChrome />` (`phone-menu.tsx`). A Radix content WRAPPER function runs even while the menu is closed, so the
history entry lives in `PhoneMenuChrome`, which is a CHILD of the content and mounts only while the menu is open:
```tsx
const sheet = usePhoneMenuProps()      // pure: { className: "gora-pm", contentProps: { "data-phone-menu": "" } } on phone, empty elsewhere
<Radix.Content className={cn(base, sheet.className)} {...sheet.contentProps}><PhoneMenuChrome />{children}</Radix.Content>
```
Wired: `components/ui/dropdown-menu.tsx`, `context-menu.tsx`, `popover.tsx` (opt out with `phoneSheet={false}`), `select.tsx`, `dialog.tsx`, `alert-dialog.tsx`. `command.tsx` and `hover-card.tsx` need nothing (cmdk has no dialog, Radix HoverCard ignores touch). The sheet look is `[data-phone-menu]` in `phone-sheets.css`. Closing dispatches Escape on the document, which is what Radix listens to. Not wired: overlays in feature code that are not these wrappers (`calendar-entry-dialog.tsx`, the composer's custom pickers); they need `usePhoneMenuProps({ dialog: true })` plus `<PhoneMenuChrome/>`.

## 5. Tokens (`phone-tokens.css`, phone gate only)

Sizes: `--phone-chat-text: 17px`, `--phone-body-text: 16px` (inputs are forced to >= 16px: no iOS zoom), `--phone-meta-text: 13px`,
`--phone-target: 44px`, `--phone-row: 52px`, `--phone-header-h: 48px`, `--phone-bar-h: 56px`, `--phone-pill-h: 36px`, `--phone-radius-card: 16px`,
`--phone-radius-sheet: 20px`, `--phone-gap: 12px`, `--phone-safe-top/bottom`.

Colour: the app's own variables (`--background --foreground --card --border --muted --muted-foreground --raised --panel --stage --primary ...`)
are REMAPPED under the phone gate: light = the mockup palette with Gora blue `#0034FF`; dark `html.dark[data-viewport="phone"]` = «Чернила»
(`#0E0E10` surface, `#FBFAF8` text, accent `#5F7FFF`). They are `!important` because the VS Code theme provider
(`lib/themes/theme-provider.tsx`) writes the same variables INLINE on `<html>`; consequence: a custom VS Code theme does not recolour the phone.
Use `hsl(var(--primary))` etc. in phone CSS; `--phone-soft`, `--phone-card`, `--phone-line` are the mockup's soft / card / line.

## 6. Rules for wave B

- Phone code is gated by `usePhoneShell()` or `html[data-viewport="phone"]`. Anything else must stay byte-identical on tablet/desktop.
- Never edit a SHARED file (below). Add your own file; register through the registry. If the shell is missing something, ask the integrator.
- UI text goes through `useT()`; your namespace is pre-registered (`phoneHome`, `phoneChat`, `phoneProject`, `phoneFiles`, `phoneServices`,
  `phoneSheets`; `phoneShell` is the shell's). ru in `shared/i18n/locales/ru/<ns>.ts`, en in `en/<ns>.ts`, no edit to `catalogs.ts`.
- Icons: only `renderer/icons/gora` (Home, MessageSquare, NotebookPen, LayoutGrid, ListTodo, TabPreview, TabChanges, TabDetails, X ...).
- Tests mock `../work-projects/use-work-projects-data` (it pulls tRPC) and `useT`; see `mobile-shell.test.tsx` for the pattern.
- The hub chat has no id (`kind: "chat"`); free conversations are not modelled in the stack yet (home-chats decides: a registered fullscreen screen).
- The bar is a flex child under the content; screens fill `.gora-phone-screen` (absolute, flex column). The legacy content is `.gora-phone-legacy`.

## 7. File ownership (wave B)

No two areas touch the same file. `phone/areas/<area>/` belongs to that area entirely.

| Area | Owns |
|---|---|
| **home-chats** | `phone/areas/home-chats/**` (Главная, Чаты list, search 16 as `registerPhoneScreen("search")`), `features/dashboard/hub-welcome.tsx|css`, `features/work-projects/**` (phone-only reuse), i18n `phoneHome` |
| **chat** | `phone/areas/chat/**`; phone branches in `features/agents/main/active-chat.tsx`, `chat-view-inner.tsx`, `chat-input-area.tsx`, `new-chat-form.tsx`, `isolated-message-group.tsx`, `isolated-messages-section.tsx`, `agent-user-message-bubble.tsx`, `message-action-buttons.tsx`, `agent-tool-row.tsx`, `agent-exploring-group.tsx`, `features/dashboard/hub-chat-view.tsx`; the model sheet 13 (`registerPhoneSheet("model")`); chat title row and the hub chat's ✕; i18n `phoneChat` |
| **project** | `phone/areas/project/**` (frame, segments Задачи/Превью/Изменения/Проект as registered components, sub-screens, `project-frame.css`); `features/dock/tabs/**`, `features/agents/ui/preview-viewport.tsx`, `features/terminal/**` (terminal blank fix), `features/changes/**`; i18n `phoneProject` |
| **files** | `phone/areas/files/**` (viewer screen, folder screens); `features/files/**`, `features/dashboard/files-view.tsx`; i18n `phoneFiles` |
| **spaces-services-settings** | `phone/areas/spaces-services-settings/**` (Пространства 09/15, Сервисы 10/20 with «Устройства и доступ» + badge, Настройки 12); `features/diary/**` (incl. the `gora-nav-button` page-tree P0 at `workspace.tsx:504`), `features/settings/**`, `features/dashboard/dashboard-header.tsx`, `calendar-view.tsx`, `calendar-entry-dialog.tsx`, `people-view.tsx`, `today*`, `growth/**`, `finance*`, `boards-view.tsx`, `features/kanban/**`, `features/automations/**`; i18n `phoneServices` |
| **sheets-theme** | `phone/areas/sheets-theme/**` (agents sheet 14 and the dark pass 17-20 as `theme.css`); `phone/phone-sheet.tsx`, `phone-menu.tsx`, `use-sheet-dismiss.ts`, `phone-sheets.css`; `components/ui/{dropdown-menu,context-menu,popover,select,dialog,alert-dialog,command,hover-card}.tsx`, `components/ui/__tests__`; the density / 44px target sweep (as CSS in its own `theme.css`); i18n `phoneSheets` |

### SHARED (no area edits these; changes go through the integrator)
`features/mobile-shell/mobile-shell.tsx`, `state.ts`, `viewport.ts`, `mobile.css`; `phone/phone-model.ts`, `phone-nav.ts`, `legacy-bridge.ts`,
`phone-registry.ts`, `phone-sheet-host.ts`, `phone-chrome.tsx`, `phone-stage.tsx`, `use-phone-agents.ts`, `use-phone-registry.ts`, `index.ts`,
`phone.css`, `phone-tokens.css`, `phone-shell.css`, `phone/areas/index.ts`; `features/layout/agents-layout.tsx`; `shared/i18n/catalogs.ts`
(pre-registered), `phoneShell` locale files.

Overlaps to coordinate (by data attribute, not by editing each other's files): the legacy chat title row (chat) sits under the project frame
(project): the frame carries `data-phone-project-head`, the stage `data-top="project"`, the screen `data-screen=<segment>`. `dashboard-header.tsx`
(spaces-services-settings) is used by Files' header too: files adds its own header component instead of editing it.
