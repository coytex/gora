/**
 * Icons a frame's `icon` element can draw: the inner markup of the Gora icons on their 24px grid (stroke 1.75, round caps), so the
 * editor and the server PNG draw the same glyph. A renderer test compares every entry with the real icon and fails on drift.
 */
export const CANVAS_ICONS: Record<string, string> = {
  "home": "<path d=\"m3.5 10 7-6a2.3 2.3 0 0 1 3 0l7 6M5.5 9v9.5a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M9.5 20.5V14h5v6.5\"></path>",
  "search": "<circle cx=\"10.5\" cy=\"10.5\" r=\"6.5\"></circle><path d=\"m15.4 15.4 4.6 4.6\"></path>",
  "plus": "<path d=\"M12 4.5v15M4.5 12h15\"></path>",
  "check": "<path d=\"m5 12 4.4 4.4q.6.6 1.2-.1L19 7\"></path>",
  "x": "<path d=\"m6.5 6.5 11 11m0-11-11 11\"></path>",
  "arrow-left": "<path d=\"M19.5 12H4.7\"></path><path d=\"m10 6.2-5 5q-.8.8 0 1.6l5 5\"></path>",
  "arrow-right": "<g transform=\"rotate(180 12 12)\"><path d=\"M19.5 12H4.7\"></path><path d=\"m10 6.2-5 5q-.8.8 0 1.6l5 5\"></path></g>",
  "chevron-right": "<g transform=\"rotate(-90 12 12)\"><path d=\"m7.3 9.7 3.8 3.8q.9.9 1.8 0l3.8-3.8\"></path></g>",
  "chevron-down": "<path d=\"m7.3 9.7 3.8 3.8q.9.9 1.8 0l3.8-3.8\"></path>",
  "user": "<circle cx=\"12\" cy=\"7\" r=\"3.5\"></circle><path d=\"M5 20v-2c0-7 14-7 14 0v2c-4 1-10 1-14 0Z\"></path>",
  "star": "<path d=\"m12 3.7 2.5 5.1 5.6.8-4.1 4 .9 5.6-4.9-2.6-4.9 2.6.9-5.6-4.1-4 5.6-.8L12 3.7Z\"></path>",
  "mail": "<path d=\"M6 5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Zm0 1 9 7 9-7M3 19l6-6m12 6-6-6\"></path>",
  "lock": "<rect x=\"5\" y=\"10\" width=\"14\" height=\"10.5\" rx=\"3\"></rect><path d=\"M8 10V7a4 4 0 0 1 8 0v3m-4 4v2.5\"></path>",
  "image": "<rect x=\"3.5\" y=\"4.5\" width=\"17\" height=\"15\" rx=\"3\"></rect><circle cx=\"8\" cy=\"9\" r=\"1.3\"></circle><path d=\"m4 16 4.5-4 3.5 3 3.8-5 4.2 5\"></path>",
  "trash": "<path d=\"M5 7.5h14M7 7.5l.8 11a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8l.8-11M9 7.5v-2a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5.5v2\"></path><path d=\"m10 11.2.4 5.3m3.6-5.3-.4 5.3\"></path>",
  "eye": "<path d=\"M3.2 12s3.1-6.2 8.8-6.2 8.8 6.2 8.8 6.2-3.1 6.2-8.8 6.2S3.2 12 3.2 12Z\"></path><circle cx=\"12\" cy=\"12\" r=\"2.8\"></circle>",
  "clock": "<circle cx=\"12\" cy=\"12\" r=\"8.5\"></circle><path d=\"M12 6.8V12l3.7 2.2\"></path>",
  "calendar": "<path d=\"M6 6h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM8 3v5m8-5v5M4 11h16m-12 4h4m-4 3h7\"></path>",
  "phone": "<path d=\"M4 3h5l1 6-3 2c2 4 3 5 6 6l2-3 6 1v5C11 25-1 11 4 3Z\"></path>",
  "pin": "<path d=\"M12 22S5 14 5 9a7 7 0 0 1 14 0c0 5-7 13-7 13Z\"></path><circle cx=\"12\" cy=\"9\" r=\"2.5\"></circle>",
  "receipt": "<path d=\"M5 3.5h14v17l-2.3-1.5-2.4 1.5-2.3-1.5-2.3 1.5-2.4-1.5L5 20.5v-17Z\"></path><path d=\"M8.5 8h7m-7 4h7m-7 4h4\"></path>",
  "bookmark": "<path d=\"M6.5 6.2A2.7 2.7 0 0 1 9.2 3.5h5.6a2.7 2.7 0 0 1 2.7 2.7v14.3L12 17l-5.5 3.5V6.2Z\"></path><path d=\"M10 7.5h4\"></path>",
  "wrench": "<path d=\"M14.4 6.6a1.2 1.2 0 0 0 0 1.6l1.4 1.4a1.2 1.2 0 0 0 1.6 0l3.2-3.2a5.6 5.6 0 0 1-7.4 7.4l-6.3 6.3a2 2 0 0 1-2.8-2.8l6.3-6.3a5.6 5.6 0 0 1 7.4-7.4l-3.4 3.4z\"></path>",
  "message": "<path d=\"M5 18c-6-8 1-16 10-14 9 2 8 15-1 16-3 1-5 0-7-1l-5 2 3-3Z\"></path><path d=\"M8 10h8m-6 4h4\"></path>",
}

/** The Gora icon each name stands for (checked by the renderer test). */
export const CANVAS_ICON_SOURCES: Record<string, string> = {
  "home": "Home",
  "search": "Search",
  "plus": "Plus",
  "check": "Check",
  "x": "X",
  "arrow-left": "ArrowLeft",
  "arrow-right": "ArrowRight",
  "chevron-right": "ChevronRight",
  "chevron-down": "ChevronDown",
  "user": "UserRound",
  "star": "Star",
  "mail": "Mail",
  "lock": "Lock",
  "image": "Image",
  "trash": "Trash2",
  "eye": "Eye",
  "clock": "Clock",
  "calendar": "Calendar",
  "phone": "Phone",
  "pin": "MapPin",
  "receipt": "Receipt",
  "bookmark": "Bookmark",
  "wrench": "Wrench",
  "message": "MessageCircle",
}

export const CANVAS_ICON_NAMES: readonly string[] = Object.keys(CANVAS_ICONS)
