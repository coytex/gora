import { NativeEventEmitter, NativeModules } from 'react-native';
import {
  ApiError,
  ownerText,
  GORA_NATIVE_METHODS,
  type BridgeEvents,
  type ChatView,
  type OlderMessages,
  type ToolPartView,
  type DraftContext,
  type DraftView,
  type EnrollmentInfo,
  type FormDraft,
  type GoraBridge,
  type OwnerServerConfig,
  type PendingEnrollmentKey,
  type PickedFile,
  type PortableAsset,
  type SessionView,
  type Unsubscribe,
} from './contracts';
import type { PairingPayloadV2 } from './phone-pairing';
import { BRIDGE_DEADLINES_MS, withDeadline } from './deadline';
import type { EventSource, InsetsDp, RawGoraNative } from './types';

export { GORA_NATIVE_METHODS };
export type { RawGoraNative } from './types';

type ThemePreference = 'system' | 'light' | 'dark';
const EVENTS: ReadonlyArray<keyof BridgeEvents> = [
  'sessionChanged',
  'chatChanged',
  'transferProgress',
  'subscriptionEvent',
  'subscriptionClosed',
  'nativeError',
  'previewBlocked',
  'voiceStatus',
  'voiceText',
];

const parse = <T>(value: string | null): T => JSON.parse(value as string) as T;
const parseOrNull = <T>(value: string | null): T | null =>
  value == null ? null : (JSON.parse(value) as T);

/** Native rejections carry only a code (08 §4.3); everything the UI shows comes from the code via t('errors.<CODE>'). */
function toApiError(error: unknown, operation: string): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  const code = (error as { code?: unknown } | null)?.code;
  const known = typeof code === 'string' && code.length > 0 ? code : 'RPC_ERROR';
  // N1: a role refusal carries `area=…;reason=…;role=…` as the native message (never the server's text); the sign-out codes do not.
  const message = (error as { message?: unknown } | null)?.message;
  // D-08 (2026-12-02): the server's own Russian text of a refusal travels with the error (`serverText`), so «Папка уже есть» / «Только владелец…» reach the screen.
  return new ApiError(known, operation, known === 'DEVICE_ROLE_FORBIDDEN' && typeof message === 'string' ? message : undefined, known === 'DEVICE_ROLE_FORBIDDEN' ? undefined : ownerText(message) ?? undefined);
}

async function call<T>(operation: string, run: () => Promise<T>, clock: string = operation): Promise<T> {
  try {
    // 2026-12-02: a native call that never answers must not freeze the screen: it fails with REQUEST_TIMEOUT (see deadline.ts).
    const limit = BRIDGE_DEADLINES_MS[clock];
    return await (limit ? withDeadline(run(), limit, operation) : run());
  } catch (error) {
    throw toApiError(error, operation);
  }
}

/**
 * Android implementation of GoraBridge over NativeModules.GoraNative. Contains no logic besides (de)serialisation and error mapping:
 * tokens, keys, journals and file bytes never exist on the JS side.
 */
export class NativeGoraBridge implements GoraBridge {
  constructor(
    private readonly native: RawGoraNative,
    private readonly emitter: EventSource,
  ) {}

  constants(): ReturnType<GoraBridge['constants']> {
    const n = this.native;
    const theme = n.themePreference;
    return {
      themePreference: theme === 'light' || theme === 'dark' ? theme : 'system',
      versionName: n.versionName ?? '',
      versionCode: n.versionCode ?? 0,
      debug: n.debug === true,
      deviceSecure: n.deviceSecure === true,
    };
  }

  /** Current system bar insets in dp (0/0 when the module does not report them yet). */
  insets(): InsetsDp {
    const value = this.native.insets;
    return { top: value?.top ?? 0, bottom: value?.bottom ?? 0 };
  }

