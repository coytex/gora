/**
 * How the Gora client splits its calls between transports (HTTP batch stream, a request of its own, the open WebSocket).
 * Shared by the desktop's ServerClient (src/main/server-connection/client.ts, node) and the web build's link
 * (src/web/link.ts, browser): one list, so the two clients cannot drift apart.
 */

/** WebSocket close code the server sends when it shuts down for a restart (src/server/http.ts). */
export const WS_CLOSE_SERVICE_RESTART = 1012

/**
 * Calls sent over the already-open WebSocket instead of one HTTP POST each:
 * terminal keystrokes, resizes and output acknowledgements. Over the tunnel a POST per key meant a fresh
 * ssh channel whenever keys outran one round trip (or after 5 s idle), and
 * order across connections was not guaranteed. The socket is open for as long
 * as `terminal.stream` is subscribed, runs the same context, and keeps order.
 */
export const WS_MUTATION_PATHS: ReadonlySet<string> = new Set(["terminal.write", "terminal.resize", "terminal.ack"])

/**
 * Procedures whose answer can be megabytes (chat transcripts, diffs, exports) or whose input is. They never share
 * an HTTP request with other calls: bytes of one response are written in order on one connection, so a cheap
 * answer queued behind a 100 MB transcript still waits for it over a 0.4 MB/s tunnel.
 */
export const HEAVY_SERVER_PATHS: ReadonlySet<string> = new Set([
  "chats.get",
  "chats.getSubChat",
  "chats.getSubChatMessages",
  "chats.getSubChatMessagesPage",
  "chats.getSubChatToolPart",
  "chats.getToolOutput",
  "chats.updateSubChatMessages",
  "chats.getDiff",
  "chats.getParsedDiff",
  "chats.exportChat",
])
