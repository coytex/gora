# Opening a chat from the cache

Why: over the tunnel (about 0.4 MB/s, 160 ms round trip) `chats.get` shipped every sub-chat's whole transcript
(0.2 to 5 MB for recent chats, up to 162 MB for old ones) before the chat could draw anything, and the Hub also waited
for `diary.draftScope` and `chats.ensureMain` on every launch. Parsing is not the cost (a 5 MB transcript parses in
about 4 ms); the transfer is (1 MB is 3 s, 5 MB is 13 s).

## What happens now

1. The chat view reads the chat row from `chats.getMeta` (names, tabs, modes, `messageRevision`, `messagesBytes`) and
   only the transcripts of the tabs in view (the shown one, split panes, pinned and the last open ones) with
   `chats.getSubChatMessages({ subChatId, knownRevision })`.
2. A transcript comes from memory (24 sub-chats or 128 MB, least recently used out), else from the on-disk cache, else
   from the network. A copy whose revision equals the row's revision is shown with no request at all.
3. After showing a stored copy the view revalidates in the background: if the revision differs the transcript is
   downloaded and swapped in; the server answers `messages: null` (nothing sent) when it still has the revision we hold.
4. A transcript over 2 MB opens as its last page (`chats.getSubChatMessagesPage`, 40 messages, fewer when the messages
   are huge); older pages load when the reader scrolls up to the «Показать более ранние сообщения» row.
5. The Chat object (AI SDK) stays authoritative. A Chat is created only from a loaded transcript, a streaming or
   queued Chat is never overwritten, and a Chat created from an older stored copy takes a newer revision only while it
   is idle and untouched. A finished turn becomes the stored transcript (its revision is read back with one page call
   of one message, not a download).
6. With nothing stored the chat shows its skeleton (title row and message bubbles); with a stored copy it shows the
   content at once and, if the refresh takes more than 450 ms, a thin shimmer line along the top of the feed.
7. The Hub remembers its draft scope and chat id of the last run (profile-namespaced localStorage key `gora:hub-open`),
   opens from them at once and confirms them with `diary.draftScope` / `chats.ensureMain` in the background.
8. Hovering or keyboard-focusing a chat in the sidebar for 150 ms loads its row and the transcript of the sub-chat it
   would open on, only when that transcript is under 768 KB and not stored yet; one prefetch at a time, four per
   minute, never the open chat. (It was off because it prefetched `chats.get`, megabytes per row crossed.)

Against a server without these procedures the first call fails with "no such procedure" and the window reads
`chats.get` as before.

## Where it lives and when it goes

- IndexedDB database `gora-transcripts:<profile key>` in the app's own Chromium profile on this computer
  (`~/Library/Application Support/Gora/IndexedDB` on a Mac). Nothing else is written, nothing is sent anywhere.
- It holds the last transcript of each sub-chat (at most 300 MB in all, least recently used out; an entry over 6 MB keeps
  its last messages only) and small chat rows. These are things the server already showed this user.
- Wiped: on disconnecting from a server (settings and the offline screen), when the server stops accepting the device
  (unauthenticated), when the profile changes in a running window, and at every launch for every profile other than the
  active one (which also covers a removed server).
- Code: `features/agents/lib/transcript-cache.ts` (storage and limits), `transcript-store.ts` (memory, revalidation,
  paging, live turns), `transcript-lifecycle.ts` (database choice and wiping), `chat-open.ts` (the hook the chat
  view uses), `chat-prefetch.ts` (hover prefetch).