  /** Subscribes to native `insetsChanged` (rotation, gesture-bar hiding). Not part of GoraBridge. */
  onInsetsChanged(listener: (insets: InsetsDp) => void): Unsubscribe {
    const subscription = this.emitter.addListener('insetsChanged', raw => {
      const value = (
        typeof raw === 'string' ? JSON.parse(raw) : raw
      ) as Partial<InsetsDp>;
      listener({ top: value.top ?? 0, bottom: value.bottom ?? 0 });
    });
    return () => subscription.remove();
  }

  /** Names the Kotlin module exports that the contract does not list, and vice versa (empty arrays when in sync). */
  verifyContract(): { missingInNative: string[]; unknownInNative: string[] } {
    const exported = this.native.methods;
    if (!exported) {
      return { missingInNative: [], unknownInNative: [] };
    }
    const wanted: readonly string[] = GORA_NATIVE_METHODS;
    return {
      missingInNative: wanted.filter(name => !exported.includes(name)),
      unknownInNative: exported.filter(name => !wanted.includes(name)),
    };
  }

  on<K extends keyof BridgeEvents>(
    event: K,
    listener: (payload: BridgeEvents[K]) => void,
  ): Unsubscribe {
    if (!EVENTS.includes(event)) {
      throw new Error(`Unknown bridge event: ${String(event)}`);
    }
    const subscription = this.emitter.addListener(event, raw => {
      listener(
        (typeof raw === 'string' ? JSON.parse(raw) : raw) as BridgeEvents[K],
      );
    });
    return () => subscription.remove();
  }

  // session
  getSession = () =>
    call('getSession', async () =>
      parse<SessionView>(await this.native.getSession()),
    );
  restore = () =>
    call('restore', async () =>
      parse<SessionView>(await this.native.restore()),
    );
  lock = () => call('lock', () => this.native.lock());
  onForeground = () => call('onForeground', () => this.native.onForeground());
  requestUnlock = (reason: string) =>
    call('requestUnlock', () => this.native.requestUnlock(reason));
  openSecuritySettings = () =>
    call('openSecuritySettings', () => this.native.openSecuritySettings());
  listEnrollments = () =>
    call('listEnrollments', async () =>
      parse<EnrollmentInfo[]>(await this.native.listEnrollments()),
    );
  switchEnrollment = (id: string) =>
    call('switchEnrollment', async () =>
      parse<SessionView>(await this.native.switchEnrollment(id)),
    );
  removeEnrollment = (id: string) =>
    call('removeEnrollment', async () =>
      parse<EnrollmentInfo[]>(await this.native.removeEnrollment(id)),
    );
  generatePhoneKey = (wizardId: string) =>
    call('generatePhoneKey', async () =>
      parse<PendingEnrollmentKey>(await this.native.generatePhoneKey(wizardId)),
    );
  enroll = (
    config: OwnerServerConfig,
    code: string,
    wizardId: string,
    keyId: string,
  ) =>
    call('enroll', async () =>
      parse<SessionView>(
        await this.native.enroll(JSON.stringify(config), code, wizardId, keyId),
      ),
    );
  revokeDevice = () =>
    call('revokeDevice', async () =>
      parse<SessionView>(await this.native.revokeDevice()),
    );
  pair = (payload: PairingPayloadV2, wizardId: string, keyId: string) =>
    call('pair', async () =>
      parse<SessionView>(
        await this.native.pair(JSON.stringify(payload), wizardId, keyId),
      ),
    );
  scanPairingQr = () =>
    call(
      'scanPairingQr',
      async () => (await this.native.scanPairingQr()) ?? null,
    );

  // rpc and subscriptions
  rpc = (path: string, inputJson: string, mutation: boolean) =>
    call(path, () => this.native.rpc(path, inputJson, mutation), 'rpc');
  olderMessages = (subChatId: string, before: number, limit: number) =>
    call('olderMessages', async () =>
      parse<OlderMessages>(await this.native.olderMessages(subChatId, before, limit)),
    );
  toolPart = (subChatId: string, messageIndex: number, partIndex: number) =>
    call('toolPart', async () =>
      parse<ToolPartView>(await this.native.toolPart(subChatId, messageIndex, partIndex)),
    );
  subscribe = (path: string, inputJson: string) =>
    call(path, () => this.native.subscribe(path, inputJson), 'subscribe');
  unsubscribe = (id: string) =>
    call('unsubscribe', () => this.native.unsubscribe(id));

