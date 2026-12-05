import {createContext,useContext,useMemo} from 'react';
import {NativeModules} from 'react-native';
import {createGoraNativeBridge} from './gora/GoraNative';
import {ApiError,type ChatView,type GoraBridge,type SessionView} from './gora/contracts';
import {ERRORS_RU} from './gora/errors-ru';
import {setAccessFetcher} from './gora/device-access';
import {withDeadline} from './gora/deadline';

export type {ChatView,SessionView};
/**
 * Gora's side of the CRM `native.ts` seam. Screens keep CRM's `useCrm().request(path)`; here a path is a
 * tRPC procedure (`'chats.list'`, or `'chats.list?{"projectId":"…"}'` for a query with input) carried
 * by the native SSH tunnel (`GoraNative.rpc`). Tokens, keys and the tunnel never reach JS.
 */
let shared:GoraBridge|null=null;
export function getBridge():GoraBridge{shared??=createGoraNativeBridge();return shared;}
export const bridge:GoraBridge=new Proxy({} as GoraBridge,{get:(_target,property)=>{const target=getBridge() as unknown as Record<string|symbol,unknown>;const value=target[property];return typeof value==='function'?value.bind(target):value;}});
const raw=()=>NativeModules.GoraNative as {versionName?:string;versionCode?:number;getConstants?:()=>Record<string,unknown>}|undefined;
export function appVersion():{name:string;code:number}{const constants=(raw()?.getConstants?.()??raw()??{}) as {versionName?:string;versionCode?:number};return {name:constants.versionName??'',code:constants.versionCode??0};}

/** The CRM-shaped helpers the copied components call (`Native.copyText` etc.). */
export const Native={
  copyText:(text:string)=>bridge.copyText(text),
  share:(text:string)=>bridge.share(text),
  setThemePreference:(value:string)=>bridge.setThemePreference(value as 'system'|'light'|'dark').then(()=>true),
  reloadUi:()=>bridge.reloadUi(),
  haptic:(kind:'confirm'|'toggle'|'longPress'|'reject')=>{try{bridge.haptic(kind);}catch{/* preview */}},
  /** N4: while a screen shows a secret (a token, a pairing code) Android hides it from screenshots, recents and screen sharing. */
  setSecureScreen:(enabled:boolean)=>{try{void Promise.resolve(bridge.setSecureScreen(enabled)).catch(()=>{});}catch{/* older native or preview */}},
  /** N2: the receiver of the MCP sign-in return on 127.0.0.1:21321. An older native module without it makes `start` fail with an ordinary error: the sheet then uses the paste fallback. */
  oauthLoopbackStart:()=>bridge.oauthLoopbackStart(),
  oauthLoopbackWait:(timeoutMs:number)=>bridge.oauthLoopbackWait(timeoutMs),
  oauthLoopbackStop:()=>{try{void Promise.resolve(bridge.oauthLoopbackStop()).catch(()=>{});}catch{/* older native or preview */}},
};

/** Identity of the connected server/profile/device; data caches are keyed by it. */
export const AccountContext=createContext('');

/** Splits `'proc?{json}'` into the procedure and its input. */
export function parsePath(path:string):{procedure:string;input:unknown}{
  const at=path.indexOf('?');
  if(at<0)return {procedure:path,input:{}};
  return {procedure:path.slice(0,at),input:JSON.parse(path.slice(at+1))};
}
/** Builds a resource path for `useResource` from a procedure and its input. */
export function rpcPath(procedure:string,input?:unknown):string{return input===undefined?procedure:`${procedure}?${JSON.stringify(input)}`;}

/** The native owner answers BUSY while connect/restore still holds its queue: wait a moment and retry. */
async function withBusyRetry<T>(run:()=>Promise<T>):Promise<T>{
  for(let attempt=1;;attempt++){
    try{return await run();}
    catch(failure){if(errorCode(failure)!=='BUSY'||attempt>=4)throw failure;await new Promise(resolve=>setTimeout(resolve,400*attempt));}
  }
}
/**
 * The SSH tunnel can die while the app idles; every new tunnel needs the device key (and so, after 30 s, an unlock).
 * session.ts registers the reviver: restore quietly, or with the unlock prompt. One revival at a time.
 * The reviver answers true (back), false (not back: the original failure stands) or a code worth showing instead of the original failure: `LOCKED`
 * (the phone is locked: «Нужна разблокировка») and `UNLOCK_CANCELLED`, so a screen never spins or says «нет связи» when what is missing is the unlock.
 */
let reviver:(()=>Promise<boolean|string>)|null=null,reviving:Promise<boolean|string>|null=null;
export function setTunnelReviver(fn:()=>Promise<boolean|string>){reviver=fn;}
/** A revival that has not ended after this long counts as not revived (a native restore that hangs must not hold every open behind it). */
export const REVIVE_DEADLINE_MS=45000;
function revive():Promise<boolean|string>{if(!reviver)return Promise.resolve(false);reviving??=withDeadline(reviver(),REVIVE_DEADLINE_MS,'revive').catch(()=>false as boolean|string).finally(()=>{reviving=null;});return reviving;}
/** Restores the session now (one revival at a time, joins a running one): what «Повторить» on a conversation that lost its link calls first. */
export function reviveTunnel():Promise<boolean|string>{return revive();}
/** True while a tunnel revival (possibly waiting for the person's unlock) is running: a clock that bounds a wait must not run out meanwhile. */
export const unlockPending=()=>reviving!==null;
/**
 * Runs a native call; a closed tunnel is revived and the call repeated once (a mutation only when nothing was sent).
 * [surfaceUnlock]: when the revival could not happen because the phone is locked (or the unlock was cancelled), fail with `LOCKED` / `UNLOCK_CANCELLED`
 * instead of the dead-link code (screens that wait on a person, like opening a conversation, say «Нужна разблокировка»).
 */
