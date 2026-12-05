import type { OlderMessages, ToolPartView, ChatView, DraftContext, DraftView, EnrollmentInfo, OwnerServerConfig, PendingEnrollmentKey, PortableAsset, SessionView } from './types';
import type { ErrorCode } from './errors';
import type { PairingPayloadV2 } from '../phone-pairing';

export type Unsubscribe = () => void;
export interface BridgeEvents {
  sessionChanged: SessionView; chatChanged: ChatView; transferProgress: { kind: 'upload' | 'download'; done: number; total: number };
  subscriptionEvent: { id: string; data: unknown }; subscriptionClosed: { id: string; code: ErrorCode | null };
  nativeError: { code: ErrorCode; operation: string }; previewBlocked: { kind: 'download' }; voiceStatus: { text: string }; voiceText: { ticket: string; text: string; applied?: boolean };
}
export interface PickedFile { name: string; mime: string; size: number | null }
export interface GoraBridge {
  constants(): { themePreference: 'system' | 'light' | 'dark'; versionName: string; versionCode: number; debug: boolean; deviceSecure: boolean };
  on<K extends keyof BridgeEvents>(event: K, listener: (payload: BridgeEvents[K]) => void): Unsubscribe;
  // сессия
  getSession(): Promise<SessionView>; restore(): Promise<SessionView>; lock(): Promise<void>; onForeground(): Promise<void>;
  requestUnlock(reason: string): Promise<boolean>; openSecuritySettings(): Promise<void>;
  listEnrollments(): Promise<EnrollmentInfo[]>; switchEnrollment(id: string): Promise<SessionView>; removeEnrollment(id: string): Promise<EnrollmentInfo[]>;
  generatePhoneKey(wizardId: string): Promise<PendingEnrollmentKey>; enroll(config: OwnerServerConfig, code: string, wizardId: string, keyId: string): Promise<SessionView>;
  revokeDevice(): Promise<SessionView>;
  /** Одно сканирование (mobile-handoff.md §2): авторизация ключа через gora-enroll → туннель gora-tunnel → POST /bootstrap. */
  pair(payload: PairingPayloadV2, wizardId: string, keyId: string): Promise<SessionView>;
  /** Камера: строка из QR или null при отмене. */
  scanPairingQr(): Promise<string | null>;
  // rpc и подписки
  rpc(path: string, inputJson: string, mutation: boolean): Promise<string>;
  olderMessages(subChatId: string, before: number, limit: number): Promise<OlderMessages>;
  /** One tool part in full (`chats.getSubChatToolPart`), redacted like every detail; truncated = the server cut a field at 256 KiB. */
  toolPart(subChatId: string, messageIndex: number, partIndex: number): Promise<ToolPartView>;
  subscribe(path: string, inputJson: string): Promise<string>; unsubscribe(id: string): Promise<void>;
  // чат
  openHub(): Promise<ChatView>; openChat(chatId: string, subChatId?: string | null, documentContext?: DraftContext | null): Promise<ChatView>; getChat(): Promise<ChatView>;
  /** `reasoning`: the level and «Ультракод» picked with the model; the turn carries it to the engine as `reasoning`. */
  selectModel(provider: string, model: string, reasoning?: {level: string | null; ultra: boolean} | null): Promise<ChatView>; send(): Promise<ChatView>; reconnect(): Promise<ChatView>; refreshHistory(): Promise<ChatView>; pause(): Promise<ChatView>; cancelRun(): Promise<ChatView>;
  editDraft(text: string): Promise<DraftView>; setDraftContext(page: DraftContext | null): Promise<DraftView>; deleteDraft(): Promise<DraftView>; removeImage(sha256: string): Promise<DraftView>;
  pickChatImage(): Promise<PickedFile | null>; attachPickedImage(): Promise<ChatView>;
  // файлы
  pickUpload(spaceId: string, entryId: string | null): Promise<PickedFile | null>; uploadPicked(): Promise<{ assetId: string }>; cancelTransfer(): Promise<void>;
  downloadAsset(asset: PortableAsset): Promise<boolean>; fetchAssetImage(id: string, maxBytes: number): Promise<{ dataUri: string; width?: number; height?: number }>;
  /** `cut`: the text was stopped at 65 536 characters (a preview). */
  readAssetText(id: string): Promise<{ text: string; cut: boolean }>;
  /** The whole text of a published artifact (chat-artifact, up to 2 MB, any mime): never cut. */
  readArtifactText(id: string): Promise<{ text: string; cut: boolean }>;
  /** 2.0.0-beta.40 (contract C2): name, mime, size and kind of a chat file (`gora-asset://<id>`). */
  getAssetInfo(id: string): Promise<{ id: string; name: string; mime: string; size: number; kind?: string | null }>;
  // черновики форм
  readFormDraft(key: string): Promise<FormDraft | null>; writeFormDraft(key: string, draft: FormDraft): Promise<void>; eraseFormDraft(key: string): Promise<void>;
  // прочее
  copyText(text: string): Promise<boolean>; /** B23 «Вставить»: the clipboard's text (empty when there is none). */ readClipboardText(): Promise<string>; share(text: string): Promise<boolean>; setThemePreference(value: 'system' | 'light' | 'dark'): Promise<void>; /** The palette bg the window paints behind the system bars. */ setCanvasColor(color: string, dark: boolean): void; reloadUi(): void;
  haptic(kind: 'confirm' | 'toggle' | 'longPress' | 'reject'): void;
  /** N4 (FLAG_SECURE): true while a screen shows a secret; Android then hides the window from screenshots, recents and screen sharing. */
  setSecureScreen(enabled: boolean): Promise<void>;
  /** «Превью» (B05): opens the loopback proxy (or renews its 60 s lease); `base` is `http://p-<secret>.localhost:<port>` and holds no token. Rejects LOCKED / NOT_ENROLLED / TUNNEL_CLOSED. */
  previewProxyOpen(): Promise<{ base: string }>;
  /** Closes the proxy and every connection through it (leaving the project, locking); the next open has a new secret. */
  previewProxyClose(): Promise<void>;
  /** B08 «Очистить данные сайта»: cookies and web storage of the preview's WebView (it signs the site out). */
  previewClearData(): Promise<void>;
  /** B08 «Снимок»: a picture of the preview window as a pick (the same shape as a file the owner picked); rejects with PREVIEW_NO_PAGE when none is shown. */
  previewSnapshot(): Promise<{id: string; name: string; size: number | null; mime: string}>;
  /** B10: `sensor` lets the system rotate the screen (the previous lock is remembered), `app` gives it back. */
  setOrientationMode(mode: 'sensor' | 'app'): Promise<void>;
  /** B10: hides (or shows) the system bars for the full-screen preview. */
  setImmersive(enabled: boolean): Promise<void>;
  /**
   * N2: the loopback receiver of the MCP sign-in (127.0.0.1:21321/callback). `start` rejects PORT_BUSY when another app holds the port;
   * `wait` resolves with the browser's return, or null on timeout/stop; `stop` closes the listener (it lives only while the sheet is open).
   */
  oauthLoopbackStart(): Promise<boolean>; oauthLoopbackWait(timeoutMs: number): Promise<{ code: string | null; state: string | null; error: string | null } | null>; oauthLoopbackStop(): Promise<void>;
}
export interface FormDraft { title: string; body: string; fields: Record<string, string>; intent: string | null }   // FormDrafts.kt:5
export interface GoraVoiceBridge {
  available(): Promise<{ stt: boolean; tts: boolean }>; startListening(ticket: string): Promise<boolean>; stopListening(): Promise<void>;
  speak(text: string, locale: string): Promise<boolean>; stopSpeaking(): Promise<void>;
  assistantRole(): Promise<{ available: boolean; held: boolean }>; requestAssistantRole(): Promise<{ available: boolean; held: boolean }>;
  proposeAction(kind: 'dial' | 'permissions', number?: string): Promise<{ id: string; expiresAt: number }>; confirmAction(id: string): Promise<boolean>;
}
/** Имена методов NativeModules.GoraNative; контрактный тест сверяет с Kotlin через getConstants().methods */
export const GORA_NATIVE_METHODS = ['getSession','restore','lock','onForeground','requestUnlock','openSecuritySettings','listEnrollments','switchEnrollment','removeEnrollment',
  'generatePhoneKey','enroll','revokeDevice','pair','scanPairingQr','rpc','subscribe','unsubscribe','openHub','openChat','getChat','selectModel','send','reconnect','refreshHistory','pause','cancelRun',
  'editDraft','setDraftContext','deleteDraft','removeImage','pickChatImage','attachPickedImage','pickUpload','uploadPicked','cancelTransfer','downloadAsset','fetchAssetImage',
  'readAssetText','readArtifactText','getAssetInfo','readFormDraft','writeFormDraft','eraseFormDraft','copyText','share','setThemePreference','setCanvasColor','reloadUi','haptic','setSecureScreen','previewProxyOpen','previewProxyClose','previewClearData','previewSnapshot','setOrientationMode','setImmersive','oauthLoopbackStart','oauthLoopbackWait','oauthLoopbackStop',
  'olderMessages','assistListen','assistStopListening','assistListenWith','assistFinishListening','assistScreenContext','assistAttachScreen','assistDiscardScreen','assistOpenGora','openAssistant','assistClose',
  'readClipboardText',
  'takeOpenRequest','keyguardLocked','dismissKeyguard','lockedStatus','lockedAsk','lockedClose',
  'filesThumb','filesImage','filesDownload','filesOpen','filesShare','filesSaveToDevice','filesSaveToGallery','filesPick','filesUpload','filesUploads','filesUploadRetry','filesUploadCancel',
  'filesSharedIn','filesCloseShare','filesCloseShareKeep','filesSharedText','voiceAudioRoute','voiceAudioSetRoute','noteImage','personPhoto','insetsNow',
  'toolPart','filesUploadForget','filesPickFolder','filesReleasePicks','filesZip','filesPdfOpen','filesPdfPage','filesPdfClose',
  'playerPlay','playerCommand','playerRepeat','playerState','playerOffline','videoOpen','pronunciationSet','ttsSpeakVoice','pronunciationQaFile','pronunciationLesson','ttsSpeakRate','cloneRecordStart','cloneRecordStop','clonePick','cloneUpload','qaLessonSubChat','voiceTimingMark',
  'deviceLocationStatus','deviceRequestLocation','deviceSetShareLocation','deviceContextPreview','deviceAction',
  'notificationAccessStatus','deviceOpenAppSettings','notificationsSchedule','notificationsStatus','notificationsOpenExactSettings','notificationsOpenChannelSettings','notificationsTest','notificationsFlushQueue','notificationsAddLocal','notificationsRemoveLocal','takeNotificationOpen',
  'ttsVoices','ttsSettings','ttsSetSettings','ttsSpeak','ttsStop','ttsPreview','wakeStatus','wakeSetSettings','wakeDownloadModel','wakeSelfTest','voiceInputSettings','voiceInputSet','voiceInputUpdate','assistSetVoiceMode','assistSetVoiceTurn','assistTakeLaunch','appIcon',
  'calendarSyncStatus','calendarSyncCalendars','calendarSyncCreateCalendar','calendarSyncEnable','calendarSyncDisable','calendarSyncRun',
  'widgetsPublish','widgetsClear','widgetsTakePending','widgetsRestorePending','widgetsStatus','widgetsSetShowContent','widgetsNotify','widgetsTakeOpen','assistTakePrefill',
  'waitingQuietGet','waitingQuietSet','waitingRequestNotifications','waitingTakeOpen','pushState','pushChoose','pushDisable',
  'updateStatus','updateCheck','updateDownload','updateCancel','updateInstall','updateCanInstall','updateOpenInstallSettings','updateSetPrefs','updateSkip','updateAck'] as const;
export const GORA_VOICE_METHODS = ['available','startListening','stopListening','speak','stopSpeaking','assistantRole','requestAssistantRole','proposeAction','confirmAction'] as const;
export interface AssetCache { image(id: string): Promise<{ dataUri: string }>; }                   // реализует state/assets.ts (WS-02), использует AssetImage (WS-01)
