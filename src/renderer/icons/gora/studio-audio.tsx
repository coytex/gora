import { createGoraIcon } from './create-icon'

// Студия's audio family, in the section style (open silhouettes, rounded joins, small inset details). Each glyph has its
// own silhouette: waveform (sound), speech bubble with bars, two notes, speaker, bars turning into text lines (transcript).
export const StudioAudioIcon = createGoraIcon('StudioAudio', <><path d="M3.5 10.5v3M7.75 7v10M12 3.5v17M16.25 7.5v9M20.5 10.5v3"/></>)
export const StudioSpeechIcon = createGoraIcon('StudioSpeech', <><path d="M6 5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-6l-4 4v-4H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/><path d="M8.5 10v1m3.5-2.5v4m3.5-3v2"/></>)
export const StudioMusicIcon = createGoraIcon('StudioMusic', <><path d="M9 18V5l11-2v13M9 9l11-2"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></>)
export const StudioSoundIcon = createGoraIcon('StudioSound', <><path d="M4 9.5h3l5-4v13l-5-4H4v-5Z"/><path d="M16 9c1.3 1.7 1.3 4.3 0 6m2.5-8.5c2.4 3 2.4 7 0 10"/></>)
export const StudioTranscriptIcon = createGoraIcon('StudioTranscript', <><path d="M3.5 9.5v5M7 6.5v11M10.5 8.5v7"/><path d="M14.5 8h6M14.5 12h6M14.5 16h3.5"/></>)
export const StudioEngineIcon = createGoraIcon('StudioEngine', <><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M7 12h1.5l1.5-4 3 8 1.5-4H17"/></>)