export async function withTunnel<T>(run:()=>Promise<T>,mutation=false,surfaceUnlock=false):Promise<T>{
  try{return await withBusyRetry(run);}
  catch(failure){
    const code=errorCode(failure);
    // NOT_ENROLLED: native has no live session although the phone is enrolled (a recovery that gave up, a client that was closed): nothing was sent, so reviving and repeating is safe even for a mutation.
    if(!(code==='TUNNEL_CLOSED'||code==='NOT_ENROLLED'||(!mutation&&code==='NETWORK_UNCERTAIN')))throw failure;
    const revived=await revive();
    if(typeof revived==='string'){if(surfaceUnlock)throw new ApiError(revived,'revive');throw failure;}
    if(!revived)throw failure;
    return withBusyRetry(run);
  }
}
/** One call's own clock (the bridge adds its own deadline too; this one keeps working when a test or a preview supplies another bridge). */
const CALL_DEADLINE_MS=70000;
export async function call<T>(procedure:string,input:unknown={},mutation=false):Promise<T>{
  // The deadline is per ATTEMPT, inside withTunnel: reviving a dead tunnel may wait for the owner's unlock and must not run out of time meanwhile.
  const text=await withTunnel(()=>withDeadline(bridge.rpc(procedure,JSON.stringify(input??{}),mutation),CALL_DEADLINE_MS,procedure),mutation);
  if(text===''||text==null)return null as T;
  try{return JSON.parse(text) as T;}catch{throw new ApiError('DECODE_INVALID_JSON',procedure);}
}

/** The role of this phone is read through the same call as everything else (see gora/device-access.ts). */
setAccessFetcher(()=>call('runtime.whoami'));

export function useCrm(){const account=useContext(AccountContext);return useMemo(()=>({
  account,
  /** GET = tRPC query (input from the path), anything else = mutation with `body` as input. */
  request:async<T,>(path:string,method='GET',body?:unknown):Promise<T>=>{
    if(method==='GET'){const {procedure,input}=parsePath(path);return call<T>(procedure,input,false);}
    return call<T>(path,body??{},true);
  },
  // Gora keeps no unencrypted copies on disk: the resource cache is the in-memory one in api.ts.
  getCache:async(_key:string):Promise<string|null>=>null,
  setCache:async(_key:string,_value:string):Promise<boolean>=>true,
}),[account]);}

export function errorCode(error:unknown):string{
  if(error instanceof ApiError)return error.code;
  const code=(error as {code?:unknown}|null)?.code;
  if(typeof code==='string'&&code)return code;
  const message=(error as {message?:unknown}|null)?.message;
  if(typeof message==='string'&&/^[A-Z_]{2,80}$/.test(message))return message;
  return 'RPC_ERROR';
}
/** Russian text for any failure: native/server codes through the dictionary, plain errors as is. */
export function errorText(error:unknown):string{
  const code=typeof error==='string'?error:errorCode(error);
  if(code==='RPC_ERROR'&&error instanceof Error&&error.message&&!/^[A-Z_]+$/.test(error.message))return error.message;
  const text=ERRORS_RU[code]??(code.startsWith('DECODE_')?ERRORS_RU.DECODE:undefined)??(/^HTTP_5\d\d$/.test(code)?ERRORS_RU.HTTP_500:undefined)??(/^(MISSING|INVALID|EXPECTED)_[A-Za-z]+$/.test(code)?ERRORS_RU.PART_REPLAY_REQUIRED:undefined)??ERRORS_RU.fallback;
  return text.replace('{code}',code);
}
/**
 * 2.0.0-beta.38: the server's own Russian message when the native layer carried it (tRPC errors of «Новый проект», «Файлы»,
 * «Mac»: «Папка «…» уже есть», «Файлы доступны только владельцу»). Only Cyrillic text up to 400 characters counts.
 */
export function serverMessage(error:unknown):string|null{
  const own=(error as {serverText?:unknown}|null)?.serverText;
  if(typeof own==='string'&&own.trim())return own.trim();
  const message=(error as {message?:unknown}|null)?.message;
  return typeof message==='string'&&/[А-Яа-яЁё]/.test(message)&&message.trim().length<=400?message.trim():null;
}
/** The server's message if there is one, else the dictionary text for the code. */
export function failureText(error:unknown):string{return serverMessage(error)??errorText(error);}
export const OFFLINE=['NETWORK_UNCERTAIN','STREAM_CLOSED','TUNNEL_CLOSED','CONNECTION_KEY_OR_STORAGE_FAILED'];
export const DENIED=['UNAUTHORIZED','SERVER_PROFILE_MISMATCH','DEVICE_MISMATCH','IDENTITY_UNVERIFIED','PROTOCOL_VERSION','DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER'];
