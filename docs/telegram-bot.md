# Telegram bot

Gora can be used from Telegram: write to agents, give tasks to the main chat of a project, answer questions agents have for you, and keep one shared chat in a group where several people talk and Gora tells them apart. The bot runs inside the Gora server (`src/main/lib/telegram`); it needs no public address (long polling), and nothing is sent anywhere but Telegram.

## Set up (owner)

1. In Telegram, open @BotFather, send `/newbot`, pick a name and a @username. Copy the token it gives you.
2. Gora → Settings → Telegram bot: paste the token, Save, then Start. Gora checks the token with Telegram (`getMe`) before it keeps it; the token is stored encrypted and is never shown again (only a fingerprint).
3. Access → pick a role → Issue code. Send the bot a private message `/start CODE` from your Telegram account. The code is 8 characters, lasts 10 minutes, works once. Five wrong tries lock that account out for 15 minutes.
4. Optional, for groups: in @BotFather turn on `/setjoingroups` (default) and leave privacy mode on. Add the bot to the group, then run `/allow` there as an owner (or switch the group on in Settings). The bot ignores a group until then.

## Roles

| Role | May |
|---|---|
| owner | everything: the hub, `/bind` anywhere, `/allow` and `/mode`, answers high-risk questions, stops anyone's run |
| member | write to agents and projects (`/task`, `/agent`, plain text), answer normal questions, stop their own run |
| viewer | look only: `/status`, `/tasks`, `/projects` |

Private projects are the owner's only, and only in the owner's private chat: what the bot says in a group or posts through inline mode is read by everyone there, so lists and picker entries there show public projects only, and an inline card of a private project carries no name (just a link that opens it in the DM). A removed user's private chat is unbound with them and gets nothing more. A person who is not paired gets one polite refusal in a private chat and silence in a group.

## Commands

`/bind` (picker, or `/bind <project|agent|hub>`) · `/task <project> <text>` · `/agent <name> <text>` (without text: a picker) · `/ask <text>` · `/status` · `/tasks` · `/projects` · `/stop` · `/new` · `/queue` · `/unbind` · `/allow` and `/mode all|mention` (groups, owner).

A chat or forum topic has one binding. Plain text goes to the binding. In a group the bot answers an @mention, a reply to one of its messages and commands (or every message after `/mode all`).

Every message reaches the agent with a header naming who wrote it (`[Telegram · group «Team» · from Анна (member, id 123)]`), so the agent can tell people apart. Messages sent to a busy chat wait, in order, and become one turn (the same queue the desktop uses). Voice messages are transcribed with Gora's speech engine; photos and documents are saved where the agent can read them; files the agent sends come back as documents (up to 50 MB).

## Inline mode and buttons

Buttons (inline keyboards) work in every chat the bot serves; inline mode needs one switch in BotFather (below). There is no Telegram Mini App and no `web_app` button: everything is plain messages, buttons and links.

**Buttons.** `/projects` shows the projects as buttons, 6 a page, with ◀ ▶ (the message is edited in place). A project opens a card (active tasks) with «Привязать сюда» (`/bind` for this chat), «Задачи», «Новая задача» (the bot asks for the text with a reply field; the reply becomes a task of that project) and «Статус». `/agent` without text shows an agent picker; a pick asks for the question. `/tasks` lists active tasks with «Статус» and «Стоп» for each; Стоп asks «Остановить?» first and is the owner's only (a member sees no Стоп button, and a made-up one is refused). Every press is answered, a button that no longer fits (a task finished, a project deleted, a list from before a restart) answers with a short note instead of failing. Callback data is at most 64 bytes; longer ids travel as short tokens that live an hour in memory.

**Inline mode.** In any chat a paired person types `@<bot> <text>`:

| Text | Shows |
|---|---|
| empty, or words without a prefix | a mix: projects, agents, active tasks (up to 50) |
| `p ` or `проект ` + words | projects |
| `a ` or `агент ` + words | agents (not for viewers) |
| `t ` or `задача ` + words | tasks, active first, then recent finished |

Prefixed lists page with `next_offset` (50 a page). Each result is an article with a short description (tasks: status, model, project); choosing it posts a compact card with buttons («Открыть» opens the chat with the bot at that project, agent or task; «Статус» pops up the state; «Стоп» for the owner). The card also shows the command to give a task (`/task <project> text`), because Telegram sends the chosen result at once and cannot leave a half-typed command. The same rules as for commands apply: someone not paired sees no names, only a «Подключить» button that opens the chat with the bot; a viewer sees projects and tasks without agents or helpers; private projects and their tasks are the owner's. Answers are pure reads (no agent runs), personal (`is_personal`), cached 3 seconds, and limited to 30 queries a minute per person. `chosen_inline_result` is not used, so `/setinlinefeedback` is not needed.

## Настройка в BotFather (по-русски)

1. Откройте @BotFather → `/mybots` → ваш бот → **Bot Settings** → **Inline Mode** → **Turn on** (или командой `/setinline`).
2. Когда BotFather спросит подсказку (placeholder), отправьте, например: `p проект · a агент · t задача` (в английском клиенте: `p project · a agent · t task`). Это серый текст в поле ввода после `@имя_бота`.
3. `/setinlinefeedback` включать не нужно: боту не требуется знать, какой результат выбран. Если включите, ничего не сломается (бот эти события игнорирует).
4. Меню команд (`/setcommands`) бот выставляет сам при запуске, на русском и английском: `projects`, `agent`, `tasks`, `stop`, `bind` и остальные уже в нём, вручную ничего добавлять не надо.
5. Проверка: в любом чате наберите `@имя_бота` и пробел. У подключённого человека появится список проектов, агентов и задач; у неподключённого кнопка «Подключить» (она ведёт в личный чат с ботом, дальше `/start КОД`).
6. Mini App (`/newapp`, кнопка меню Web App) не нужен и не используется.

## Safety

- Default deny; groups need `/allow`; pairing codes are one-time, hashed at rest and rate limited. Messages are rate limited (10 a minute per person, 3 runs a minute).
- Everything the bot sends passes the secrets redactor. An agent cannot message arbitrary people: the `telegram` tool writes only to chats bound to its own chat or project.
- Settings (`telegram.*`) are owner-only and have no agent-token scope. `telegram_audit` keeps the log (last 50 in Settings).
- Server-side switches live in `hub_runtime`: `telegram.enabled`, `telegram.mode` (`polling` default, or `webhook` with `telegram.setMode` and an https URL: Telegram posts to `/telegram/<secret path>` with a secret header).

## Rules worth knowing

- `/stop` stops your own run (or the one the command replies to). A run you did not start (another author, the desktop, another chat, one from before a restart) is the owner's to stop. Several runs in one chat are tracked separately.
- A forum topic follows its group's binding for the target only; its first message (or `/new`) gives it a conversation of its own, so topics never share one chat with an agent. `/unbind` in such a topic tells you to unbind in the group. Only messages with `is_topic_message` count as topics.
- Questions for a project bound in a topic are posted in that topic. The broker records who answered in Telegram (name, role, id); a button only works under the question's own message.
- Messages the bot itself posted through inline mode (`via_bot` = this bot) are ignored. Names and message text cannot imitate the `[Telegram · …]` header the agent reads.
- Changing the mode (polling/webhook) keeps answers that are still streaming; after a server restart they are marked as restarted. A bot that failed to start at boot retries with growing pauses (5 s to 5 min). Replacing the token resets the stored update offset. Telegram calls time out after 30 s and the server shutdown waits at most 3 s for the bot.
