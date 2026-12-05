/** Bounds apply in both the recorder and the main process, before IPC decoding. */
export const VIDEO_DIARY_MAX_BYTES = 64 * 1024 * 1024
export const VIDEO_DIARY_MAX_BASE64_CHARS = Math.ceil(VIDEO_DIARY_MAX_BYTES / 3) * 4
export const VIDEO_DIARY_MAX_SECONDS = 5 * 60
export const VIDEO_DIARY_MIME_TYPES = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4"] as const