  // chat
  openHub = () =>
    call('openHub', async () => parse<ChatView>(await this.native.openHub()));
  openChat = (
    chatId: string,
    subChatId?: string | null,
    documentContext?: DraftContext | null,
  ) =>
    call('openChat', async () =>
      parse<ChatView>(
        await this.native.openChat(
          chatId,
          subChatId ?? null,
          documentContext ? JSON.stringify(documentContext) : null,
        ),
      ),
    );
  getChat = () =>
    call('getChat', async () => parse<ChatView>(await this.native.getChat()));
  selectModel = (provider: string, model: string, reasoning?: {level: string | null; ultra: boolean} | null) =>
    call('selectModel', async () =>
      parse<ChatView>(await this.native.selectModel(provider, model, reasoning?.level ?? '', reasoning?.ultra === true)),
    );
  send = () =>
    call('send', async () => parse<ChatView>(await this.native.send()));
  reconnect = () =>
    call('reconnect', async () =>
      parse<ChatView>(await this.native.reconnect()),
    );
  /** History-only catch-up of the open chat (no run attach): the newest page is read again when the server's transcript moved on. */
  refreshHistory = () =>
    call('refreshHistory', async () =>
      parse<ChatView>(await this.native.refreshHistory()),
    );
  pause = () =>
    call('pause', async () => parse<ChatView>(await this.native.pause()));
  cancelRun = () =>
    call('cancelRun', async () =>
      parse<ChatView>(await this.native.cancelRun()),
    );
  editDraft = (text: string) =>
    call('editDraft', async () =>
      parse<DraftView>(await this.native.editDraft(text)),
    );
  setDraftContext = (page: DraftContext | null) =>
    call('setDraftContext', async () =>
      parse<DraftView>(
        await this.native.setDraftContext(page ? JSON.stringify(page) : null),
      ),
    );
  deleteDraft = () =>
    call('deleteDraft', async () =>
      parse<DraftView>(await this.native.deleteDraft()),
    );
  removeImage = (sha256: string) =>
    call('removeImage', async () =>
      parse<DraftView>(await this.native.removeImage(sha256)),
    );
  pickChatImage = () =>
    call('pickChatImage', async () =>
      parseOrNull<PickedFile>(await this.native.pickChatImage()),
    );
  attachPickedImage = () =>
    call('attachPickedImage', async () =>
      parse<ChatView>(await this.native.attachPickedImage()),
    );

  // files
  pickUpload = (spaceId: string, entryId: string | null) =>
    call('pickUpload', async () =>
      parseOrNull<PickedFile>(await this.native.pickUpload(spaceId, entryId)),
    );
  uploadPicked = () =>
    call('uploadPicked', async () =>
      parse<{ assetId: string }>(await this.native.uploadPicked()),
    );
  cancelTransfer = () =>
    call('cancelTransfer', () => this.native.cancelTransfer());
  downloadAsset = (asset: PortableAsset) =>
    call('downloadAsset', () =>
      this.native.downloadAsset(JSON.stringify(asset)),
    );
  fetchAssetImage = (id: string, maxBytes: number) =>
    call('fetchAssetImage', async () =>
      parse<{ dataUri: string; width?: number; height?: number }>(
        await this.native.fetchAssetImage(id, maxBytes),
      ),
    );
  getAssetInfo = (id: string) =>
    call('getAssetInfo', async () =>
      parse<{ id: string; name: string; mime: string; size: number; kind?: string | null }>(
        await this.native.getAssetInfo(id),
      ),
    );
  readAssetText = (id: string) =>
    call('readAssetText', async () =>
      parse<{ text: string; cut: boolean }>(await this.native.readAssetText(id)),
    );
  readArtifactText = (id: string) =>
    call('readArtifactText', async () =>
      parse<{ text: string; cut: boolean }>(await this.native.readArtifactText(id)),
    );

