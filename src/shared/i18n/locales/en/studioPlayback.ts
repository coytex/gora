import type { Messages } from "../../index"
import type { studioPlayback as source } from "../ru/studioPlayback"

export const studioPlayback: Messages<typeof source> = {
  gallery: {
    emptyAudio: "Your speech, music and sounds will appear here",
    emptyHintTranscript: "Add a recording and press “Transcribe”.",
    emptyTranscript: "Your transcripts will appear here",
    openAudio: "Open sound: {prompt}",
    openTranscript: "Open transcript: {prompt}",
    openFile: "Open file: {prompt}",
    noText: "No text",
  },
  player: {
    play: "Play",
    pause: "Pause",
    failed: "Could not play",
    label: "Player: {name}",
  },
  viewer: {
    voice: "Voice",
    length: "Length",
    speedValue: "×{speed}",
    transcribe: "Transcribe",
    speak: "Read aloud",
    sourceAudio: "Source recording",
    fileType: "File",
    fileHint: "This file can only be downloaded.",
    noSource: "The source recording was deleted, so jumping to the audio by time is unavailable",
  },
  transcript: {
    search: "Search the text",
    searchPlaceholder: "Search the text",
    matches: "Found: {count}",
    noMatches: "Nothing found",
    copy: "Copy all",
    copied: "Text copied",
    copyFailed: "Could not copy",
    export: "Save as",
    exportTxt: "Text (.txt)",
    exportSrt: "Subtitles (.srt)",
    exportVtt: "Subtitles (.vtt)",
    exportMd: "Markdown (.md)",
    exportFailed: "Could not save the file",
    truncated: "This transcript is very long: only part of it is shown.",
    empty: "No speech was found in the recording.",
    seek: "Play from {time}",
    segmentCount: { one: "{count} phrase", other: "{count} phrases" },
    segments: "Transcript",
  },
  request: {
    chars: "{count} chars",
  },
}
