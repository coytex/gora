import {
  ApiError,
  ownerText,
  ERROR_CODES,
  MUTATIONS,
  type ErrorCode,
  type GoraBridge,
  type ProcedurePath,
  type Rpc,
  type Unsubscribe,
} from './contracts';

/** The only part of the native bridge the API layer needs (tests pass a fake; no `src/native` import). */
export type RpcBridge = Pick<GoraBridge, 'rpc'>;
export type SubscribeBridge = Pick<
  GoraBridge,
  'subscribe' | 'unsubscribe' | 'on'
>;
/** Untyped call used inside the layer: results are `unknown` and always go through a decoder. */
export type ApiRpc = (path: ProcedurePath, input: unknown) => Promise<unknown>;

const KNOWN: ReadonlySet<string> = new Set(ERROR_CODES);
/** tRPC / HTTP error codes the server may send → contract codes (docs/gora-api, ContractV1.kt `error()`). */
const SERVER_ALIASES: Readonly<Record<string, ErrorCode>> = {
  TOO_MANY_REQUESTS: 'RATE_LIMITED',
  NOT_FOUND: 'ITEM_NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PRECONDITION_FAILED: 'CONFLICT',
  TIMEOUT: 'NETWORK_UNCERTAIN',
  CLIENT_CLOSED_REQUEST: 'STREAM_CLOSED',
  BAD_REQUEST: 'RPC_ERROR',
  METHOD_NOT_SUPPORTED: 'RPC_ERROR',
  PAYLOAD_TOO_LARGE: 'RPC_ERROR',
  UNPROCESSABLE_CONTENT: 'RPC_ERROR',
  PARSE_ERROR: 'RPC_ERROR',
  INTERNAL_SERVER_ERROR: 'RPC_ERROR',
};
/** Kotlin `ProtocolFailure` codes that mean "the response had the wrong shape". */
const NATIVE_DECODE =
  /^(MISSING|INVALID|EXPECTED|SUPERJSON|BATCH|VIEWER|WS_RESULT)_?/;

/** Pull a code string out of whatever the bridge rejected with (RN `reject(code, …)` → `error.code`). */
function rawCode(error: unknown): string | null {
  if (error && typeof error === 'object') {
    const e = error as { code?: unknown; message?: unknown };
    if (typeof e.code === 'string' && e.code) {
      return e.code;
    }
    if (typeof e.message === 'string') {
      const m = /Gora protocol: ([A-Za-z_]+)/.exec(e.message);
      if (m) {
        return m[1];
      }
      if (/^[A-Z_]{1,80}$/.test(e.message)) {
        return e.message;
      }
    }
  }
  return typeof error === 'string' && /^[A-Z_]{1,80}$/.test(error)
    ? error
    : null;
}

/** Map a bridge/server failure to the contract `ApiError` (09 §2): known code → itself, tRPC alias → contract code. */
export function toApiError(error: unknown, operation?: string): ApiError {
  if (error instanceof ApiError) {
    if (operation && !error.operation) {
      error.operation = operation;
    }
    return error;
  }
  const raw = rawCode(error);
  let code: ErrorCode = 'RPC_ERROR';
  if (raw) {
    if (KNOWN.has(raw) || raw.startsWith('DECODE_')) {
      code = raw;
    } else if (SERVER_ALIASES[raw]) {
      code = SERVER_ALIASES[raw];
    } else if (NATIVE_DECODE.test(raw)) {
      code = `DECODE_${raw}`;
    }
  }
  return new ApiError(code, operation, undefined, ownerText((error as {message?: unknown} | null)?.message) ?? undefined);
}

/** `rpc(route, input)` over `GoraBridge.rpc`; no timeouts here (Kotlin owns them). */
export function createApiRpc(bridge: RpcBridge): ApiRpc {
  return async (path, input) => {
    let raw: string;
    try {
      raw = await bridge.rpc(
        path,
        JSON.stringify(input ?? {}),
        MUTATIONS.has(path),
      );
    } catch (error) {
      throw toApiError(error, path);
    }
    if (raw === '' || raw === undefined || raw === null) {
      return null;
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new ApiError('DECODE_INVALID_JSON', path);
    }
  };
}
/** Contract-typed view of the same call (09 §3 `Rpc`); results are the server wire shape. */
export function createRpc(bridge: RpcBridge): Rpc {
  return createApiRpc(bridge) as unknown as Rpc;
}

export interface SubscriptionHandlers {
  onData(data: unknown): void;
  onClosed?(code: ErrorCode | null): void;
}
/**
 * Generic server subscription over `GoraBridge.subscribe` (08 §2.3). Events that race ahead of the
 * returned id are buffered. Resolves to an idempotent `unsubscribe`.
 */
export async function subscribeTo(
  bridge: SubscribeBridge,
  path: string,
  input: unknown,
  handlers: SubscriptionHandlers,
): Promise<Unsubscribe> {
  let id: string | null = null;
  let stopped = false;
  const early: Array<{ id: string; data: unknown }> = [];
  const earlyClosed: Array<{ id: string; code: ErrorCode | null }> = [];
  const detach: Unsubscribe[] = [];
  const release = () => {
    stopped = true;
    detach.splice(0).forEach(off => off());
  };
  detach.push(
    bridge.on('subscriptionEvent', event => {
      if (id === null) {
        early.push(event);
      } else if (event.id === id && !stopped) {
        handlers.onData(event.data);
      }
    }),
    bridge.on('subscriptionClosed', event => {
      if (id === null) {
        earlyClosed.push(event);
      } else if (event.id === id && !stopped) {
        release();
        handlers.onClosed?.(event.code);
      }
    }),
  );
  try {
    id = await bridge.subscribe(path, JSON.stringify(input ?? {}));
  } catch (error) {
    release();
    throw toApiError(error, path);
  }
  const own = id;
  early.filter(e => e.id === own).forEach(e => handlers.onData(e.data));
  const closed = earlyClosed.find(e => e.id === own);
  if (closed) {
    release();
    handlers.onClosed?.(closed.code);
  }
  return () => {
    if (!stopped) {
      release();
      bridge.unsubscribe(own).catch(() => undefined);
    }
  };
}