  // form drafts
  readFormDraft = (key: string) =>
    call('readFormDraft', async () =>
      parseOrNull<FormDraft>(await this.native.readFormDraft(key)),
    );
  writeFormDraft = (key: string, draft: FormDraft) =>
    call('writeFormDraft', () =>
      this.native.writeFormDraft(key, JSON.stringify(draft)),
    );
  eraseFormDraft = (key: string) =>
    call('eraseFormDraft', () => this.native.eraseFormDraft(key));

  // misc
  copyText = (text: string) =>
    call('copyText', () => this.native.copyText(text));
  readClipboardText = () => call('readClipboardText', () => this.native.readClipboardText());
  share = (text: string) => call('share', () => this.native.share(text));
  setThemePreference = (value: ThemePreference) =>
    call('setThemePreference', () => this.native.setThemePreference(value));
  setCanvasColor = (color: string, dark: boolean) => this.native.setCanvasColor(color, dark);
  reloadUi = () => this.native.reloadUi();
  haptic = (kind: 'confirm' | 'toggle' | 'longPress' | 'reject') =>
    this.native.haptic(kind);
  setSecureScreen = (enabled: boolean) =>
    call('setSecureScreen', () => this.native.setSecureScreen(enabled));
  previewProxyOpen = () =>
    call('previewProxyOpen', async () => parse<{ base: string }>(await this.native.previewProxyOpen()));
  previewProxyClose = () =>
    call('previewProxyClose', () => this.native.previewProxyClose());
  previewClearData = () =>
    call('previewClearData', () => this.native.previewClearData());
  previewSnapshot = () =>
    call('previewSnapshot', async () => parse<{id: string; name: string; size: number | null; mime: string}>(await this.native.previewSnapshot()));
  setOrientationMode = (mode: 'sensor' | 'app') =>
    call('setOrientationMode', () => this.native.setOrientationMode(mode));
  setImmersive = (enabled: boolean) =>
    call('setImmersive', () => this.native.setImmersive(enabled));
  oauthLoopbackStart = () => call('oauthLoopbackStart', () => this.native.oauthLoopbackStart());
  oauthLoopbackWait = (timeoutMs: number) =>
    call('oauthLoopbackWait', async () => parseOrNull<{ code: string | null; state: string | null; error: string | null }>(await this.native.oauthLoopbackWait(timeoutMs)));
  oauthLoopbackStop = () => call('oauthLoopbackStop', () => this.native.oauthLoopbackStop());
}

/** Builds the production bridge from the registered native module (throws a clear error when the module is not linked). */
export function createGoraNativeBridge(
  native: RawGoraNative | undefined = NativeModules.GoraNative as
    | RawGoraNative
    | undefined,
  emitter?: EventSource,
): NativeGoraBridge {
  if (!native) {
    throw new Error(
      'NativeModules.GoraNative is not available (native module not linked)',
    );
  }
  return new NativeGoraBridge(
    native,
    emitter ??
      (new NativeEventEmitter(native as never) as unknown as EventSource),
  );
}

let shared: NativeGoraBridge | null = null;
/** Lazy singleton: importing this file never touches NativeModules (fixture/preview builds run without the module). */
export function getGoraNative(): NativeGoraBridge {
  shared ??= createGoraNativeBridge();
  return shared;
}
export const goraNative: GoraBridge = new Proxy({} as GoraBridge, {
  get: (_target, property) => {
    const bridge = getGoraNative() as unknown as Record<
      string | symbol,
      unknown
    >;
    const value = bridge[property];
    return typeof value === 'function' ? value.bind(bridge) : value;
  },
});
export const GoraNative = goraNative;
export default goraNative;
