import type { EmitterSubscription } from 'react-native';

/**
 * Raw shape of NativeModules.GoraNative (android/.../native/GoraNativeModule.kt).
 * Objects cross the bridge as JSON strings; booleans and void resolve natively. Rejections carry `code` (an ErrorCode) and an empty message.
 */
export interface RawGoraNative {
  // constants (getConstants() is spread onto the module object)
  themePreference?: string;
  versionName?: string;
  versionCode?: number;
  debug?: boolean;
  deviceSecure?: boolean;
  methods?: string[];
  /** System bar insets in dp (0/0 until an Activity exists); updates arrive as the `insetsChanged` event. */
  insets?: { top: number; bottom: number };
  // session
  getSession(): Promise<string>;
  restore(): Promise<string>;
  lock(): Promise<void>;
  onForeground(): Promise<void>;
  requestUnlock(reason: string): Promise<boolean>;
  openSecuritySettings(): Promise<void>;
  listEnrollments(): Promise<string>;
  switchEnrollment(id: string): Promise<string>;
  removeEnrollment(id: string): Promise<string>;
  generatePhoneKey(wizardId: string): Promise<string>;
  enroll(
    configJson: string,
    code: string,
    wizardId: string,
    keyId: string,
  ): Promise<string>;
  revokeDevice(): Promise<string>;
  pair(payloadJson: string, wizardId: string, keyId: string): Promise<string>;
  scanPairingQr(): Promise<string | null>;
  // rpc and subscriptions
  rpc(path: string, inputJson: string, mutation: boolean): Promise<string>;
  olderMessages(subChatId: string, before: number, limit: number): Promise<string>;
  toolPart(subChatId: string, messageIndex: number, partIndex: number): Promise<string>;
  subscribe(path: string, inputJson: string): Promise<string>;
  unsubscribe(id: string): Promise<void>;
  // chat
  openHub(): Promise<string>;
  openChat(
    chatId: string,
    subChatId: string | null,
    documentContextJson: string | null,
  ): Promise<string>;
  getChat(): Promise<string>;
  selectModel(provider: string, model: string, level: string, ultra: boolean): Promise<string>;
  send(): Promise<string>;
  reconnect(): Promise<string>;
  refreshHistory(): Promise<string>;
  pause(): Promise<string>;
  cancelRun(): Promise<string>;
  editDraft(text: string): Promise<string>;
  setDraftContext(pageJson: string | null): Promise<string>;
  deleteDraft(): Promise<string>;
  removeImage(sha256: string): Promise<string>;
  pickChatImage(): Promise<string | null>;
  attachPickedImage(): Promise<string>;
  // files
  pickUpload(spaceId: string, entryId: string | null): Promise<string | null>;
  uploadPicked(): Promise<string>;
  cancelTransfer(): Promise<void>;
  downloadAsset(assetJson: string): Promise<boolean>;
  fetchAssetImage(id: string, maxBytes: number): Promise<string>;
  readAssetText(id: string): Promise<string>;
  readArtifactText(id: string): Promise<string>;
  getAssetInfo(id: string): Promise<string>;
  // form drafts
  readFormDraft(key: string): Promise<string | null>;
  writeFormDraft(key: string, draftJson: string): Promise<void>;
  eraseFormDraft(key: string): Promise<void>;
  // misc
  copyText(text: string): Promise<boolean>;
  readClipboardText(): Promise<string>;
  share(text: string): Promise<boolean>;
  setThemePreference(value: string): Promise<void>;
  setCanvasColor(color: string, dark: boolean): void;
  reloadUi(): void;
  haptic(kind: string): void;
  setSecureScreen(enabled: boolean): Promise<void>;
  previewProxyOpen(): Promise<string>;
  previewProxyClose(): Promise<void>;
  previewClearData(): Promise<void>;
  previewSnapshot(): Promise<string>;
  setOrientationMode(mode: string): Promise<void>;
  setImmersive(enabled: boolean): Promise<void>;
  oauthLoopbackStart(): Promise<boolean>;
  oauthLoopbackWait(timeoutMs: number): Promise<string | null>;
  oauthLoopbackStop(): Promise<void>;
  // NativeEventEmitter plumbing
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

/** The slice of NativeEventEmitter the wrapper needs (injectable for tests). */
export interface EventSource {
  addListener(
    event: string,
    listener: (payload: unknown) => void,
  ): Pick<EmitterSubscription, 'remove'>;
}

/** Payload of the native `insetsChanged` event (dp). */
export interface InsetsDp {
  top: number;
  bottom: number;
}
