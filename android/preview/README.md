# Android UI development preview

Run `npm run preview:ui` in `mobile/`, then open `http://127.0.0.1:3112`.
Available starting screens: `?screen=home`, `tasks`, `chat`, `telegram`, `services`, and `login`; the UX redesign has `chats` (the merged list), `project`, `tasks` (the project's «Задачи» tab), `taskchat`, `taskchat-done`, `newchat`, `hub`, `people` (see main.tsx for the full list). QA renders of them at 360x800 and 320x640 with a larger font are in `qa-shots/mobile-tasks-ux/`.
The preview renders the actual `App` and React Native screen components in a 400px shell using React Native Web. Starting-screen navigation clicks the real accessible tabs from the preview entry point; production components contain no preview hooks.

This is a local interface demonstration, not an Android emulator, APK build, or phone acceptance test. Native call media, Android permissions, secure storage, browser authentication, and APK installation require separate device verification.

The Vite configuration aliases only the preview to a fixture native bridge and a facade that reexports React Native Web. The facade supplies fixture-only Android permissions and a visible confirmation dialog because React Native Web does not implement these APIs. Metro and the Android application continue using `src/native.ts` and React Native. All fixture data is fictional; domains use `.invalid`. The bridge has no HTTP transport, account credentials, or actual sign-in. Writes, Telegram deduplication, call phases, and update states remain in bounded memory and reset when the page reloads. The login button opens only the fictional fixture session regardless of the entered address.

All 12 built-in modules and a custom contacts collection use the actual catalog and native screen components. Generic module descriptions come from the production manifest generator with a fictional owner permission set. Fixtures include task project/column/card navigation, goals and key results, document folders and versions, drawings and map canvases, expenses, media, vault accounts, and Game Studio subsections. File upload/download/open actions return fictional file metadata and display a notice; no personal file is selected or transferred. Vault codes are fixed demonstration values, and transaction controls change local fixture state only.

`npm exec vite build` checks the web bundle; its output in `.preview-dist/` is temporary and is not part of the Android release.

## Shared UI kit (plan «Gora Mobile 2.0», foundation)

`?screen=kit-<id>&theme=light|dark` renders one piece of the shared kit instead of the whole app (`preview/kit.tsx`, list in `preview/kit-screens.ts`):
`kit-hairrows`, `kit-state-loading`, `kit-state-empty`, `kit-state-error`, `kit-state-offline`, `kit-state-noaccess`, `kit-state-noaccess-path`, `kit-state-refresh`,
`kit-sheet`, `kit-actionsheet`, `kit-confirm`, `kit-segments`, `kit-roll`, `kit-enter`, `kit-toast`, `kit-toast-error`, `kit-result`, `kit-result-viewer`,
`kit-icons`, `kit-dots`, `kit-narrow` (320 dp) and `kit-reduced` (Reduce motion on). `&role=viewer` pretends the phone is a viewer.

## Shell and Главная (plan «Gora Mobile 2.0», stream 1, part 2)

Screens of the whole app, driven by clicks on the real tabs and rows (`preview/main.tsx` lists the steps; sheets and menus are portals, the driver looks at the whole page):
`home` (nine rows wait: three shown, «Все 9»), `home-three`, `home-one`, `home-empty` (nothing waits, no agents, no pill), `home-expanded`, `home-offline` / `home-server` / `home-connecting` (the strip under the date and the avatar dot), `home-viewer` (role «только просмотр»: the composer is a locked line),
`home-attach` (the paperclip sheet), `chats-pill` (the pill on another root), `agents` (the list of agents A05), `agents-stop` (inline «Остановить задачу»), `agents-viewer`,
`waiting` (A02: chips of projects, questions, versions), `waiting-empty`, `waiting-viewer`, `alltasks` (A03), `taskmenu` and `taskmenu-failed` (A06 by a long press).
Extra query parameters: `&w=320` (a 320 dp phone), `&font=1.5` (pretend the system font is 150%: two-line rows, the pill reduced to the mark and the number), `&role=viewer`.

## «Чаты» (plan «Gora Mobile 2.0», stream chat, part 1)

`chats` (Gora, projects, conversations, one answering with a pulsing dot, a long name), `chats-pinned` (a pinned project and conversation rise with the pin in their line), `chats-search` (the field under the header, the filter «Проект: Все»), `chats-filter` (its sheet),
`chats-empty`, `chats-error`, `chats-offline` (the strip says it, the list shows what it has or «Нет связи»), `chats-noaccess` (role without chats), `chats-viewer` (no «+»), `chats-select` / `chats-select-two` / `chats-rename` (selection mode, the panel, the field in the row), `chats-select-viewer` (only «Закрепить»), `chats-project-menu` (A13).
`newchat` (the «Создать» sheet on «Беседа»), `create-chat-branch` (Git branch row opened, search over ten branches), `create-project`, `create-project-git`.
`archive`, `archive-empty`, `archive-viewer`, `archive-select`, `archive-delete` (the confirmation with «Удалить навсегда»), `archive-chat` (an archived conversation with «В архиве · Восстановить»).
`&w=320` and `&font=1.5` apply as everywhere.

## Беседа (plan «Gora Mobile 2.0», stream chat, part 2)

Every id opens a conversation through the real tabs and rows; `&w=320`, `&font=1.5`, `&theme=dark` apply as everywhere, `&role=viewer` (or an id with `viewer`) pretends the phone only reads.
Menu and search: `chat-menu` (free conversation: Найти, Ответвления · 3, MCP, Лимиты, Экспорт, Переименовать, В архив), `chat-menu-hub` (with «Личность»), `chat-menu-task` (the task's own rows after the common ones), `chat-menu-viewer`, `chat-search`, `chat-search-hits` (the field is filled by the driver: «2 из N»), `chat-search-none`.
Ответвления: `chat-branches`, `chat-branches-row` (a long press opens «Переименовать» and «Удалить» in the row). Message: `chat-message-menu` (two groups), `chat-speaking` (the mini-player «Озвучивание · Остановить»).
Cards above the composer: `chat-approval` («Разрешить?»), `chat-approval-elsewhere` (the server cannot take the answer: «Агент ждёт одобрения на другом устройстве»), `chat-approval-viewer`, `chat-cards` («ещё 2») and `chat-cards-next`, `chat-question` (with «Свой ответ…»), `chat-question-expired`, `chat-plan` and `chat-plan-open` («Собрать по плану», «Изменить»).
States: `chat-viewer` (the composer is the lock line), `chat-archived` (the composer is «В архиве · Восстановить»), `chat-limits` (the chip «Лимит 92%») and `chat-limits-sheet`, `chat-long` (the banner for a chat too long to load), `chat-files` (file cards with «Открыть» and «Сохранить»).
The MCP and «Все лимиты» rows show because the preview registers stub pages (`cross-routes`); in the app they appear once the settings stream registers its pages.

## Project screen (plan «Gora Mobile 2.0», stream «project», part 1)

`?screen=<id>&theme=light|dark` (`&w=320`, `&font=1.5`, `&role=viewer` work as above). `project-five` (five segments with dots; «Превью» and «Изменения» are the real panes), `project-nofolder` (no folder on the server: three segments and the line), `project-nogit`, `project-noaccess`;
Задачи: `tasks`, `project-tasks-bg` (Фоновые and the queue line), `project-tasks-empty`, `project-tasks-viewer`, `project-bg-sheet`, `project-bg-shell`;
Проект: `project-hub`, `project-hub-viewer`, `project-mcp` / `-missing` / `-empty` / `-error` / `-viewer`, `project-plan`, `project-plan-viewer`, `project-results` / `-decided` / `-empty` / `-viewer`, `project-passport` / `-schema`, `project-goal` / `-none` / `-inspecting` / `-clear`, `project-settings` / `-viewer` / `-delete` / `-delete-busy`.

## Changes, git and project files (stream «project», part 2: B12–B17, B21–B22)

Data: `preview/git-fixtures.ts` (the screen id picks the case). Same query parameters as above.
Изменения: `changes` (files with +N −M, the commit bar), `changes-empty`, `changes-error`, `changes-old` (a server without the procedure), `changes-many` (42 files, «Показать ещё»), `changes-long` (long paths), `changes-merge` (merge in progress), `changes-viewer`, `changes-more` (the «…» menu), `changes-rowmenu` (long press), `changes-discard` (dialog);
Diff: `changes-diff`, `changes-diff-new`, `changes-diff-deleted`, `changes-diff-binary`, `changes-diff-empty`, `changes-diff-menu`, `changes-diff-viewer`, `changes-diff-next`;
Sheets: `changes-commit`, `changes-git`, `changes-git-update`, `changes-git-force` (dialog), `changes-noremote`;
Ветка и PR: `changes-branch-pr`, `changes-pr-open`, `changes-pr-conflict`, `changes-pr-merged`, `changes-nogithub`, `changes-branch-viewer`;
История: `changes-history`, `changes-history-open`, `changes-history-commit-diff`, `changes-history-empty`;
Файлы проекта: `pfiles`, `pfiles-src`, `pfiles-deep`, `pfiles-empty`, `pfiles-denied`, `pfiles-error`, `pfiles-old`, `pfiles-search`, `pfiles-menu`, `pfiles-menu-viewer`, `pfiles-rename`, `pfiles-delete`;
Файл: `pfile-code`, `pfile-md`, `pfile-md-source`, `pfile-image`, `pfile-binary`, `pfile-pdf`, `pfile-big`, `pfile-viewer`.

## Превью (B05–B10, stream «project», part 3)

Data: `preview/preview-fixtures.ts` (the screen id picks the case); the window is an iframe with a made-up site (`preview/preview-site.tsx`, swapped in for `src/components/PreviewWebView.tsx` by `vite.config.ts`; the real window is a native WebView, so the page itself, HMR and the proxy are checked on a phone). Same query parameters as above.
Окно: `pv-main` (the site runs, one port), `pv-tablet`, `pv-laptop`, `pv-landscape` (the emulated window scaled by width), `pv-problem` (the site does not answer: «Сайт не отвечает на :5173»), `pv-edit` (the address is being edited), `pv-full` (на весь экран);
Состояния: `pv-stopped`, `pv-untrusted` (рецепт не доверенный), `pv-starting` (шаги), `pv-failed`, `pv-nosite`, `pv-error`, `pv-old` (сервер без процедуры), `pv-proxy-error`, `pv-viewer-stopped`, `pv-viewer-nostatus` (server without S2), `pv-viewer-version`;
Листы: `pv-run-sheet` (B06), `pv-run-sheet-ports`, `pv-run-sheet-noports`, `pv-run-sheet-log`, `pv-run-sheet-starting`, `pv-run-sheet-failed`, `pv-run-sheet-stopped`, `pv-run-sheet-viewer`, `pv-run-sheet-offline` (нет связи, «Повторить»), `pv-menu` (B08, со строкой «Снимок»), `pv-size` (размер окна), `pv-clear` (диалог);
Версии (B09): `pv-version` (Было | Стало и решение), `pv-copies`, `pv-copies-menu`, `pv-version-working`, `pv-madeup`, `pv-conflict`, `pv-maindirty`, `pv-accept`, `pv-reject` (тост «Отменить»), `pv-reject-old` (диалог), `pv-rework` (лист), `pv-rejected`.

## Терминал (stream «project», part 4: B23)

Page: `src/screens/project/TerminalScreen.tsx` (from the «Проект» hub row «Терминал»); logic and the session object: `src/gora/terminal.ts`; xterm.js, its fit addon and the page that talks to the app are bundled in `android/app/src/main/assets/terminal/` (no network). The preview serves that folder at `/terminal` and shows it in an iframe (`TerminalView.web.tsx`); fixtures: `preview/terminal-fixtures.ts` (a coloured shell with history, typing is echoed).
`?screen=` ids: `term` (live session), `term-connecting`, `term-ended` («Сеанс завершён», «Начать заново»), `term-offline` (the link drops after a second; input gives «Нет связи»), `term-error`, `term-old` (server without `terminal.*`), `term-readonly` (role reads, keys and «Вставить» disabled, the line «Этот телефон только читает»), `term-none` (reads, no session behind the pane), `term-noaccess` (the server refuses the stream), `term-select` (a selection and the floating «Копировать», set by the fixture), `term-menu`, `term-menu-readonly`, `term-kill` (dialog), `term-font` (three steps). `&w=320&font=1.3` gives about 30 columns.

## Настройки (plan «Gora Mobile 2.0», stream settings, part 1)

The avatar opens the root; each id walks down by the labels of the rows (`preview/main.tsx`), data in `preview/settings-fixtures.ts`.
Root: `settings`, `settings-problem` (the connection problem row), `settings-offline`, `settings-viewer`, `settings-closed` (a role without the Настройки area), `settings-search` / `-model` / `-project` / `-empty` (the field is filled by the driver).
Groups and phone pages: `settings-server`, `settings-server-page`, `settings-thisphone`, `settings-security`, `settings-appearance`, `settings-notifications`, `settings-voice`, `settings-about`.
Models and providers: `models`, `models-picker`, `models-none`, `models-viewer`, `providers`, `providers-viewer`, `provider` (Claude), `provider-key` (the key sheet), `provider-kimi`.
Behaviour and extensions: `behavior`, `behavior-wait`, `behavior-viewer`, `extensions`, `extensions-viewer`.
MCP: `mcp`, `mcp-empty`, `mcp-legacy` (a server without S1, the owner's fallback), `mcp-oldserver` (the same for a role that is not the owner), `mcp-error`, `mcp-offline`, `mcp-server` / `-auth` / `-failed` / `-notchecked` / `-plugin` / `-codex`, `mcp-form`, `mcp-form-http`, `mcp-form-paste`, `mcp-form-edit`.
Extra query parameters as before: `&w=320`, `&font=1.5`, `&role=viewer`, `&theme=dark`.

## Настройки, часть 2 (stream settings: входы, эндпоинты, ACP, лимиты, расширения)

Data in `preview/extensions-fixtures.ts`; the screen id picks the situation. Same extra parameters: `&w=320`, `&font=1.5`, `&role=viewer`, `&theme=dark`.
Sign-ins (C16): `login-claude` (link, host, field for the code of the browser), `login-codex` (device code in groups), `login-error`, `login-success`, `login-resume` (the row «Идёт вход… Продолжить» on the provider page), `login-kimi-install` (install on the server).
Endpoints (C17): `endpoint-new`, `endpoint-edit` (local), `endpoint-cloud` (key stored), `endpoint-models` (new endpoint saved, models listed), `endpoint-none`, `endpoint-warning`, `endpoint-empty`, `endpoint-viewer`.
External agents (C18, C19): `acp`, `acp-empty`, `acp-templates`, `acp-new`, `acp-agent` (the check says what the agent offers), `acp-gemini` (needs sign-in), `acp-viewer`.
Limits (C20): `limits`, `limits-blocked`, `limits-empty`, `limits-error`, `limits-offline`.
Skills and commands (C29–C31): `skills`, `skills-commands`, `skills-empty`, `skills-offline`, `skills-viewer`, `skill-editor`, `skill-new`, `skill-plugin` (read-only), `skill-command`, `skill-install`, `skill-install-exists`.
Own agents (C32, C33): `ownagents`, `ownagents-empty`, `ownagents-viewer`, `agent-editor`, `agent-new`, `agent-tools`, `agent-plugin` (read-only).
Plugins (C34, C35): `plugins`, `plugins-empty`, `plugins-fail` (a write fails and the switch goes back), `plugins-viewer`, `plugins-offline`, `plugin`, `plugin-empty`.
MCP (C26–C28): `mcp-rules`, `mcp-rules-projects`, `mcp-rules-key`, `mcp-approvals`, `mcp-oauth`, `mcp-oauth-error`, `mcp-oauth-begin-fail`, `mcp-oauth-paste`.
The preview has no loopback receiver (N2 is native): the OAuth sheets run on the paste fallback.

## Настройки, часть 3a (stream settings: сервер и устройства, безопасность, О Gora)

Data in `preview/server-fixtures.ts` (devices, the log of access, tokens, the Mac, updates of the server) and `preview/server-native.ts` (the updater of the app, the wake-word setting and the lock-screen key). The screen id picks the situation. Extra parameters as before: `&w=320`, `&font=1.5`, `&role=viewer`, `&theme=dark`. Ids that contain `viewer` pretend the role «Только просмотр» (no devices, no Mac, no settings), ids that contain `readonly` a custom role that reads devices, the Mac and settings and changes nothing; `offline` in an id is the phone without a link. The `updates-*` and `about-*` ids pretend the phone runs on Android (the updater is Android only).
Server (C01, C02): `settings-server`, `server-group-viewer`, `server-group-offline`, `settings-server-page`, `server-offline`, `server-problem`, `server-mismatch`, `server-none` (no other servers), `server-check` (the answer time), `server-switching` (the overlay waits for the server), `server-forget`.
Devices (C06–C09): `devices`, `devices-empty`, `devices-revoked`, `devices-legacy` (a server without `runtime.access.overview`: the bare list), `devices-error`, `devices-offline`, `devices-readonly`; `device` (MacBook), `device-phone`, `device-role`, `device-confirm-self`, `device-confirm-owner`, `device-custom` (the nine rights), `device-rename`, `device-revoke`, `device-sessions`, `device-readonly`, `device-offline`, `device-self`, `device-self-disconnect`, `device-self-single` (the only owner), `device-self-viewer` (reduced); `access-log`, `access-log-more`, `access-log-tokens`, `access-log-empty`, `access-log-error`, `access-log-device`; `tokens`, `tokens-empty`, `tokens-error`, `tokens-readonly`, `tokens-new`, `tokens-created`, `tokens-sheet`, `tokens-revoke`.
Security and the Mac (C49, C50): `settings-security`, `security-locked-off`, `security-locked-wait`, `security-locked-unsupported`, `security-offline`, `security-viewer`; `mac`, `mac-request`, `mac-off`, `mac-disabled`, `mac-empty`, `mac-error`, `mac-old`, `mac-readonly`, `mac-offline`, `mac-stop`.
О Gora (C52–C54, C03): `settings-about`, `about-update`, `about-readonly`, `about-viewer`, `about-oldserver`, `about-offline`, `about-support`; `server-updates`, `server-updates-empty`, `server-updates-error`, `server-updates-readonly`, `server-updates-channel`, `server-updates-fail`; `updates`, `updates-available`, `updates-downloading`, `updates-ready`, `updates-unsupported`, `updates-error`, `updates-offline`, `updates-channel`.

## Настройки, часть 3b (stream settings: голос и ассистент, уведомления, календарь, внешний вид)

Data of the phone in `preview/phone-native.ts` (what the native module answers), of the server in `preview/phone-fixtures.ts`, the ids in `preview/phone-screens.ts`; the id picks the situation. Same extra parameters: `&w=320`, `&font=1.5`, `&role=viewer`, `&theme=dark`. `-readonly` is a role that may only read the settings, `-offline` has no link.
Голос и ассистент (C36): `voice-group`, `voice-group-offline`, `voice-group-viewer`, `voice-group-assistant-held`.
Озвучивание и распознавание (C37, C37a): `voice-speech`, `-nomodel`, `-modelerror`, `-downloading`, `-noserver`, `-viewer`, `-barge`, `-offline`; the voice: `voice-picker`, `voice-picker-preparing`.
Голос на сервере (C38): `voice-server`, `-nokeys`, `-key`, `-key-set`, `-more`, `-engine`, `-readonly`, `-error`, `-offline`.
Свои голоса (C39, C40): `clones`, `clones-empty`, `-full`, `-error`, `-offline`, `-readonly`, `-menu`, `-menu-readonly`; `clone-record`, `clone-checked`, `clone-noisy`, `clone-ready`, `clone-created` (a file is picked instead of recording: the recording itself needs the native events).
Словарь (C41): `vocab`, `-empty`, `-missing` (a server without the procedures), `-error`, `-offline`, `-readonly`, `-add`, `-expanded`, `-search`.
«Окей, Гора» (C42): `wake`, `-off`, `-paused`, `-nomodel`, `-nopermission`, `-test`.
Уведомления и напоминания (C44, C45): `notify`, `-blocked`, `-quiet-off`, `-time`, `-offline`; the sheet of the push channel: `notify-push`, `-push-none`, `-push-pick`, `-push-failed`, `-push-wait`.
Календарь телефона (C47): `calendar`, `-off`, `-noaccess`, `-error`, `-offline`, `-picker`, `-nogora`, `-disable`.
Внешний вид (C46): `appearance`, `-widgets-none`, `-viewer`, `-readonly`, `-offline`.
The dev server is slow on the first load (the driver gives a screen 20 s): look at `npm run preview:build` + `vite preview` instead.

## Сервисы, часть 2 (plan «Gora Mobile 2.0», stream 5): Пространства, заметка, Файлы, Память

`spaces` (D33: «+», В этот день, Закреплённые, Недавние, Пространства), `spaces-empty`, `spaces-viewer`, `spaces-all` (Все заметки), `space` (D34), `space-menu`, `space-viewer`, `space-trash` / `space-trash-empty` (D40), `doc-chats` / `doc-chats-empty` (D38),
`note` (D35), `note-menu`, `note-history`, `note-comments`, `note-children` (D39), `note-new` (пустая заметка с шаблонами), `note-viewer`, `page` (заметка с картинкой и таблицей),
`files` (D22), `files-viewer`, `files-trash` / `files-trash-viewer` (D28), `files-transfers` (полоса и лист «Загрузки и задачи», D27),
`memory` (D29), `memory-empty`, `memory-error`, `memory-viewer`, `memory-menu`, `memory-more`, `memory-new`, `memory-node` (D30), `memory-node-menu`, `memory-link`, `memory-node-viewer`.
Add `&w=320` for a 320 dp phone and `&font=1.5` for a large system font.

## Сервисы, часть 3a (plan «Gora Mobile 2.0», stream 5): Досье, Напоминания, Календарь, Доски, Рост, Аналитика, Финансы

Every page has the states (loading is the skeleton shown for the first moments), the viewer role (`-viewer`, or `&role=viewer`), 320 dp and a large font (`&w=320`, `&font=1.5`). The page «no access for the role» is `services-none` (the root) and `kit-state-noaccess`; the pages themselves are covered by tests.
`people` (D02), `people-few`, `people-empty`, `people-viewer`, `people-menu`, `people-quick` (D04-A), `people-draft`, `person` (D03), `person-menu`, `person-new` (empty sections), `person-viewer`, `person-profile` (D04-F), `person-followup` (D04-E), `person-fact` (D04-C),
`reminders` (D05), `reminders-empty`, `reminders-viewer`, `reminders-unsynced`, `reminders-sheet` (D06), `reminders-edit`, `reminders-menu`, `reminders-snooze`, `reminders-done`, `reminders-draft`,
`calendar` (D07), `calendar-month`, `calendar-event` (D08 card), `calendar-form`, `calendar-board`, `calendar-phone`, `calendar-menu`, `calendar-viewer`,
`boards` (D09), `boards-empty`, `boards-viewer`, `boards-menu`, `boards-new`, `board` (D10), `board-search`, `board-task` (D11), `board-menu`, `board-columns` (D12), `board-nocolumns`, `board-viewer`,
`growth` (D13; `goals` is the old id), `growth-empty`, `growth-paused`, `growth-old` (server without `goals.growth`), `growth-error`, `growth-viewer`, `growth-create`, `growth-menu`, `growth-habit-new` (D16-H), `goal` (D14), `goal-menu`, `goal-editor` (D14-E), `goal-new`, `goal-progress` (D16-P), `goal-step` (D16-S), `goal-link` (D16-L), `goal-viewer`, `habit` (D15), `habit-day`, `habit-menu`, `habit-sheet`, `habit-quit`, `habit-viewer`,
`analytics` (D17), `analytics-summary` (the summary opened), `analytics-missing`, `analytics-empty`, `analytics-making`, `analytics-failed`, `analytics-error`, `analytics-viewer`,
`finance` (D18), `finance-empty`, `finance-viewer`, `finance-add`, `finance-tx` (D21-T), `finance-transfer`, `finance-account-new` (D21-A), `finance-order`, `finance-debts`, `finance-cards`, `finance-loans`, `account` (D19), `account-menu`, `debt` (D20), `debt-owed`, `card`, `loan`, `liability-menu`, `liability-payment` (D21-P), `liability-editor` (D21-L).

## Оверлеи области D (plan «Gora Mobile 2.0», stream 5, part 3b): разговор, ассистент, приём файлов, плеер

`?screen=overlay-<id>&theme=light|dark` показывает оверлей отдельно от приложения (`preview/overlays.tsx`, список в `preview/overlay-screens.ts`; шаги нажатий в `OVERLAY_STEPS` файла `main.tsx`).
`overlay-voice` (D44: сцена с шаром), `overlay-voice-chat` (лента), `overlay-voice-tray` (лоток «Произношение» с «Английский / Русский»), `overlay-voice-lesson` (профиль урока), `overlay-voice-edit` (лист «Исправить»), `overlay-voice-mic`, `overlay-voice-speech`, `overlay-voice-sendfail` (строка ошибки со словом-кнопкой), `overlay-voice-noaccess` (роль без чатов),
`overlay-assistant` (D45: чипы быстрых запросов), `overlay-assistant-answer`, `overlay-assistant-menu` (меню «Ещё»), `overlay-assistant-saved` («Сохранено в «…» · Открыть · Изменить»), `overlay-assistant-plus`, `overlay-assistant-connecting`, `overlay-assistant-offline`, `overlay-assistant-locked`, `overlay-assistant-noaccess`,
`overlay-share` (D46: три файла), `overlay-share-one`, `overlay-share-many` (120 файлов), `overlay-share-text` (текст: «В заметку»), `overlay-share-folder`, `overlay-share-project`, `overlay-share-failed` («Нет связи. Не отправлено…»), `overlay-share-connecting`, `overlay-share-noaccess`,
`overlay-player-mini` (D47), `overlay-player` (полный), `overlay-player-queue` (слово «играет»), `overlay-player-error`, `overlay-player-loading`.
Add `&w=320` for a 320 dp phone and `&font=1.5` for a large system font.
