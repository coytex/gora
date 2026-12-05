import {AppState} from 'react-native';
import {assistant} from './assistant';
import {useEffect,useState} from 'react';
import {ApiError,type SessionView} from './contracts';
import {decodePairingPayload,type PairingPayloadV2} from './phone-pairing';
import {ensurePairingCodecs} from './pairingCodec';
import {bridge,errorCode,setTunnelReviver} from '../native';
import {forgetResponses} from '../api';
import {forgetNavState} from './nav-state';

/** Session snapshot published by the native owner (SessionOwner.kt) plus a tiny subscribe store. */
export const BOOT:SessionView={phase:'boot',busy:false,problem:null,notice:null,identity:null,serverLabel:'',enrollmentsCount:0,activeEnrollmentId:null,publicKey:null,pendingEnrollmentKey:null,deviceSecure:true,restoring:false};
let current:SessionView=BOOT;
const listeners=new Set<()=>void>();
const identityKey=(view:SessionView)=>view.identity?`${view.identity.serverId}/${view.identity.profileId}/${view.identity.deviceId}`:'';
export function sessionNow(){return current;}
/** Gora was locked in this run (a connected session turned «locked»): D43 «Gora заблокирована» instead of D42's «Нет подключения». */
let lockedHere=false;
export const wasLockedHere=()=>lockedHere;
export function applySession(view:SessionView){
  if(current.phase==='connected'&&view.phase==='locked')lockedHere=true;
  else if(view.phase==='connected'||view.phase==='notEnrolled')lockedHere=false;
  // Another identity (or leaving the live state) must never show the previous server's data.
  if(identityKey(view)!==identityKey(current)||(current.phase==='connected'&&view.phase!=='connected'&&view.phase!=='connecting'))forgetResponses();
  current=view;listeners.forEach(listener=>listener());
}
export function useSession():SessionView{
  const [view,setView]=useState(current);
  useEffect(()=>{const update=()=>setView(current);listeners.add(update);update();return()=>{listeners.delete(update);};},[]);
  return view;
}
export const accountKey=identityKey;

/** Binds the store to native: first snapshot + `sessionChanged`. */
export function startSession():()=>void{
  let live=true;
  const off=bridge.on('sessionChanged',view=>{if(live)applySession(view);});
  bridge.getSession().then(view=>{if(live)applySession(view);}).catch(()=>{if(live)applySession({...BOOT,phase:'notEnrolled'});});
  return()=>{live=false;off();};
}

/** The one device-credential prompt, then the restore it unlocks. Only for a native side that answered LOCKED. */
async function promptAndRestore():Promise<string|null>{
  if(!(await bridge.requestUnlock('Подтвердите, что это вы, чтобы подключиться к Gora')))return 'UNLOCK_CANCELLED';
  applySession(await bridge.restore());return null;
}
/**
 * Saved connection → SSH tunnel → verified client. The button path («Подключиться», «Разблокировать»): try silently first, because since
 * beta.60 the Keystore keys need no user authentication while the phone is unlocked (they are unusable while it is locked), so the screen
 * lock is asked only when native still says LOCKED: a pre-beta.60 key whose 30-minute window lapsed, which a successful connect replaces.
 */
export async function unlockAndRestore():Promise<string|null>{
  try{
    try{applySession(await bridge.restore());return null;}
    catch(first){if(errorCode(first)!=='LOCKED')throw first;}
    return await promptAndRestore();
  }catch(failure){return errorCode(failure);}
}
/**
 * Reconnects without a prompt (the keys no longer need one on an unlocked phone); falls back to the single prompt only when native answers
 * LOCKED, only while Gora is on screen and the phone itself is unlocked. 2.0.0-beta.7: after a device lock the session waits for the next
 * resume instead of prompting under the lock screen — unlocking the phone is the one PIN entry.
 */
export async function reconnect(again=true):Promise<string|null>{
  try{applySession(await bridge.restore());return null;}
  catch(failure){
    const code=errorCode(failure);
    // 2.0.0-beta.27: another restore is already running (the assistant's prewarm, a tunnel recovery): wait for it, not an error.
    // «Повторить» pressed while an attempt is running: it waits for that one and, if the link is still not there, tries once more at once (not after the next backoff).
    if(code==='BUSY')return (await connectedWithin(10000))?null:again?reconnect(false):'BUSY';
    if(code!=='LOCKED')return code;
    // A cold JS start (the assistant sheet) reads AppState before the activity resumes: wait for it instead of treating «not yet in
    // front» as «locked» — that showed «Gora заблокирована» over an unlocked phone.
    if(!(await activeWithin(1500))||await assistant.keyguardLocked().catch(()=>false))return 'LOCKED';
    try{return await promptAndRestore();}catch(promptFailure){return errorCode(promptFailure);}
  }
}
function activeWithin(ms:number):Promise<boolean>{
  if(AppState.currentState==='active')return Promise.resolve(true);
  return new Promise(resolve=>{
    const sub=AppState.addEventListener('change',state=>{if(state==='active'){clearTimeout(timer);sub.remove();resolve(true);}});
    const timer=setTimeout(()=>{sub.remove();resolve(AppState.currentState==='active');},ms);
  });
}
function connectedWithin(ms:number):Promise<boolean>{
  return new Promise(resolve=>{
    const done=(ok:boolean)=>{clearTimeout(timer);listeners.delete(check);resolve(ok);};
    const check=()=>{if(current.phase==='connected')done(true);else if(!current.busy&&current.problem)done(false);};
    const timer=setTimeout(()=>done(current.phase==='connected'),ms);
    listeners.add(check);check();
  });
}

setTunnelReviver(async()=>{
  const code=await reconnect();
  if(code===null)return true;
  // A locked phone or a cancelled unlock is what the person must see («Нужна разблокировка»), not the dead link behind it.
  return code==='LOCKED'||code==='UNLOCK_CANCELLED'?code:false;
});

// ---------- one-scan pairing (gora-pair:… key from the desktop's QR) ----------
export function decodeAccessKey(text:string):PairingPayloadV2|null{ensurePairingCodecs();try{return decodePairingPayload(text.trim());}catch{return null;}}
const newWizardId=()=>'w'+Date.now().toString(36)+Math.random().toString(36).slice(2,10);
/** Device key → unlock → native pair (enroll channel → tunnel → bootstrap). The payload is never stored. */
export async function pairWithKey(text:string,onPhase?:(phase:'key'|'connecting')=>void):Promise<string|null>{
  const payload=decodeAccessKey(text);
  if(!payload)return 'INVALID_INPUT';
  const wizardId=newWizardId();
  try{
    onPhase?.('key');
    const key=await bridge.generatePhoneKey(wizardId);
    if(!(await bridge.requestUnlock('Подтвердите подключение этого телефона к Gora')))throw new ApiError('UNLOCK_CANCELLED','requestUnlock');
    onPhase?.('connecting');
    applySession(await bridge.pair(payload,wizardId,key.keyId));
    return null;
  }catch(failure){return errorCode(failure);}
}
export async function scanAndPair(onPhase?:(phase:'key'|'connecting')=>void):Promise<string|null>{
  let text:string|null;
  try{text=await bridge.scanPairingQr();}catch{return 'PAIR_CAMERA_UNAVAILABLE';}
  return text===null?'SCAN_CANCELLED':pairWithKey(text,onPhase);
}
/** «Отключить»: the server forgets this device (api_devices.revoked_at), the phone erases its copy. */
export async function disconnectDevice():Promise<string|null>{
  try{await forgetNavState();applySession(await bridge.revokeDevice());forgetResponses();return null;}catch(failure){return errorCode(failure);}
}
